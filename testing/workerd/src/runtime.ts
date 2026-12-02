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
 * lost and `ctx.storage` survives.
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
