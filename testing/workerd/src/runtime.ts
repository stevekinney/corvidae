/**
 * The binding name the host reserves for the runner Durable Object. A caller's `durableObjects`
 * may not use it, and in-isolate helpers read it from `env`.
 */
export const RUNNER_BINDING_NAME = '__WORKERD_TESTING_RUNNER';

/**
 * The request header that tells an instrumented Durable Object to run a registered callback
 * instead of its own `fetch`. A caller's bindings may not use this name.
 */
export const CALLBACK_HEADER = 'x-workerd-testing-callback';

/** The part of a Durable Object's `state` (`ctx`) these helpers rely on. */
export type DurableObjectState = {
  id: { toString(): string };
  storage: {
    sql: unknown;
    getAlarm(): Promise<number | null>;
    setAlarm(time: number | Date): Promise<void>;
    deleteAlarm(): Promise<void>;
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
  };
  abort(reason?: string): void;
};

/** A Durable Object stub: anything that can send a request to its object. */
export type DurableObjectStub = {
  fetch(input: string, init?: { headers?: Record<string, string> }): Promise<Response>;
};

/** A Durable Object namespace binding, as far as listing its objects needs. */
export type DurableObjectNamespace = { idFromString(id: string): unknown };

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

type Registered = {
  callback: (instance: never, state: DurableObjectState) => unknown;
  outcome?: Outcome;
};

// The test module and every Durable Object class run in one isolate, so one module-scope registry
// carries a callback to the object and its outcome back, with no serialization.
const registered = new Map<string, Registered>();
const constructedIds = new Set<string>();

const CALLBACK_URL = 'https://workerd-testing.invalid/__callback';

type Dispatched = { outcome: Outcome | undefined; transportError: Outcome | undefined };

async function dispatch(
  stub: DurableObjectStub,
  callback: Registered['callback'],
): Promise<Dispatched> {
  const token = crypto.randomUUID();
  const entry: Registered = { callback };
  registered.set(token, entry);
  let transportError: Outcome | undefined;
  try {
    const response = await stub.fetch(CALLBACK_URL, { headers: { [CALLBACK_HEADER]: token } });
    await response.text();
  } catch (error) {
    transportError = { ok: false, error };
  } finally {
    registered.delete(token);
  }
  return { outcome: entry.outcome, transportError };
}

/**
 * Run `callback` inside the Durable Object behind `stub`, with the live instance and its state.
 * Resolves to the callback's return value, or rejects with its error. The object's class must be
 * listed in `durableObjectClasses`, so that `runSuiteInWorkerd` instruments it.
 */
export async function runInDurableObject<Instance, Result>(
  stub: DurableObjectStub,
  callback: (instance: Instance, state: DurableObjectState) => Result | Promise<Result>,
): Promise<Result> {
  const { outcome, transportError } = await dispatch(stub, callback);
  if (outcome !== undefined) {
    if (outcome.ok) return outcome.value as Result;
    throw outcome.error;
  }
  if (transportError !== undefined && !transportError.ok) throw transportError.error;
  throw new Error(
    'The Durable Object did not run the callback. List its class in durableObjectClasses so runSuiteInWorkerd instruments it.',
  );
}

/**
 * Run the object's `alarm()` now. Resolves to `false` when no alarm is set. Otherwise clears the
 * alarm, awaits `alarm()` and resolves to `true`.
 */
export function runDurableObjectAlarm(stub: DurableObjectStub): Promise<boolean> {
  return runInDurableObject<{ alarm?: (info: unknown) => unknown }, boolean>(
    stub,
    async (instance, state) => {
      if ((await state.storage.getAlarm()) === null) return false;
      if (typeof instance.alarm !== 'function') {
        throw new Error('The Durable Object has an alarm set but its class has no alarm() method');
      }
      await state.storage.deleteAlarm();
      await instance.alarm({ retryCount: 0, isRetry: false });
      return true;
    },
  );
}

/**
 * The id string of every object of `namespace` constructed in this Miniflare instance, in
 * construction order. This differs from `@cloudflare/vitest-plugin`, which lists the objects that
 * have persisted storage.
 */
export function listDurableObjectIds(namespace: DurableObjectNamespace): string[] {
  const ids: string[] = [];
  for (const id of constructedIds) {
    try {
      namespace.idFromString(id);
    } catch {
      // The id belongs to another namespace.
      continue;
    }
    ids.push(id);
  }
  return ids;
}

/**
 * Reset the object: its next request constructs a new instance from storage. Instance fields are
 * lost and `ctx.storage` survives. The abort closes hibernatable WebSockets; the host-side
 * `evictDurableObject` that `withWorker` provides keeps them open.
 */
export async function evictDurableObject(stub: DurableObjectStub): Promise<void> {
  // `abort` fails the request that called it, so the settled outcome is expected to be an error.
  let reachedAbort = false;
  const { transportError } = await dispatch(stub, (_instance, state) => {
    reachedAbort = true;
    state.abort('Evicted by @lostgradient/workerd-testing');
  });
  if (reachedAbort) return;
  // The callback never ran, so nothing was evicted: an uninstrumented stub or a failed request.
  if (transportError !== undefined && !transportError.ok) throw transportError.error;
  throw new Error(
    'The Durable Object was not evicted. List its class in durableObjectClasses so runSuiteInWorkerd instruments it.',
  );
}

type Remote<Target> = {
  [Key in keyof Target]: Target[Key] extends (...parameters: infer Parameters) => infer Result
    ? (
        ...parameters: Parameters
      ) => Result extends AsyncIterable<infer Item>
        ? AsyncIterable<Item> & PromiseLike<Item[]>
        : Promise<Awaited<Result>>
    : Target[Key];
};

type Collected = { items: unknown[] } | { value: unknown };

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
}

/**
 * Run `create(instance, state)` inside the object and return a proxy of what it built. Each method
 * call on the proxy runs inside the object, which workerd requires of anything that uses the
 * object's storage: outside it, `ctx.storage.sql` throws "Cannot perform I/O on behalf of a
 * different Durable Object". A method that returns an async iterable is collected inside the
 * object, and the proxy yields the items outside it. Non-function properties are read directly.
 * The proxy holds the object it built, so call this again after `evictDurableObject`.
 */
export async function proxyIntoDurableObject<Instance, Target extends object>(
  stub: DurableObjectStub,
  create: (instance: Instance, state: DurableObjectState) => Target | Promise<Target>,
): Promise<Remote<Target>> {
  const target = await runInDurableObject<Instance, { target: Target }>(
    stub,
    async (instance, state) => ({ target: await create(instance, state) }),
  );
  const built = target.target;
  return new Proxy(built, {
    get(_object, property) {
      const member: unknown = Reflect.get(built, property);
      if (typeof member !== 'function') return member;
      return (...parameters: unknown[]) => {
        // The call starts now, so a caller that neither awaits nor iterates still runs it. The
        // caller does not know whether the method answers a promise or an async iterable, so the
        // result is both: await it for the value (or the items), or iterate it for the items.
        const collected = runInDurableObject<unknown, Collected>(stub, async () => {
          const result: unknown = await Reflect.apply(member, built, parameters);
          if (!isAsyncIterable(result)) return { value: result };
          const items: unknown[] = [];
          for await (const item of result) items.push(item);
          return { items };
        });
        collected.catch(() => undefined);
        const settled = collected.then((outcome) =>
          'items' in outcome ? outcome.items : outcome.value,
        );
        // An iterating caller never consumes `settled`; its failure reaches them through `collected`.
        settled.catch(() => undefined);
        return Object.assign(settled, {
          async *[Symbol.asyncIterator]() {
            const outcome = await collected;
            if ('items' in outcome) yield* outcome.items;
            else yield outcome.value;
          },
        });
      };
    },
  }) as Remote<Target>;
}

type DurableObjectConstructor = new (...parameters: never[]) => object;

/**
 * Return a subclass of `Original` that answers a request carrying {@link CALLBACK_HEADER} by
 * running the registered callback, and records the id of every instance it constructs. Every other
 * request goes to the original `fetch`. The generated entry applies this to each class in
 * `durableObjectClasses`; a caller never calls it.
 */
export function instrumentDurableObjectClass<Original extends DurableObjectConstructor>(
  original: Original,
): Original {
  const Base = original as unknown as new (...parameters: unknown[]) => object;
  const inherited: unknown = Reflect.get(Base.prototype, 'fetch');
  const Instrumented = class extends Base {
    readonly #state: DurableObjectState;

    constructor(...parameters: unknown[]) {
      super(...parameters);
      this.#state = parameters[0] as DurableObjectState;
      constructedIds.add(this.#state.id.toString());
      // A `fetch` class field is an own property that shadows the prototype method below, so
      // intercept it here, after construction, and keep the instance's own handler as the fallback.
      if (Object.hasOwn(this, 'fetch')) {
        const own: unknown = Reflect.get(this, 'fetch');
        Object.defineProperty(this, 'fetch', {
          configurable: true,
          writable: true,
          value: (request: Request) => this.#handle(request, own),
        });
      }
    }

    fetch(request: Request): Promise<Response> {
      return this.#handle(request, inherited);
    }

    async #handle(request: Request, handler: unknown): Promise<Response> {
      const token = request.headers.get(CALLBACK_HEADER);
      if (token === null) {
        if (typeof handler !== 'function') {
          // The runtime's own answer to a request that reaches a class with no fetch handler.
          throw new Error('Handler does not export a fetch() function.');
        }
        return Reflect.apply(handler, this, [request]) as Promise<Response>;
      }
      const entry = registered.get(token);
      if (entry === undefined) {
        throw new Error(`No callback is registered under the ${CALLBACK_HEADER} token`);
      }
      try {
        entry.outcome = {
          ok: true,
          value: await entry.callback(this as never, this.#state),
        };
      } catch (error) {
        entry.outcome = { ok: false, error };
      }
      return new Response('callback ran');
    }
  };
  Object.defineProperty(Instrumented, 'name', { value: original.name });
  return Instrumented as unknown as Original;
}

/** The part of an `ExecutionContext` a handler uses. */
export type ExecutionContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: Record<string, unknown>;
};

// The promises each context has been given, which `waitOnExecutionContext` waits on.
const contextPromises = new WeakMap<object, Promise<unknown>[]>();

/**
 * Build an `ExecutionContext` to pass to a handler's `ctx` argument. Its `waitUntil` records the
 * promises, and `waitOnExecutionContext` waits on them.
 */
export function createExecutionContext(): ExecutionContext {
  const promises: Promise<unknown>[] = [];
  const context: ExecutionContext = {
    waitUntil(promise) {
      // The rejection reaches `waitOnExecutionContext`; mark it handled until then.
      promise.then(undefined, () => undefined);
      promises.push(promise);
    },
    passThroughOnException() {},
    props: {},
  };
  contextPromises.set(context, promises);
  return context;
}

/**
 * Wait for every promise given to the context's `waitUntil`, including those that a promise it
 * waited on registered. Rejects with the first rejection.
 */
export async function waitOnExecutionContext(context: ExecutionContext): Promise<void> {
  const promises = contextPromises.get(context);
  if (promises === undefined) {
    throw new Error('waitOnExecutionContext needs a context from createExecutionContext');
  }
  // Settle every task, those a task registers included, before reporting the first rejection.
  let failure: { error: unknown } | undefined;
  while (promises.length > 0) {
    for (const outcome of await Promise.allSettled(promises.splice(0))) {
      if (outcome.status === 'rejected') failure ??= { error: outcome.reason };
    }
  }
  if (failure !== undefined) throw failure.error;
}

/** The part of a `ScheduledController` a `scheduled` handler uses. */
export type ScheduledController = {
  readonly scheduledTime: number;
  readonly cron: string;
  noRetry(): void;
};

/**
 * Build a `ScheduledController` to pass to a `scheduled` handler. `scheduledTime` defaults to now,
 * as a Date or a number of milliseconds, and `cron` to the empty string.
 */
export function createScheduledController(
  options: { scheduledTime?: Date | number; cron?: string } = {},
): ScheduledController {
  const { scheduledTime = Date.now(), cron = '' } = options;
  return {
    scheduledTime: scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime,
    cron,
    noRetry() {},
  };
}

/** A message to put in a batch. `attempts` defaults to 1. */
export type QueueMessageInit = {
  id: string;
  timestamp: Date | number;
  body: unknown;
  attempts?: number;
};

export type RetryOptions = { delaySeconds?: number };

/** A queue message, as a `queue` handler receives it. */
export type QueueMessage = {
  readonly id: string;
  readonly timestamp: Date;
  readonly body: unknown;
  readonly attempts: number;
  ack(): void;
  retry(options?: RetryOptions): void;
};

/** A batch of queue messages, as a `queue` handler receives it. */
export type MessageBatch = {
  readonly queue: string;
  readonly messages: readonly QueueMessage[];
  ackAll(): void;
  retryAll(options?: RetryOptions): void;
};

/** What workerd records about how a `queue` handler settled a batch. */
export type QueueResult = {
  outcome: 'ok';
  ackAll: boolean;
  retryBatch: { retry: boolean; delaySeconds?: number };
  explicitAcks: string[];
  retryMessages: { msgId: string; delaySeconds?: number }[];
};

const batchResults = new WeakMap<object, QueueResult>();

/**
 * Build a `MessageBatch` for `queue` to pass to a `queue` handler. `getQueueResult` reads back
 * which messages the handler acked or retried.
 */
export function createMessageBatch(
  queue: string,
  messages: readonly QueueMessageInit[],
): MessageBatch {
  const result: QueueResult = {
    outcome: 'ok',
    ackAll: false,
    retryBatch: { retry: false },
    explicitAcks: [],
    retryMessages: [],
  };
  const batch: MessageBatch = {
    queue,
    messages: messages.map(({ id, timestamp, body, attempts = 1 }) => {
      // The first ack or retry settles the message; later calls are ignored.
      let settled = false;
      return {
        id,
        timestamp: timestamp instanceof Date ? timestamp : new Date(timestamp),
        body,
        attempts,
        ack() {
          if (settled) return;
          settled = true;
          result.explicitAcks.push(id);
        },
        retry(options) {
          if (settled) return;
          settled = true;
          result.retryMessages.push({
            msgId: id,
            ...(options?.delaySeconds === undefined ? {} : { delaySeconds: options.delaySeconds }),
          });
        },
      };
    }),
    ackAll() {
      result.ackAll = true;
    },
    retryAll(options) {
      result.retryBatch = {
        retry: true,
        ...(options?.delaySeconds === undefined ? {} : { delaySeconds: options.delaySeconds }),
      };
    },
  };
  batchResults.set(batch, result);
  return batch;
}

/**
 * Wait for the context's `waitUntil` promises, then read how the handler settled the batch. A
 * message the handler neither acked nor retried appears in neither list: workerd acks it once the
 * handler returns without throwing.
 */
export async function getQueueResult(
  batch: MessageBatch,
  context: ExecutionContext,
): Promise<QueueResult> {
  const result = batchResults.get(batch);
  if (result === undefined) {
    throw new Error('getQueueResult needs a batch from createMessageBatch');
  }
  await waitOnExecutionContext(context);
  return {
    outcome: result.outcome,
    ackAll: result.ackAll,
    retryBatch: { ...result.retryBatch },
    explicitAcks: [...result.explicitAcks],
    retryMessages: result.retryMessages.map((retry) => ({ ...retry })),
  };
}

/** One migration: its name, and the statements that apply it. */
export type D1Migration = { name: string; queries: string[] };

/** The part of a D1 statement that `applyD1Migrations` uses. */
export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  all<Row>(): Promise<{ results: Row[] }>;
};

/** The part of a D1 database that `applyD1Migrations` uses. */
export type D1Database = {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
};

/**
 * Apply each migration that `table` does not list yet, in order, and resolve to the names it
 * applied. The table is Wrangler's own, `d1_migrations`, created when missing. A migration's
 * statements and its row in the table commit together, so one that fails is applied in full on
 * the next run or not at all.
 */
export async function applyD1Migrations(
  database: D1Database,
  migrations: readonly D1Migration[],
  table = 'd1_migrations',
): Promise<string[]> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
    throw new Error(`The migrations table name is not a plain identifier: ${table}`);
  }
  // The caller's array and objects may change while the awaits below run.
  const pending = migrations.map(({ name, queries }) => ({ name, queries: [...queries] }));
  await database
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    )
    .run();
  const listed = await database.prepare(`SELECT name FROM ${table}`).all<{ name: string }>();
  const applied = new Set(listed.results.map((row) => row.name));
  const newlyApplied: string[] = [];
  for (const migration of pending) {
    if (applied.has(migration.name)) continue;
    await database.batch([
      ...migration.queries.map((query) => database.prepare(query)),
      database.prepare(`INSERT INTO ${table} (name) VALUES (?)`).bind(migration.name),
    ]);
    newlyApplied.push(migration.name);
  }
  return newlyApplied;
}

/** The statuses a Workflow instance reports. `errored`, `terminated` and `complete` are final. */
export type WorkflowStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'waiting'
  | 'waitingForPause'
  | 'errored'
  | 'terminated'
  | 'complete';

const FINAL_STATUSES: ReadonlySet<string> = new Set(['errored', 'terminated', 'complete']);

/** The part of a Workflow binding these helpers use. */
export type WorkflowBinding = {
  get(id: string): Promise<WorkflowInstance>;
};

/** The part of a Workflow instance these helpers use. */
export type WorkflowInstance = {
  status(): Promise<{
    status: string;
    output?: unknown;
    error?: { name?: string; message?: string };
  }>;
};

/** Names a step by the name its `step.do`, `step.sleep` or `step.sleepUntil` call gave it. */
export type StepSelector = { name: string };

/** What `modify` passes to its callback. */
export type WorkflowModifier = {
  /** Make every `step.do` named `step.name` resolve to `value` without running its callback. */
  mockStepResult(step: StepSelector, value: unknown): Promise<void>;
  /** Make every `step.do` named `step.name` reject with `error` without running its callback. */
  mockStepError(step: StepSelector, error: unknown): Promise<void>;
  /** Make `step.sleep` and `step.sleepUntil` return at once: all of them, or those named. */
  disableSleeps(steps?: readonly StepSelector[]): Promise<void>;
};

/** What every handle can do. A handle applies until it is disposed. */
export type WorkflowHandle = {
  modify(callback: (modifier: WorkflowModifier) => void | Promise<void>): Promise<void>;
  dispose(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
};

/** The handle `introspectWorkflowInstance` returns, for one instance. */
export type WorkflowInstanceHandle = WorkflowHandle & {
  readonly id: string;
  /**
   * Resolve once the instance has the status. Rejects, with the status it reached in the message
   * and as a `status` property, when the instance reaches a final status that is not this one.
   * There is no deadline: the caller's own test timeout ends a wait on an instance that never gets
   * there.
   */
  waitForStatus(status: WorkflowStatus): Promise<void>;
};

/** The handle `introspectWorkflow` returns, for every instance a binding starts. */
export type WorkflowBindingHandle = WorkflowHandle & {
  /** The instances that began running since the handle was made, in the order they began. */
  get(): WorkflowInstanceHandle[];
};

type StepRule = { kind: 'result'; value: unknown } | { kind: 'error'; error: unknown };

/** The changes one handle makes: to one instance, or to every instance of a binding's Workflow. */
type Scope = {
  bindingName: string;
  instanceId: string | undefined;
  rules: Map<string, StepRule>;
  allSleepsDisabled: boolean;
  disabledSleeps: Set<string>;
  started: string[];
  disposed: boolean;
};

const scopes: Scope[] = [];

type WorkflowRegistration = {
  env: Record<string, unknown>;
  classes: ReadonlyMap<string, string>;
};

let registration: WorkflowRegistration | undefined;

/**
 * Tell the helpers which binding names are Workflows, and the class each one runs. The generated
 * entry calls this with the Worker's `env`; a caller never does.
 */
export function registerWorkflowBindings(
  env: Record<string, unknown>,
  classes: ReadonlyArray<readonly [binding: string, className: string]>,
): void {
  // Pairs, not an object: the generated entry writes them as source, where an object literal's
  // `"__proto__"` key would set the prototype instead of naming a binding.
  registration = { env, classes: new Map(classes) };
}

function applicableScopes(bindingName: string, instanceId: string): Scope[] {
  const applicable = scopes.filter(
    (scope) =>
      scope.bindingName === bindingName &&
      (scope.instanceId === undefined || scope.instanceId === instanceId),
  );
  // An instance's own changes beat its class's, and a later change beats an earlier one.
  return [
    ...applicable.filter((scope) => scope.instanceId !== undefined).toReversed(),
    ...applicable.filter((scope) => scope.instanceId === undefined).toReversed(),
  ];
}

function ruleFor(bindingName: string, instanceId: string, name: string): StepRule | undefined {
  for (const scope of applicableScopes(bindingName, instanceId)) {
    const rule = scope.rules.get(name);
    if (rule !== undefined) return rule;
  }
  return undefined;
}

function sleepIsDisabled(bindingName: string, instanceId: string, name: string): boolean {
  return applicableScopes(bindingName, instanceId).some(
    (scope) => scope.allSleepsDisabled || scope.disabledSleeps.has(name),
  );
}

/** The step methods the instrumentation sees. `waitForEvent` and the rest are not intercepted. */
type WorkflowStep = {
  do(name: string, ...rest: unknown[]): Promise<unknown>;
  sleep(name: string, duration: unknown): Promise<void>;
  sleepUntil(name: string, timestamp: unknown): Promise<void>;
  waitForEvent(name: string, options: unknown): Promise<unknown>;
};

function instrumentStep(step: WorkflowStep, bindingName: string, instanceId: string): WorkflowStep {
  // The step is an RPC stub, so each method is forwarded by name instead of through a Proxy.
  return {
    do(name, ...rest) {
      const rule = ruleFor(bindingName, instanceId, name);
      if (rule?.kind === 'result') return Promise.resolve(rule.value);
      if (rule?.kind === 'error') return Promise.reject(rule.error);
      return step.do(name, ...rest);
    },
    sleep(name, duration) {
      return sleepIsDisabled(bindingName, instanceId, name)
        ? Promise.resolve()
        : step.sleep(name, duration);
    },
    sleepUntil(name, timestamp) {
      return sleepIsDisabled(bindingName, instanceId, name)
        ? Promise.resolve()
        : step.sleepUntil(name, timestamp);
    },
    waitForEvent: (name, options) => step.waitForEvent(name, options),
  };
}

/**
 * Return a subclass of the Workflow class `original` whose `run` passes the instance's modified
 * `step`, and records that the instance began, for the Workflow binding `bindingName`. The
 * generated entry applies this once per binding in `workflows`, so two bindings that run one class
 * keep their changes apart; a caller never calls it.
 */
export function instrumentWorkflowClass(
  original: unknown,
  className: string,
  bindingName: string,
): unknown {
  if (typeof original !== 'function') {
    throw new Error(
      `The suite does not export a Workflow class named ${className}. Export the class, or re-export it, from the suite module.`,
    );
  }
  const Base = original as unknown as new (...parameters: unknown[]) => {
    run(event: unknown, step: unknown): unknown;
  };
  const Instrumented = class extends Base {
    override run(event: { instanceId: string }, step: WorkflowStep): unknown {
      for (const scope of applicableScopes(bindingName, event.instanceId)) {
        if (!scope.started.includes(event.instanceId)) scope.started.push(event.instanceId);
      }
      return super.run(event, instrumentStep(step, bindingName, event.instanceId));
    }
  };
  Object.defineProperty(Instrumented, 'name', { value: original.name });
  return Instrumented;
}

type ResolvedBinding = { bindingName: string; binding: WorkflowBinding };

function resolveWorkflowBinding(binding: unknown): ResolvedBinding {
  if (registration === undefined) {
    throw new Error(
      'No Workflow is registered. Name the binding in the workflows option of runSuiteInWorkerd.',
    );
  }
  for (const name of registration.classes.keys()) {
    const bound = Object.hasOwn(registration.env, name) ? registration.env[name] : undefined;
    if (bound === binding || name === binding) {
      return { bindingName: name, binding: bound as WorkflowBinding };
    }
  }
  throw new Error(
    'The binding is not one of the Workflows named in the workflows option of runSuiteInWorkerd',
  );
}

function newScope(bindingName: string, instanceId: string | undefined): Scope {
  const scope: Scope = {
    bindingName,
    instanceId,
    rules: new Map(),
    allSleepsDisabled: false,
    disabledSleeps: new Set(),
    started: [],
    disposed: false,
  };
  scopes.push(scope);
  return scope;
}

function modifierFor(scope: Scope): WorkflowModifier {
  return {
    async mockStepResult(step, value) {
      scope.rules.set(step.name, { kind: 'result', value });
    },
    async mockStepError(step, error) {
      scope.rules.set(step.name, { kind: 'error', error });
    },
    async disableSleeps(steps) {
      if (steps === undefined) scope.allSleepsDisabled = true;
      else for (const { name } of steps) scope.disabledSleeps.add(name);
    },
  };
}

function handleFor(scope: Scope, onDispose: () => void = () => undefined): WorkflowHandle {
  const dispose = async (): Promise<void> => {
    scope.disposed = true;
    const index = scopes.indexOf(scope);
    if (index !== -1) scopes.splice(index, 1);
    onDispose();
  };
  return {
    async modify(callback) {
      if (scope.disposed) throw new Error('The Workflow handle was disposed');
      await callback(modifierFor(scope));
    },
    dispose,
    [Symbol.asyncDispose]: dispose,
  };
}

/** The status of the instance, or `undefined` until the binding knows it. */
async function statusOfInstance(binding: WorkflowBinding, id: string): Promise<string | undefined> {
  let instance: WorkflowInstance;
  try {
    instance = await binding.get(id);
  } catch (failure) {
    // The binding creates an instance's engine after `create` returns, so `get` fails until then.
    if (failure instanceof Error && failure.message.includes('instance.not_found')) {
      return undefined;
    }
    throw failure;
  }
  const { status } = await instance.status();
  return status;
}

function instanceHandle(resolved: ResolvedBinding, id: string): WorkflowInstanceHandle {
  const scope = newScope(resolved.bindingName, id);
  return {
    id,
    ...handleFor(scope),
    async waitForStatus(status) {
      // Each turn awaits the binding, so the loop yields to the runtime between checks.
      for (;;) {
        const current = await statusOfInstance(resolved.binding, id);
        if (current === status) return;
        if (current !== undefined && FINAL_STATUSES.has(current)) {
          throw Object.assign(
            new Error(
              `The Workflow instance ${id} reached the status ${current} while waiting for ${status}`,
            ),
            { status: current },
          );
        }
      }
    },
  };
}

/**
 * Change how every instance of the Workflow behind `binding` runs, until the handle is disposed:
 * `modify` mocks a step's result or error and disables sleeps. Call it before the instances start.
 * `binding` is the Workflow binding from `env`, or its name, and its name must be a key of the
 * `workflows` option of `runSuiteInWorkerd`.
 */
export function introspectWorkflow(binding: unknown): WorkflowBindingHandle {
  const resolved = resolveWorkflowBinding(binding);
  const scope = newScope(resolved.bindingName, undefined);
  const children: WorkflowInstanceHandle[] = [];
  const own = handleFor(scope, () => {
    for (const child of children) void child.dispose();
  });
  return {
    ...own,
    get() {
      return scope.started.map((id) => {
        const child = instanceHandle(resolved, id);
        children.push(child);
        return child;
      });
    },
  };
}

/**
 * Change how the one instance `id` of the Workflow behind `binding` runs, and wait for its status.
 * Call it before `create` starts the instance, and pass `create` the same `id`.
 */
export function introspectWorkflowInstance(binding: unknown, id: string): WorkflowInstanceHandle {
  return instanceHandle(resolveWorkflowBinding(binding), id);
}
