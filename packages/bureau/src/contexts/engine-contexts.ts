import type { SessionListOptions, SessionSummary } from '@lostgradient/operative';

import { BureauError } from '../bureau-errors';
import type { BureauContexts } from '../bureau-types/contexts';
import type { AgentExecutionContexts } from '../weft-execution-driver';

/** Orders summaries and pages them as a session store's `list` does. */
export function sortSummaries(
  summaries: readonly SessionSummary[],
  options: SessionListOptions | undefined,
): SessionSummary[] {
  const sortBy = options?.sortBy ?? 'updatedAt';
  const sortOrder = options?.sortOrder ?? 'desc';
  const sorted = summaries.toSorted((a, b) => {
    const primary = new Date(a[sortBy]).getTime() - new Date(b[sortBy]).getTime();
    const ordered = primary !== 0 ? primary : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    return sortOrder === 'asc' ? ordered : -ordered;
  });
  const offset = options?.offset ?? 0;
  // A session store's default page.
  const limit = options?.limit ?? 100;
  return limit <= 0 ? [] : sorted.slice(offset, offset + limit);
}

/**
 * `bureau.contexts` on a Bureau whose execution engine holds contexts of its own (COR-3189): an id
 * the engine claims is served by the engine, and never reaches Weft; every other id is Weft's, as
 * before. A listing merges both, then orders and pages them together. An operation the engine does
 * not serve refuses its contexts by name.
 */
export function routeEngineContexts(
  weft: BureauContexts,
  engine: AgentExecutionContexts | undefined,
): BureauContexts {
  if (engine === undefined) return weft;
  const refuse = (contextId: string, operation: string): never => {
    throw new BureauError(
      `Context "${contextId}" belongs to the Bureau's execution engine, which does not serve ` +
        `"contexts.${operation}".`,
      'UNSUPPORTED_CAPABILITY',
    );
  };
  const owned = (contextId: string) => engine.owns(contextId);
  return {
    async list(options) {
      // Each source gives its first offset + limit summaries, so the merged page is complete.
      const window = {
        ...options,
        offset: 0,
        limit: (options?.offset ?? 0) + (options?.limit ?? 100),
      };
      const [fromWeft, fromEngine] = await Promise.all([
        // A Bureau with no session store holds no Weft context to list beside the engine's.
        weft.list(window).catch((error: unknown) => {
          if (error instanceof BureauError && error.code === 'NOT_CONFIGURED') return [];
          throw error;
        }),
        engine.list(window),
      ]);
      return sortSummaries([...fromWeft, ...fromEngine], options);
    },
    get: (id) => (owned(id) ? engine.get(id) : weft.get(id)),
    delete: (id, options) => (owned(id) ? engine.delete(id, options) : weft.delete(id, options)),
    rename: (id, title, options) =>
      owned(id) ? engine.rename(id, title, options) : weft.rename(id, title, options),
    archive: (id, options) => (owned(id) ? engine.archive(id, options) : weft.archive(id, options)),
    unarchive: (id, options) =>
      owned(id) ? engine.unarchive(id, options) : weft.unarchive(id, options),
    fork: (id, request) => (owned(id) ? engine.fork(id, request) : weft.fork(id, request)),
    input: (id, request) => (owned(id) ? engine.input(id, request) : weft.input(id, request)),
    signal: async (id, name, payload) =>
      owned(id) ? refuse(id, 'signal') : weft.signal(id, name, payload),
    retract: async (id, request) => (owned(id) ? refuse(id, 'retract') : weft.retract(id, request)),
    forgetGrants: async (id, tools, options) =>
      owned(id) ? refuse(id, 'forgetGrants') : weft.forgetGrants(id, tools, options),
    inputsDeliveredBy: async (taskId, id) =>
      owned(id) ? refuse(id, 'inputsDeliveredBy') : weft.inputsDeliveredBy(taskId, id),
    steer: async (id, request) => (owned(id) ? refuse(id, 'steer') : weft.steer(id, request)),
    steering: async (id) => (owned(id) ? refuse(id, 'steering') : weft.steering(id)),
    window: async (id, options) => (owned(id) ? refuse(id, 'window') : weft.window(id, options)),
    regenerate: async (id, request) =>
      owned(id) ? refuse(id, 'regenerate') : weft.regenerate(id, request),
    discardTurn: async (id, request) =>
      owned(id) ? refuse(id, 'discardTurn') : weft.discardTurn(id, request),
    resumeTurn: async (id, request) =>
      owned(id) ? refuse(id, 'resumeTurn') : weft.resumeTurn(id, request),
    events: async (id, options) => (owned(id) ? refuse(id, 'events') : weft.events(id, options)),
    subscribeEvents: (id, listener, options) =>
      owned(id) ? refuse(id, 'subscribeEvents') : weft.subscribeEvents(id, listener, options),
  };
}
