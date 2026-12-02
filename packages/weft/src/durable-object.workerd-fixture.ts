import { DurableObject } from 'cloudflare:workers';

import { CloudflareDurableObjectSQLiteStorage, type Sql } from '@lostgradient/storage-cloudflare';

import { Engine, activity, workflow } from './index.ts';
import { hasOpenRuns } from './open-runs.test-support.ts';

/** How long the host waits between alarms while any run is open: well under the 5-second claim renewal. */
export const ALARM_CADENCE_MILLISECONDS = 500;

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

function createEngine(sql: Sql) {
  return Engine.create({
    storage: new CloudflareDurableObjectSQLiteStorage({ sql }),
    backgroundTasks: 'manual',
    startScheduler: false,
    workflows: { sleeper, greeter },
  });
}

/**
 * A Durable Object that hosts a Weft engine over its own SQLite storage. The object's alarm is the
 * engine's only clock: `alarm()` runs one maintenance cycle and re-arms itself while any run is open.
 */
export class EngineHost extends DurableObject {
  #engine: Awaited<ReturnType<typeof createEngine>> | undefined;

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: unknown) {
    super(ctx, env);
    // A fresh instance after an eviction recovers every run still open in SQLite.
    void ctx.blockConcurrencyWhile(async () => {
      this.#engine = await createEngine(ctx.storage.sql as Sql);
    });
  }

  get engine() {
    if (this.#engine === undefined) throw new Error('The engine is not ready');
    return this.#engine;
  }

  /** Start a run and arm the alarm that will drive it. */
  async begin(type: 'sleeper' | 'greeter', input: unknown): Promise<string> {
    const handle = await this.engine.start(type, input as never);
    await this.ctx.storage.setAlarm(Date.now() + ALARM_CADENCE_MILLISECONDS);
    return handle.id;
  }

  async alarm(): Promise<void> {
    await this.engine.runMaintenance();
    if (await hasOpenRuns((filter) => this.engine.list(filter))) {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_CADENCE_MILLISECONDS);
    }
  }
}
