/**
 * The table of view states that `tests/e2e/15-view-states.spec.ts` drives in the browser and
 * `view-states-walk.test.ts` walks in-process: each view's address, the one request its probe
 * makes, and the states it can be driven into from that address. Both read it from here, so the
 * walk covers every state the browser opens and neither can drift from the other.
 */
import { VIEWS, type ViewName, type ViewStateName } from './views.ts';

export const VIEW_STATE_PATHS: Readonly<Record<ViewName, string>> = {
  home: '/',
  chat: '/chats',
  agents: '/agents',
  'agent-editor': '/agents/new',
  capabilities: '/capabilities',
  workflows: '/workflows',
  runs: '/runs',
  checks: '/checks',
  schedules: '/schedules',
  reviews: '/reviews',
  workers: '/health/workers',
  storage: '/health/storage',
  audit: '/health/audit',
  settings: '/settings',
  goals: '/goals',
  hooks: '/hooks',
  health: '/health',
  // The main host serves no plugin page: its states are `plugin-page.spec.ts`'s, on the host that does.
  'plugin-page': '/plugins/nobody/overview',
};

/** The states driven from the view's own path: a view is not found only at an item's address, which `21-chat.spec.ts` covers. */
export type ViewStateOutcome = Exclude<ViewStateName, 'not-found'> | 'ready';

/** How a view's probe is recognised on the wire, and what an empty answer looks like. */
export type ProbeRoute = {
  /** The URL the probe asks, as Chromium reports it when the test answers it with an error status. */
  readonly url: RegExp;
  readonly matches: (url: URL, body: string) => boolean;
  readonly empty: unknown;
  /** A view that asks more than one question answers each by what the request asked. */
  readonly emptyFor?: (body: string) => unknown;
};

function jsonRpcProbe(method: string): ProbeRoute {
  return {
    url: /\/jsonrpc/,
    matches: (url, body) => url.pathname.endsWith('/jsonrpc') && body.includes(`"${method}"`),
    empty: { items: [] },
  };
}

/** A Bureau operation's request is a JSON-RPC call to `/jsonrpc`, answered with `empty` when the view is empty. */
function bureauProbe(method: string, empty: unknown): ProbeRoute {
  return {
    url: /\/jsonrpc/,
    matches: (url, body) => url.pathname.endsWith('/jsonrpc') && body.includes(`"${method}"`),
    empty,
  };
}

/**
 * Every view that has a probe, at the path the spec opens it: Health reads its bands apart and has
 * none, Home reads what other views read, each card on its own, so it has none either, and the
 * chat list words its own loading, first use and failure inside its pane, so `/chats` has none
 * (`chat-list.spec.ts`). A new chat has one, which `chat/new` states cover.
 */
export type ProbedView = Exclude<ViewName, 'health' | 'home' | 'chat' | 'plugin-page'>;

export const VIEW_STATE_PROBES: Readonly<Record<ProbedView, ProbeRoute>> = {
  agents: bureauProbe('bureau.agents.list', { agents: [] }),
  audit: bureauProbe('bureau.audit.query', { records: [], nextCursor: null }),
  goals: bureauProbe('bureau.goals.list', { goals: [], nextOffset: null }),
  // The Checks page owns its states (`VIEWS.checks.ownsStates`), so only the frame's refusal is
  // driven from here; `checks-states.spec.ts` drives the page's own.
  checks: bureauProbe('bureau.checks.list', { checks: [], nextCursor: null }),
  hooks: bureauProbe('bureau.hooks.list', { hooks: [] }),
  // Never empty (`VIEWS.settings.canBeEmpty`), so the answer is never served as an empty one.
  settings: bureauProbe('bureau.settings.get', {
    values: {},
    effective: {},
    running: {},
    revision: 0,
    persisted: true,
    keys: {},
  }),
  'agent-editor': jsonRpcProbe('bureau.agents.catalog'),
  // Never empty (`VIEWS.capabilities.canBeEmpty`): each tab says its own nothing.
  capabilities: bureauProbe('bureau.agents.catalog', { models: [], tools: [] }),
  // The list joins the engine's definitions with the Bureau's files, so it asks both, and it is
  // empty only when neither lists anything.
  workflows: {
    url: /\/(bureau\/)?jsonrpc/,
    matches: (url, body) =>
      (url.pathname.endsWith('/jsonrpc') && body.includes('"weft.workflows.definitions.list"')) ||
      (url.pathname.endsWith('/jsonrpc') && body.includes('"bureau.workflows.list"')),
    empty: { definitions: [] },
    emptyFor: (body) =>
      body.includes('"bureau.workflows.list"')
        ? { workflows: [], nextOffset: null }
        : { definitions: [] },
  },
  // The runs are the Bureau's: the view asks it for one task and one goal, and is empty only when
  // it has neither. The list asks for a hundred of each, and draws its own states under its own
  // header (`ownsStatesOnPatterns`), so it must be answered the way the probe is: an empty probe
  // with a list of rows beneath it would not be the first-use state, and a failed probe over a list
  // that loaded would not be the error.
  runs: {
    url: /\/jsonrpc/,
    matches: (url, body) =>
      url.pathname.endsWith('/jsonrpc') && /"bureau\.(tasks|goals)\.list"/.test(body),
    empty: { tasks: [], nextPageToken: null },
    emptyFor: (body) =>
      body.includes('"bureau.tasks.list"')
        ? { tasks: [], nextPageToken: null }
        : { goals: [], nextOffset: null },
  },
  schedules: bureauProbe('weft.schedules.list', { items: [], total: 0 }),
  reviews: bureauProbe('bureau.reviews.list', { reviews: [] }),
  workers: jsonRpcProbe('weft.workers.list'),
  storage: jsonRpcProbe('weft.storage.capabilities'),
};

/** The probe a view asks, which Health, Home, the chat list and a plugin page do not have. */
export function viewStateProbe(view: ViewName): ProbeRoute {
  const probe =
    view === 'health' || view === 'home' || view === 'chat' || view === 'plugin-page'
      ? undefined
      : VIEW_STATE_PROBES[view];
  if (probe === undefined) throw new Error(`${view} has no probe to answer`);
  return probe;
}

/** A JSON-RPC probe wants an envelope around its result; a REST or health probe wants the body. */
export function jsonRpcBody(post: string | null, result: unknown): unknown {
  if (post === null) return result;
  const parsed: unknown = JSON.parse(post);
  const id = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'id') : null;
  return { jsonrpc: '2.0', id, result };
}

/** The states each view is driven into from its own address. */
export function viewStatesOf(view: ViewName): ViewStateOutcome[] {
  // Health has no probe, so it is never loading, empty or failing as a view; it is ready, or locked
  // when the principal lacks both scopes. Its bands' own states are covered in the browser spec.
  if (view === 'health') return ['forbidden', 'ready'];
  // Home has no probe either: each of its cards reads on its own, so the view is only ever ready.
  // The chat list is the same: its states are the list's own, drawn in its pane (`chat-list.spec.ts`).
  if (view === 'home' || view === 'chat') return ['ready'];
  // A plugin's page needs a host that serves one, which the main host does not: `plugin-page.spec.ts`
  // drives its ready, loading, failed, not-found and disabled states on the host that does.
  if (view === 'plugin-page') return [];
  // A view that owns its states keeps its header in each, so its page says them and not the frame:
  // its own specification drives them (`schedules-states.spec.ts`). The frame still refuses it.
  if (VIEWS[view].ownsStates === true) return ['forbidden', 'ready'];
  // The Goals list owns its states on its own address (`ownsStatesOnPatterns`), which the spec
  // visits, so its page says them under its header and not the frame: `goal-list.test.ts` drives them.
  if (view === 'goals') return ['forbidden', 'ready'];
  // The reviews probe swallows a Bureau failure such as a 5xx, and the page shows it in a banner
  // beside the engine's reviews (`31-reviews.spec.ts`), so the view is not in the error state for
  // it. A 401 does reach the error state (`view-frame.test.ts`, "the Reviews view").
  const states: ViewStateOutcome[] =
    view === 'reviews' ? ['loading', 'forbidden'] : ['loading', 'error', 'forbidden'];
  if (VIEWS[view].canBeEmpty) states.push('empty');
  states.push('ready');
  return states;
}
