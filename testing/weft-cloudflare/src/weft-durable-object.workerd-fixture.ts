import { DurableObject } from 'cloudflare:workers';

import { CloudflareDurableObjectSQLiteStorage, type Sql } from '@lostgradient/storage-cloudflare';

import { Engine, activity, workflow, type AnyWorkflowDefinition } from '@lostgradient/weft';
import {
  ALARM_CADENCE_MILLISECONDS,
  MINIMUM_ALARM_DELAY_MILLISECONDS,
  RETENTION_MILLISECONDS,
  RETRY_BACKOFF_MILLISECONDS,
} from './weft-durable-object-timing.ts';
import { hasOpenRuns } from './weft-open-runs.ts';

const greet = activity({
  name: 'greet',
  idempotent: true,
  execute: async (input: string) => `hello ${input}`,
});

/** A workflow whose only step is a durable timer. */
const sleeper = workflow({ name: 'sleeper' }).execute(async function* (ctx, input: string) {
  yield* ctx.sleep(input);
  return 'awake';
});

/** A workflow that runs an activity and then waits on a durable timer. */
const greeter = workflow({ name: 'greeter' })
  .activities({ greet })
  .execute(async function* (ctx, input: { name: string; sleep: string }) {
    const greeting = yield* ctx.run('greet', input.name);
    yield* ctx.sleep(input.sleep);
    return greeting;
  });

/** A workflow parked on the `go` signal, which finishes with the signal's payload. */
const signaller = workflow({ name: 'signaller' }).execute(async function* (ctx) {
  return yield* ctx.waitForSignal<string>('go');
});

/** A workflow with no step at all: a schedule starts it and it completes at once. */
const ticker = workflow({ name: 'ticker' }).execute(async function* () {
  yield* [];
  return 'tick';
});

/** A workflow that completes and is then swept by retention. */
const retained = workflow({ name: 'retained', retention: { completed: RETENTION_MILLISECONDS } })
  .activities({ greet })
  .execute(async function* (ctx, input: string) {
    return yield* ctx.run('greet', input);
  });

/** A workflow that runs `steps` activities one after another, for checkpoints to prune and to measure. */
const sequence = workflow({ name: 'sequence' })
  .activities({ greet })
  .execute(async function* (ctx, input: { name: string; steps: number }) {
    let greeting = '';
    for (let step = 0; step < input.steps; step += 1) {
      greeting = yield* ctx.run('greet', `${input.name} ${step}`);
    }
    return greeting;
  });

/**
 * A workflow whose activity fails on its first attempt and succeeds on its second. The attempts are
 * counted in the object's own SQLite, so the count survives an eviction.
 */
function createRetrier(sql: Sql) {
  sql.exec(
    'CREATE TABLE IF NOT EXISTS activity_attempts (attempt INTEGER PRIMARY KEY AUTOINCREMENT)',
  );
  const flaky = activity({
    name: 'flaky',
    retry: {
      maxAttempts: 2,
      initialBackoff: RETRY_BACKOFF_MILLISECONDS,
      backoffMultiplier: 1,
      maxBackoff: RETRY_BACKOFF_MILLISECONDS,
    },
    execute: async (input: string) => {
      sql.exec('INSERT INTO activity_attempts DEFAULT VALUES');
      const [row] = sql.exec<{ attempts: number }>(
        'SELECT count(*) AS attempts FROM activity_attempts',
      );
      if ((row?.attempts ?? 0) < 2) throw new Error('transient failure');
      return `recovered ${input}`;
    },
  });
  return workflow({ name: 'retrier' })
    .activities({ flaky })
    .execute(async function* (ctx, input: string) {
      // The activity itself, not its name: the retry policy travels with the definition.
      return yield* ctx.run(flaky, input);
    });
}

/** The alarm calls of a Durable Object's storage that the host makes. */
export type AlarmStorage = {
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
};

/**
 * What a subclass changes: checkpoint history, whether the `retained` type is registered, the
 * storage the engine reads and writes, and the workflow types it registers beside the defaults.
 */
type EngineOptions = {
  checkpointHistory?: number;
  retention?: boolean;
  storage?: CloudflareDurableObjectSQLiteStorage;
  workflows?: Record<string, AnyWorkflowDefinition>;
  /** Whether a new instance recovers the runs still open in SQLite. The default is to recover. */
  recover?: boolean;
};

function createEngine(
  sql: Sql,
  { checkpointHistory, retention = false, storage, workflows, recover }: EngineOptions,
) {
  return Engine.create({
    storage: storage ?? new CloudflareDurableObjectSQLiteStorage({ sql }),
    backgroundTasks: 'manual',
    startScheduler: false,
    ...(recover === undefined ? {} : { recover }),
    ...(checkpointHistory === undefined ? {} : { checkpointHistory }),
    workflows: {
      sleeper,
      greeter,
      signaller,
      ticker,
      sequence,
      retrier: createRetrier(sql),
      // Retention makes every maintenance run look for expired runs, so only the hosts that
      // exercise it register a type that has a retention policy.
      ...(retention ? { retained } : {}),
      ...workflows,
    },
  });
}

/** The types of run `begin` accepts. */
export type BeginnableType =
  'sleeper' | 'greeter' | 'signaller' | 'ticker' | 'retained' | 'sequence' | 'retrier';

/**
 * A Durable Object that hosts a Weft engine over its own SQLite storage. The object's alarm is the
 * engine's only clock: `alarm()` runs one maintenance cycle and sets the next alarm for the soonest
 * time the engine has work, if it has any.
 */
export class EngineHost extends DurableObject {
  #engine: Awaited<ReturnType<typeof createEngine>> | undefined;

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: unknown) {
    super(ctx, env);
    // A fresh instance after an eviction recovers every run still open in SQLite.
    void ctx.blockConcurrencyWhile(async () => {
      this.#engine = await createEngine(this.storageSql(), this.engineOptions());
    });
  }

  /** The SQL the engine and the host's own tables use. A subclass may count its calls. */
  protected storageSql(): Sql {
    return this.ctx.storage.sql as Sql;
  }

  /** The alarm calls the host makes. A subclass may count them. */
  protected alarmStorage(): AlarmStorage {
    return this.ctx.storage;
  }

  /** Engine options a subclass adds to the host's default configuration. */
  protected engineOptions(): EngineOptions {
    return {};
  }

  get engine() {
    if (this.#engine === undefined) throw new Error('The engine is not ready');
    return this.#engine;
  }

  /** Start a run and arm the alarm that will drive it. */
  async begin(type: BeginnableType, input: unknown): Promise<string> {
    const handle = await this.engine.start(type, input as never);
    await this.arm();
    return handle.id;
  }

  /** Accept a run that starts after `startAfter`, and arm the alarm. */
  async beginLater(type: BeginnableType, input: unknown, startAfter: string): Promise<string> {
    const handle = await this.engine.start(type, input as never, { startAfter });
    await this.arm();
    return handle.id;
  }

  /**
   * Start a run, wait for it to complete, and arm the alarm that will drive what is left of it.
   * The status is read here, before any alarm can sweep the run, so a caller never races retention.
   */
  async complete(
    type: BeginnableType,
    input: unknown,
  ): Promise<{ id: string; status: string | undefined }> {
    const handle = await this.engine.start(type, input as never);
    await handle.result();
    const state = await this.engine.get(handle.id);
    await this.arm();
    return { id: handle.id, status: state?.status };
  }

  /** Accept a recurring schedule that starts a `ticker` run each interval, and arm the alarm. */
  async scheduleTicker(every: string): Promise<string> {
    const handle = await this.engine.schedule('ticker', null, { every });
    await this.arm();
    return handle.id;
  }

  /** How many times the `flaky` activity has run on this object. */
  attempts(): number {
    const sql = this.storageSql();
    const [row] = sql.exec<{ attempts: number }>(
      'SELECT count(*) AS attempts FROM activity_attempts',
    );
    return row?.attempts ?? 0;
  }

  async alarm(): Promise<void> {
    await this.engine.runMaintenance();
    await this.arm();
  }

  /** The type of run this host sweeps with retention, if it sweeps one. */
  protected retainedType(): string | undefined {
    return undefined;
  }

  /**
   * The soonest time the engine has work: while a run is open, one cadence from now; the next fire
   * of each active schedule; the retention deadline of the oldest completed run of the retained
   * type. Undefined when none of them exists, so an idle object holds no alarm.
   */
  protected async nextWakeup(now: number): Promise<number | undefined> {
    const wakeups: number[] = [];
    if (await hasOpenRuns((filter) => this.engine.list(filter))) {
      wakeups.push(now + ALARM_CADENCE_MILLISECONDS);
    }
    const schedules = await this.engine.listSchedules({ status: 'active' });
    for (const schedule of schedules.items) {
      if (schedule.nextFireAt !== null) wakeups.push(schedule.nextFireAt);
    }
    const retainedType = this.retainedType();
    if (retainedType !== undefined) {
      const completed = await this.engine.list({ type: retainedType, status: ['completed'] });
      for (const run of completed.items) wakeups.push(run.updatedAt + RETENTION_MILLISECONDS);
    }
    if (wakeups.length === 0) return undefined;
    return Math.max(Math.min(...wakeups), now + MINIMUM_ALARM_DELAY_MILLISECONDS);
  }

  /** Set the alarm for the soonest time the engine has work, or delete it when it has none. */
  protected async arm(): Promise<void> {
    const wakeup = await this.nextWakeup(Date.now());
    const alarms = this.alarmStorage();
    if (wakeup === undefined) await alarms.deleteAlarm();
    else await alarms.setAlarm(wakeup);
  }
}

/** A host that keeps checkpoint history and sweeps `retained` runs, for explicit maintenance. */
export class MaintenanceEngineHost extends EngineHost {
  protected override engineOptions(): EngineOptions {
    return { checkpointHistory: 10, retention: true };
  }

  protected override retainedType(): string {
    return 'retained';
  }
}
