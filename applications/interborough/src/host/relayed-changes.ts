/**
 * COR-3235: the changes of a run a host relays straight to Weft. Bureau records who shaped each run,
 * and these never reach it, so before the engine takes one the run is marked as shaped by someone
 * who cannot be named. A run that cannot be marked is not changed.
 *
 * The mark is made at the engine, under every transport of Weft's server, and only for what that
 * server's requests do: Bureau calls the same engine and records its own callers.
 * `weft.workflows.signal`, `bulk.signal` and `startorsignal` (for a run that already exists) end in
 * `signal`; `weft.workflows.update` in `submitCoordinatedUpdate`; `attributes.set` in
 * `setAttributes`; `weft.activities.complete` and `fail` in the async activity methods. A run
 * `startorsignal` creates has no record, which reads the same. A fork is marked after the engine
 * has made it, so a model call it made before then was judged without the mark.
 *
 * Not covered: a relayed write of raw storage (`weft.storage.*`) can change any record there is, and
 * a schedule written by Weft's own operations is not an existing run.
 *
 * @module relayed-changes
 */
import type { ServeOptions } from '@lostgradient/weft';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The engine methods by which a relayed call changes a run that already exists, each with the run it
 * names by its first argument.
 */
const CHANGES_OF_A_RUN = {
  signal: (runId: string) => runId,
  setAttributes: (runId: string) => runId,
  submitCoordinatedUpdate: (runId: string) => runId,
  completeAsyncActivity: runOfTaskToken,
  failAsyncActivity: runOfTaskToken,
} as const;

/** The run an activity's task token names (`async-act:v1:<run>:<step>:<attempt>`), if it is one. */
function runOfTaskToken(token: string): string | undefined {
  return /^async-act:v1:(.+):[^:]+:[^:]+$/u.exec(token)?.[1];
}

type Method = (...args: unknown[]) => unknown;

/** Puts what `wrap` makes of the engine's `name` in its place, on this engine alone. */
function replace(engine: object, name: string, wrap: (original: Method) => Method): void {
  const method: unknown = Reflect.get(engine, name);
  if (typeof method !== 'function')
    throw new Error(`The engine has no "${name}" to see a relayed change by.`);
  Reflect.set(
    engine,
    name,
    wrap((...args) => Reflect.apply(method, engine, args) as unknown),
  );
}

/** Whether `value` is an object of handlers, rather than one of the platform's own. */
function isTable(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * The server host to serve Weft with: `host` itself for a home with one person, and otherwise one
 * whose requests mark every run they change.
 */
export function markingRelayedChanges(options: {
  readonly shared: boolean;
  readonly engine: NonNullable<ServeOptions['engine']>;
  readonly mark: (runId: string) => Promise<void>;
  readonly host: ServeOptions['host'];
}): ServeOptions['host'] {
  const { shared, engine, mark, host } = options;
  if (!shared) return host;
  const relayed = new AsyncLocalStorage<true>();

  for (const [name, runOf] of Object.entries(CHANGES_OF_A_RUN)) {
    // With no request of the server's behind it, the call goes through as it came, no hop added.
    replace(engine, name, (change) => (subject, ...rest) => {
      const runId =
        relayed.getStore() === true && typeof subject === 'string' ? runOf(subject) : undefined;
      return runId === undefined
        ? change(subject, ...rest)
        : mark(runId).then(() => change(subject, ...rest));
    });
  }

  // A fork is a new run, whose identifier is the engine's to give: it is marked once it has one.
  replace(engine, 'fork', (fork) => (...args) => {
    if (relayed.getStore() !== true) return fork(...args);
    return Promise.resolve(fork(...args)).then(async (handle) => {
      const forked: unknown = Reflect.get(Object(handle), 'id');
      if (typeof forked === 'string') await mark(forked);
      return handle;
    });
  });

  /** `handlers`, each run as part of a request of the server's. */
  function within<Handlers>(handlers: Handlers): Handlers {
    if (typeof handlers === 'function') {
      return new Proxy(handlers, {
        apply: (target, self, args) =>
          relayed.run(true, () => Reflect.apply(target, self, args) as unknown),
      });
    }
    if (!isTable(handlers)) return handlers;
    const copy = { ...handlers };
    for (const name of Object.keys(copy)) Reflect.set(copy, name, within(Reflect.get(copy, name)));
    return copy;
  }

  return (serverOptions) =>
    host({
      ...serverOptions,
      fetch: within(serverOptions.fetch),
      ...(serverOptions.routes === undefined ? {} : { routes: within(serverOptions.routes) }),
      ...(serverOptions.websocket === undefined
        ? {}
        : { websocket: within(serverOptions.websocket) }),
    });
}
