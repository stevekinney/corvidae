/**
 * A Durable Object host that crashes at one chosen point of a run (COR-3062), the workerd
 * counterpart of the Bun kill-point entrypoint in
 * `packages/weft/src/testing/checkpoint-kill-points.test-support.ts`.
 *
 * The host kills itself with `ctx.abort()`, the runtime's own way to reset an object, so the next
 * instance is built from what the object's SQLite holds. A point is a test-only wrapper around the
 * storage and around the fixture's own activities: the engine has no hook for it. The scenario
 * (the armed point, and what the receiving systems saw) lives at module scope, outside the object,
 * because an external effect must outlive the object that caused it: one isolate holds every
 * instance of an object, and `ctx.abort()` resets the object, never the isolate.
 *
 * - `before-batch`: aborted after the engine asked to commit the chosen step's checkpoint, before
 *   the storage received the batch.
 * - `in-transaction`: aborted from inside the batch, after its first rows were written and before
 *   the last one, in the synchronous stretch that holds the object's open transaction.
 * - `after-batch`: aborted after the batch is durable, before the engine did anything else.
 * - `after-effect`: aborted inside an activity after its external effect happened and before it
 *   returned, so its result never reached the engine.
 */

import { CloudflareDurableObjectSQLiteStorage, type Sql } from '@lostgradient/storage-cloudflare';
import {
  Engine,
  KEYS,
  OwnershipModeMismatchError,
  WorkerDeploymentCatalog,
  activity,
  decode,
  deserializeCheckpoint,
  encode,
  readWorkflowWorkerBinding,
  workflow,
  type AnyWorkflowDefinition,
} from '@lostgradient/weft';

import { MINIMUM_ALARM_DELAY_MILLISECONDS } from './weft-durable-object-timing.ts';
import { EngineHost } from './weft-durable-object.workerd-fixture.ts';

export type KillPoint = 'before-batch' | 'in-transaction' | 'after-batch' | 'after-effect';

/** How the keyed activity's reconciliation verifier answers for a prior dispatch. */
export type VerifierMode = 'ledger' | 'not-completed';

/** The workflow types this host adds to the default ones. */
export type CrashWorkflowType =
  'kill-steps' | 'keyed-order' | 'keyed-unverified' | 'upgradable' | 'versioned' | 'two-signals';

/** How a test damages a stored checkpoint row. */
export type Damage = 'truncated' | 'garbage' | 'empty';

/** What a reader of a frozen snapshot sees through the adapter. */
export type FrozenReading = {
  state: unknown;
  timeline: unknown;
  events: unknown;
  checkpoint: { workflowId: string; step: number } | null;
  history: { step: number }[];
};

/** The outcome of opening another engine on the object's storage. */
export type SecondEngine = { opened: true } | { opened: false; mismatch: boolean; message: string };

export type Dispatch = { key: string; attemptToken: string; duplicate: boolean };
export type Verification = { phase: string; key: string | undefined; attempt: number | undefined };

/** What the object's SQLite holds for a run, read through the adapter. */
export type StoredCheckpointState = { checkpointStep: number; historySteps: number[] };

/** Which deployment of the `upgradable` type an instance registers. */
export type Deployment = 'first' | 'compatible-redeploy' | 'version-bump';

/** What a scenario sets: the armed point, the step it waits for, and the deployment. */
export type Configuration = {
  point?: KillPoint | null;
  step?: number;
  verifierMode?: VerifierMode;
  deployment?: Deployment;
  /** Hold the next instance: it recovers nothing until the test releases it. */
  hold?: boolean;
  /** Whether a crash first waits for every write so far to be durable. The default is to wait. */
  confirm?: boolean;
};

type ReceivedCharge = { receipt: string; attempt: number };

/** Everything outside the object: the armed point, and what the receiving systems saw. */
type Scenario = {
  point: KillPoint | undefined;
  step: number;
  /** The point has been reached: it is disarmed, and no later instance crashes there again. */
  spent: boolean;
  /** The object was aborted. Set in the stretch that calls `abort()`, so a test that sees it knows the end is near. */
  fired: boolean;
  /** Whether the crash first waits for every write so far to be durable. */
  confirm: boolean;
  /** The rows of the batch that were written when the in-transaction point aborted the object. */
  insideWritten: string[] | undefined;
  /** While set, the instance after the crash recovers nothing and runs no alarm, for the test to look. */
  held: boolean;
  verifierMode: VerifierMode;
  deployment: Deployment;
  effects: Record<string, number>;
  ledger: Record<string, ReceivedCharge>;
  dispatches: Dispatch[];
  verifications: Verification[];
};

const scenarios = new Map<string, Scenario>();

function scenarioOf(objectId: string): Scenario {
  const known = scenarios.get(objectId);
  if (known !== undefined) return known;
  const created: Scenario = {
    point: undefined,
    step: 0,
    spent: false,
    fired: false,
    confirm: true,
    insideWritten: undefined,
    held: false,
    verifierMode: 'ledger',
    deployment: 'first',
    effects: {},
    ledger: {},
    dispatches: [],
    verifications: [],
  };
  scenarios.set(objectId, created);
  return created;
}

/** The slice of the object's state the points use. */
type Victim = {
  abort(reason?: string): void;
  storage: { sync(): Promise<void> };
};

/** The point is armed until it has fired once: the next instance then runs clean. */
function armed(scenario: Scenario, point: KillPoint): boolean {
  return scenario.point === point && !scenario.spent;
}

/** Abort the object from where the caller stands, and never return. */
async function dieHere(victim: Victim, scenario: Scenario): Promise<never> {
  scenario.spent = true;
  // Unless the scenario says otherwise, whatever the engine wrote so far is durable first, so only
  // the point decides what survives.
  if (scenario.confirm) await victim.storage.sync();
  scenario.fired = true;
  victim.abort('Crashed at a kill point');
  return new Promise<never>(() => {});
}

/**
 * What the runtime's output gate does for a request that leaves the object: it holds the request
 * until every write so far is durable. An effect that leaves the object through the network
 * therefore never happens before the checkpoint that precedes it; the fixture's effects go through
 * here so that they keep that order.
 */
function leaveObject(victim: Victim): Promise<void> {
  return victim.storage.sync();
}

function countEffect(scenario: Scenario, label: string): void {
  scenario.effects[label] = (scenario.effects[label] ?? 0) + 1;
}

function attemptOf(token: string): number {
  return Number(token.split(':').at(-1));
}

/** The history key of a step, which every checkpoint batch writes. */
function checkpointSuffix(step: number): string {
  return `:ckpt:${String(step).padStart(10, '0')}`;
}

type Operation = { type: 'put'; key: string; value: Uint8Array } | { type: 'delete'; key: string };

/**
 * A copy of the batch whose last put aborts the object when the adapter reads its value. By then
 * the adapter has written the batch's earlier rows. The abort records which of them are new rows,
 * absent before the batch, so a test can tell that they were there and that the abort took them
 * back.
 */
function poisonLastPut(
  operations: Operation[],
  victim: Victim,
  scenario: Scenario,
  sql: Sql,
): Operation[] {
  const poisoned = operations.map((operation) => ({ ...operation }));
  const last = poisoned.findLast((operation) => operation.type === 'put');
  if (last?.type !== 'put') return operations;
  // `kv` is the table the adapter uses when it is given none.
  const holds = (key: string): boolean =>
    [...sql.exec('SELECT 1 AS present FROM kv WHERE key = ?', key)].length > 0;
  const keys = poisoned
    .filter((operation) => operation.type === 'put' && operation !== last)
    .map((operation) => operation.key);
  const before = new Set(keys.filter(holds));
  Object.defineProperty(last, 'value', {
    enumerable: true,
    get() {
      scenario.spent = true;
      scenario.insideWritten = keys.filter((key) => !before.has(key) && holds(key));
      scenario.fired = true;
      victim.abort('Crashed inside the storage transaction');
      // The abort ends the object; the throw keeps this stretch from carrying on until it does.
      throw new Error('Crashed inside the storage transaction');
    },
  });
  return poisoned;
}

function killableStorage(
  real: CloudflareDurableObjectSQLiteStorage,
  victim: Victim,
  scenario: Scenario,
  sql: Sql,
): CloudflareDurableObjectSQLiteStorage {
  const storagePoints: KillPoint[] = ['before-batch', 'in-transaction', 'after-batch'];
  const isChosenBatch = (operations: Operation[]): boolean =>
    scenario.point !== undefined &&
    !scenario.spent &&
    storagePoints.includes(scenario.point) &&
    operations.some(
      (operation) =>
        operation.type === 'put' && operation.key.endsWith(checkpointSuffix(scenario.step)),
    );

  const commitAtPoint = async <Result>(
    operations: Operation[],
    commit: (operations: Operation[]) => Promise<Result>,
  ): Promise<Result> => {
    if (armed(scenario, 'before-batch')) return dieHere(victim, scenario);
    if (armed(scenario, 'in-transaction')) {
      return commit(poisonLastPut(operations, victim, scenario, sql));
    }
    const result = await commit(operations);
    return dieHere(victim, scenario).then(() => result);
  };

  return new Proxy(real, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') return member;
      if (property === 'batch') {
        return (operations: Operation[]) =>
          isChosenBatch(operations)
            ? commitAtPoint(operations, (next) => target.batch(next))
            : target.batch(operations);
      }
      if (property === 'conditionalBatch') {
        return (conditions: never, operations: Operation[]) =>
          isChosenBatch(operations)
            ? commitAtPoint(operations, (next) => target.conditionalBatch(conditions, next))
            : target.conditionalBatch(conditions, operations);
      }
      return (member as (...parameters: unknown[]) => unknown).bind(target);
    },
  });
}

/** The workflow types the matrix runs, built per instance so their activities can reach the object. */
function crashWorkflows(victim: Victim, scenario: Scenario): Record<string, AnyWorkflowDefinition> {
  const step = activity({
    name: 'stepActivity',
    execute: async (input: number) => {
      await leaveObject(victim);
      countEffect(scenario, `step-${input}`);
      if (armed(scenario, 'after-effect') && input === scenario.step) {
        return dieHere(victim, scenario);
      }
      return input * 10;
    },
  });

  // The receiving system of the keyed activities: it dedupes by idempotency key and fences on the
  // attempt number inside the attempt token.
  const receiveCharge = (
    key: string,
    attemptToken: string,
  ): { receipt: string; duplicate: boolean } => {
    const attempt = attemptOf(attemptToken);
    const known = scenario.ledger[key];
    if (known !== undefined) {
      if (attempt < known.attempt) throw new Error(`stale attempt token ${attemptToken}`);
      scenario.ledger[key] = { ...known, attempt };
      return { receipt: known.receipt, duplicate: true };
    }
    countEffect(scenario, 'charge');
    const receipt = `receipt:${key}`;
    scenario.ledger[key] = { receipt, attempt };
    return { receipt, duplicate: false };
  };

  const charge = async (
    input: { order: string },
    attemptToken: string | undefined,
  ): Promise<string> => {
    const key = `charge:${input.order}`;
    await leaveObject(victim);
    const received = receiveCharge(key, attemptToken ?? '');
    scenario.dispatches.push({
      key,
      attemptToken: attemptToken ?? '',
      duplicate: received.duplicate,
    });
    if (armed(scenario, 'after-effect')) return dieHere(victim, scenario);
    return received.receipt;
  };

  const keyed = activity({
    name: 'keyedActivity',
    idempotencyKey: (input: { order: string }) => `charge:${input.order}`,
    execute: (input: { order: string }, context) => charge(input, context?.activityAttemptToken),
    verify: async (_result, context) => {
      if (context.phase === 'post-execution-validation') return true;
      scenario.verifications.push({
        phase: context.phase,
        key: context.idempotencyKey,
        attempt: context.attempt,
      });
      if (scenario.verifierMode === 'not-completed') return 'not-completed' as const;
      const entry = scenario.ledger[context.idempotencyKey ?? ''];
      return entry === undefined
        ? ('not-completed' as const)
        : ({ status: 'completed-with-result', result: entry.receipt } as const);
    },
  });

  const unverified = activity({
    name: 'unverifiedActivity',
    idempotencyKey: (input: { order: string }) => `charge:${input.order}`,
    execute: (input: { order: string }, context) => charge(input, context?.activityAttemptToken),
  });

  const killSteps = workflow({ name: 'kill-steps' })
    .activities({ stepActivity: step })
    .execute(async function* (ctx) {
      const results: number[] = [];
      for (const value of [1, 2, 3, 4]) results.push(yield* ctx.run('stepActivity', value));
      return { results };
    });

  const keyedOrder = workflow({ name: 'keyed-order' })
    .activities({ keyedActivity: keyed })
    .execute(async function* (ctx) {
      return { receipt: yield* ctx.run('keyedActivity', { order: 'order-1' }) };
    });

  const keyedUnverified = workflow({ name: 'keyed-unverified' })
    .activities({ unverifiedActivity: unverified })
    .execute(async function* (ctx) {
      return { receipt: yield* ctx.run('unverifiedActivity', { order: 'order-1' }) };
    });

  // Past its first signal and parked on the second, so the run holds a checkpoint and an event row.
  const twoSignals = workflow({ name: 'two-signals' }).execute(async function* (ctx) {
    yield* ctx.waitForSignal('first');
    return yield* ctx.waitForSignal<string>('go');
  });

  return {
    'two-signals': twoSignals,
    'kill-steps': killSteps,
    'keyed-order': keyedOrder,
    'keyed-unverified': keyedUnverified,
    upgradable: deployedWorkflow('upgradable', scenario.deployment),
    // The pinned policy is the default; it is set here because the test is about it.
    versioned: deployedWorkflow('versioned', scenario.deployment, {
      workerVersioningPolicy: { mode: 'pinned' },
    }),
  };
}

/**
 * A type that waits for `go`, as each deployment defines it: the second only documents itself
 * differently, so its contract is unchanged and it has another revision; the third bumps the
 * workflow version. Every deployment finishes with its own name, so a result says which one ran it.
 */
function deployedWorkflow(
  name: string,
  deployment: Deployment,
  extra: { workerVersioningPolicy?: { mode: 'pinned' } } = {},
) {
  const options =
    deployment === 'first'
      ? { name, version: '1.0.0', ...extra }
      : deployment === 'compatible-redeploy'
        ? { name, version: '1.0.0', description: 'The second deployment', ...extra }
        : { name, version: '2.0.0', ...extra };
  return workflow(options).execute(async function* (ctx) {
    const value = yield* ctx.waitForSignal<string>('go');
    return `${deployment}:${value}`;
  });
}

/**
 * A Durable Object that hosts the engine and crashes where a scenario says. It registers the types
 * the matrix needs beside the default ones.
 */
export class CrashEngineHost extends EngineHost {
  #scenario(): Scenario {
    return scenarioOf(this.ctx.id.toString());
  }

  /** Arm the next crash, and choose which deployment the next instance registers. */
  configure(configuration: Configuration): void {
    const scenario = this.#scenario();
    if (configuration.point !== undefined) scenario.point = configuration.point ?? undefined;
    if (configuration.step !== undefined) scenario.step = configuration.step;
    if (configuration.verifierMode !== undefined)
      scenario.verifierMode = configuration.verifierMode;
    if (configuration.deployment !== undefined) scenario.deployment = configuration.deployment;
    if (configuration.confirm !== undefined) scenario.confirm = configuration.confirm;
    // An armed point holds the instance that follows its crash, so a test can look at what the
    // crash left before anything recovers it.
    scenario.held = configuration.hold ?? scenario.point !== undefined;
    scenario.spent = false;
    scenario.fired = false;
  }

  /**
   * End the hold and arm the alarm the runtime redelivers after an alarm handler was aborted, which
   * is how a crashed object gets another instance: a run the crash cut off mid-turn has no due
   * time in storage, so `engine.nextDueAt()` on this instance, which recovered nothing, names none.
   * The test then resets the object, so the instance the runtime builds next recovers the open
   * runs in its constructor and the alarm drives them.
   */
  async release(): Promise<void> {
    this.#scenario().held = false;
    await this.alarmStorage().setAlarm(Date.now() + MINIMUM_ALARM_DELAY_MILLISECONDS);
  }

  /**
   * Try to recover now, and say what stopped it. It only observes a refusal: a held instance
   * recovers nothing by itself, and a test that wants a run to resume lets the next instance do it.
   */
  async tryRecover(): Promise<{ recovered: string[] } | { error: string; found?: unknown }> {
    try {
      const handles = await this.engine.recoverAll();
      return { recovered: handles.map((handle) => handle.id) };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { error: error.name, found: (error as { found?: unknown }).found };
    }
  }

  override async alarm(): Promise<void> {
    if (this.#isHeld()) return;
    await super.alarm();
  }

  /** A held instance recovers nothing and runs no alarm; one with an armed point is held after it fired. */
  #isHeld(): boolean {
    const scenario = this.#scenario();
    return scenario.held && (scenario.point === undefined || scenario.fired);
  }

  /** Whether the armed point was reached, and the object aborted. */
  fired(): boolean {
    return this.#scenario().fired;
  }

  /** The rows of the batch the in-transaction point found written when it aborted the object. */
  insideWritten(): string[] | undefined {
    return this.#scenario().insideWritten;
  }

  /** Which of these rows the object's SQLite holds. */
  async rowsPresent(keys: readonly string[]): Promise<string[]> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const present: string[] = [];
    for (const key of keys) if (await storage.has(key)) present.push(key);
    return present;
  }

  /**
   * Register the build that serves the `versioned` type as this instance defines it, so a build
   * carries the revision of the code it was built from.
   */
  async registerBuild(buildId: string): Promise<void> {
    const revisions = await this.engine.workflows.listRevisions('versioned');
    const revision = revisions[0]?.manifest.revision;
    if (revision === undefined) throw new Error('The versioned type has no revision');
    const catalog = new WorkerDeploymentCatalog(
      new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() }),
    );
    await catalog.registerVersion({
      deploymentName: 'orders',
      buildId,
      artifactDigest: `sha256:${buildId}`,
      manifestDigest: `sha256:manifest-${buildId}`,
      manifest: {
        manifestVersion: 1,
        protocolVersion: 1,
        sdkVersion: 'test',
        runtime: { name: 'workerd', version: 'test' },
        deployment: { name: 'orders', buildId, artifactDigest: `sha256:${buildId}` },
        workflows: {
          versioned: {
            workflowVersion: '1.0.0',
            workflowRevision: revision,
            contractHash: 'sha256:workflow-contract',
            activities: {},
          },
        },
        capabilities: {},
      },
      state: 'ready',
      firstSeenAt: 1,
    });
  }

  /** Send every new run of the deployment to `buildId`. */
  async routeTo(buildId: string): Promise<void> {
    const catalog = new WorkerDeploymentCatalog(
      new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() }),
    );
    await catalog.setRouting({
      deploymentName: 'orders',
      currentBuildId: buildId,
      rampBasisPoints: 10_000,
      updatedAt: Date.now(),
    });
  }

  /** The build a run's worker binding names. */
  async boundBuild(id: string): Promise<string | undefined> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const record = await readWorkflowWorkerBinding(storage, id);
    return record?.current.buildId;
  }

  /** How many times each external effect happened, by effect name. */
  effects(): Record<string, number> {
    return { ...this.#scenario().effects };
  }

  dispatches(): Dispatch[] {
    return [...this.#scenario().dispatches];
  }

  verifications(): Verification[] {
    return [...this.#scenario().verifications];
  }

  /**
   * Accept a run and arm the alarm. A run that starts after `startAfter` starts from the alarm,
   * so the request that accepted it has returned when the run first does anything.
   */
  async launch(type: CrashWorkflowType, id: string, startAfter?: string): Promise<void> {
    await this.engine.start(type as never, null as never, {
      id,
      ...(startAfter === undefined ? {} : { startAfter }),
    });
    await this.arm();
  }

  /**
   * Rewrite one stored row through the adapter, as a bad disk or restore would, and return the
   * bytes it held. `where` names a run's checkpoint row, or the first row of its event log.
   */
  async damageRow(id: string, where: 'checkpoint' | 'event', damage: Damage): Promise<Uint8Array> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const key = where === 'checkpoint' ? KEYS.checkpoint(id) : KEYS.event(id, 0);
    const original = await storage.get(key);
    if (original === null) throw new Error(`Expected a stored row at ${key}`);
    const damaged = {
      truncated: original.slice(0, Math.floor(original.byteLength / 2)),
      garbage: new Uint8Array([0xc1, 0xff, 0x00, 0x13, 0x37]),
      empty: new Uint8Array(),
    }[damage];
    await storage.put(key, damaged);
    return original;
  }

  /** Rewrite the first event row of a run so it still decodes but is no longer what was written. */
  async rewriteEvent(id: string): Promise<void> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const original = await storage.get(KEYS.event(id, 0));
    if (original === null) throw new Error(`Expected a stored event for ${id}`);
    const entry = decode(original) as { timestamp: number };
    await storage.put(KEYS.event(id, 0), encode({ ...entry, timestamp: entry.timestamp + 1 }));
  }

  /** Stamp a run's checkpoint with a schema version newer than the engine reads. */
  async stampNewerCheckpoint(id: string): Promise<Uint8Array> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const original = await storage.get(KEYS.checkpoint(id));
    if (original === null) throw new Error(`Expected a stored checkpoint for ${id}`);
    const decoded = decode(original) as { schemaVersion: number };
    await storage.put(
      KEYS.checkpoint(id),
      encode({ ...decoded, schemaVersion: decoded.schemaVersion + 1 }),
    );
    return original;
  }

  /** Put a run's checkpoint row back as it was. */
  async restoreCheckpoint(id: string, bytes: Uint8Array): Promise<void> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    await storage.put(KEYS.checkpoint(id), bytes);
  }

  /**
   * Open another engine on this object's storage with a fencing mode, and dispose it again. The
   * object's own engine runs with the default ownership, which never touches the marker.
   */
  async openSecondEngine(ownership: 'lease' | 'workflow-lease'): Promise<SecondEngine> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    try {
      const engine = await Engine.create({
        storage,
        ownership,
        recover: false,
        // The lease mode's renewal is an interval, which only the automatic profile starts.
        backgroundTasks: ownership === 'lease' ? 'automatic' : 'manual',
      });
      await engine[Symbol.asyncDispose]();
      return { opened: true };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {
        opened: false,
        mismatch: error instanceof OwnershipModeMismatchError,
        message: error.message,
      };
    }
  }

  /**
   * Write a frozen snapshot into the object's storage through the adapter, and read one run of it
   * back through an engine, the way the checkpoint compatibility test reads it from Bun's storages.
   */
  async readFrozen(
    entries: readonly (readonly [string, string])[],
    workflowId: string,
  ): Promise<FrozenReading> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    for (const [key, base64] of entries) {
      await storage.put(
        key,
        Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
      );
    }
    const engine = new Engine({ storage, backgroundTasks: 'manual' });
    try {
      // The run's current checkpoint row, which the reads above never decode, read through the
      // adapter and decoded here, and the history entries the engine lists from their rows.
      const current = await storage.get(KEYS.checkpoint(workflowId));
      return {
        state: await engine.get(workflowId),
        timeline: await engine.getTimeline(workflowId),
        events: await engine.getEvents(workflowId),
        checkpoint: current === null ? null : deserializeCheckpoint(current),
        history: await engine.listCheckpoints(workflowId),
      };
    } finally {
      await engine[Symbol.asyncDispose]();
    }
  }

  /** The current checkpoint's step and the steps of its history entries, as the adapter reads them. */
  async stored(id: string): Promise<StoredCheckpointState | undefined> {
    const storage = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    const bytes = await storage.get(KEYS.checkpoint(id));
    if (bytes === null) return undefined;
    const historySteps: number[] = [];
    for await (const key of storage.keys(`${KEYS.checkpoint(id)}:`)) {
      historySteps.push(Number(key.split(':').at(-1)));
    }
    return {
      checkpointStep: deserializeCheckpoint(bytes).step,
      historySteps: historySteps.toSorted((left, right) => left - right),
    };
  }

  protected override engineOptions() {
    const scenario = this.#scenario();
    const victim = this.ctx as Victim;
    const real = new CloudflareDurableObjectSQLiteStorage({ sql: this.storageSql() });
    return {
      // Two history entries, so the commit of step 3 prunes the entry of step 1.
      checkpointHistory: scenario.point === 'after-batch' ? 2 : 10,
      recover: !this.#isHeld(),
      storage: killableStorage(real, victim, scenario, this.storageSql()),
      workflows: crashWorkflows(victim, scenario),
    };
  }
}
