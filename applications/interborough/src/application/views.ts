import type { AuthorizationScope } from '~/src/lib/scopes.svelte.ts';

/**
 * Every view Interborough has. A view is what a sidebar entry opens, and it owns states besides
 * its content: loading, empty, error, forbidden, and, for one that opens an item by its address,
 * not found (`view-frame.svelte`). Several routes
 * can render one view, such as a run's list and one run's detail.
 */
export const VIEW_NAMES = [
  'home',
  'chat',
  'agents',
  'agent-editor',
  'capabilities',
  'workflows',
  'runs',
  'checks',
  'schedules',
  'reviews',
  'workers',
  'storage',
  'audit',
  'settings',
  'goals',
  'hooks',
  'health',
  'plugin-page',
] as const;

export type ViewName = (typeof VIEW_NAMES)[number];

/**
 * The states a view can be in besides showing its content. `not-found` is for a view that opens
 * one item by the address, such as a chat session: an item that does not exist, and one the
 * caller may not see, both answer it, because the server does not tell them apart.
 */
export const VIEW_STATES = ['loading', 'empty', 'error', 'forbidden', 'not-found'] as const;

export type ViewStateName = (typeof VIEW_STATES)[number];

/**
 * What kind of page a route is (design row 17f). A page's width follows its kind, not its area:
 * `list` holds stacked records, `list-detail` is a list with the open item beside it, `table` is a
 * page of rows read across,
 * `editor` is an editor with a side panel, `overview` is cards read across the page in columns
 * (Home), `form` is a form filled in from top to bottom, and `reading` is prose and cards read
 * down the page. `panes` is a page that is nothing but a list and its detail, each pane carrying
 * its own inset (the chats): the outlet pads it not at all.
 */
export const PAGE_KINDS = [
  'list',
  'list-detail',
  'panes',
  'table',
  'editor',
  'overview',
  'form',
  'reading',
] as const;

export type PageKind = (typeof PAGE_KINDS)[number];

/**
 * How wide a page is: `reading` bounds it to the reading column at the leading gutter, `content`
 * bounds it to Cinder's content width at the leading gutter, `full` gives it the outlet width, and
 * `panes` removes outlet padding. The shell writes it to the outlet as `data-width`, from the
 * route, so it is on the outlet from the first frame, before the route's code is loaded and before
 * any pane measures its container. It is the only thing that sets a page's width: a page root never
 * caps itself, so every page of one width shares one frame and its header's actions stay put from
 * page to page (owner, 2026-12-15).
 */
export const VIEW_WIDTHS = ['reading', 'content', 'full', 'panes'] as const;

export type ViewWidth = (typeof VIEW_WIDTHS)[number];

/**
 * The width of a kind of page: a list, a list with its detail and a table share the one content
 * frame, an editor with a side panel and the overview's columns need the outlet, and a form or
 * prose keeps the reading width.
 */
export function pageWidth(kind: PageKind): ViewWidth {
  if (kind === 'panes') return kind;
  if (kind === 'list' || kind === 'list-detail' || kind === 'table') return 'content';
  return kind === 'form' || kind === 'reading' ? 'reading' : 'full';
}

/** What a view needs from the principal before it asks the server anything. */
export type ViewDefinition = {
  /**
   * The scopes the engine console gates the view on, any one of which opens it; none for a view
   * Bureau serves.
   */
  readonly scopes: readonly AuthorizationScope[];
  /**
   * Whether the view can have nothing to show. A view that always has something, such as the
   * engine's workers page with its task ledger and deployments, has no empty state.
   */
  readonly canBeEmpty: boolean;
  /**
   * Whether the location is the view's way of creating its first item, such as the start picker
   * on `/runs/new`. An empty view offers a link there, so the frame shows the view's own
   * content for that location instead of the empty state it just came from.
   */
  readonly creating?: (search: URLSearchParams, pathname: string) => boolean;
  /**
   * Whether the page draws its own loading state. The frame then shows the page while its probe is
   * still pending, instead of the generic loading heading, so the page's navigation and heading are
   * real text and only its rows are placeholders (Settings, design row 48t). A failed or refused
   * probe still replaces the page with the frame's forbidden state.
   */
  readonly pageOwnsLoading?: boolean;
  /**
   * The route patterns of this view whose page draws its own loading state, as `pageOwnsLoading`
   * does for the whole view: a workflow's page shows its header and tabs from the route at once and
   * only its body is a placeholder (Workflows, row 63a).
   */
  readonly pageOwnsLoadingOn?: readonly string[];
  /**
   * The route patterns of this view whose page draws its own empty state under its own header, for
   * a list whose heading, subtitle and "+" stay when nothing is listed (first use, Workflows rows
   * 12h and 60q). The frame then shows the page when its probe says empty, instead of the frame's
   * own empty state, while `data-state` still says `empty`. Every other state, and every other
   * route of the view, stays the frame's.
   */
  readonly pageOwnsEmptyOn?: readonly string[];
  /**
   * Whether the page words its own failure. The frame then shows the page when its probe fails
   * (not when it is refused), instead of replacing it with the generic error, so the page's
   * navigation and heading stay and only its content is the error state; and a failed refresh
   * of what the page already shows is the page's banner, not the frame's (Settings, design row
   * 50m: "with nothing to show, the full error state replaces the section").
   */
  readonly pageOwnsFailure?: boolean;
  /**
   * The route patterns of this view whose page words its own failure, as `pageOwnsFailure` does for
   * the whole view: the Workflows list keeps its header and "+" over its own error panel.
   */
  readonly pageOwnsFailureOn?: readonly string[];
  /**
   * Whether the page draws its own loading, empty, failed and refresh-failed states under its own
   * header, which a list page needs (its heading, its filter bar and its "+" stay in every state).
   * The frame still probes and still says what it learned in `data-state`, and it still refuses
   * (forbidden, not found), but it renders the page in every other state instead of replacing it,
   * and it draws no refresh error above it. The page reads its words from `VIEW_COPY`, so the
   * frame and the page never say them two ways.
   */
  readonly ownsStates?: boolean;
  /**
   * The route patterns of this view that own their states, as {@link ViewDefinition.ownsStates}
   * says for the whole view. A view whose routes are not all list pages (the Agents list, an agent's
   * page and its memory) names only the list's pattern here, so the other routes keep the frame's
   * loading, empty and failed states.
   */
  readonly ownsStatesOnPatterns?: readonly string[];
};

export const VIEWS: Readonly<Record<ViewName, ViewDefinition>> = {
  // The page at `/`, first in the sidebar. It reads what other views read, each card on its own, so
  // the view itself has nothing to probe and is never empty.
  home: { scopes: [], canBeEmpty: false },
  chat: { scopes: [], canBeEmpty: true },
  // The list at `/agents` keeps its header, segments and "+" in every state, so it draws its own
  // loading, empty and failed states; an agent's page and its memory leave them to the frame.
  agents: { scopes: [], canBeEmpty: true, ownsStatesOnPatterns: ['/agents'] },
  // `/agents/new` and `/agents/:agent/edit`. Never empty: it is where an agent is made. The new
  // editor owns its cold catalog loading control, so Model is visible while the catalog arrives.
  'agent-editor': { scopes: [], canBeEmpty: false, pageOwnsLoadingOn: ['/agents/new'] },
  // The tools and skills agents can use. Never empty as a view: each tab says its own nothing.
  capabilities: { scopes: [], canBeEmpty: false },
  // The catalog of definitions, and under it one type's page, its runs, and its editor. It can be
  // empty when neither the engine nor the Bureau lists a workflow, and a type's runs can be empty.
  workflows: {
    scopes: ['workflows:read'],
    canBeEmpty: true,
    // The catalog list renders every non-terminal state itself, including a host that does not
    // answer. Detail and run routes still leave their unreachable state to the frame.
    ownsStatesOnPatterns: ['/workflows'],
    // The list keeps its header and its "+" over its first-use state; a type's runs say theirs in the frame.
    pageOwnsEmptyOn: ['/workflows'],
    // Workflow detail, its editor and Run setup draw their headings before their bodies load (rows 63a, 65u, 58w).
    pageOwnsLoadingOn: [
      '/workflows',
      '/workflows/:workflow',
      '/workflows/:workflow/edit',
      '/workflows/:workflow/run',
    ],
    // The list keeps its header over its own loading skeleton and its own error panel.
    pageOwnsFailureOn: ['/workflows', '/workflows/:workflow/run'],
  },
  // The list and one run's page read the Bureau's tasks and goals, which hold no console scope. Only
  // the workflow sections of a run, the start picker, and the aggregate view read the engine, and they say
  // so themselves when the caller may not.
  //
  // The list at `/runs` keeps its header, its "+" and its filter bar in every state, so it draws its
  // own loading, empty (first use) and failed states (`routes/workflows/runs/run-list.svelte`); a
  // run's page and the start picker, which share the view, leave them to the frame.
  runs: {
    scopes: [],
    canBeEmpty: true,
    creating: (_search, pathname) => pathname === '/runs/new',
    ownsStatesOnPatterns: ['/runs'],
  },
  // The results of every check, newest first (COR-2114). It holds no console scope: the Bureau shows a
  // caller the results about what it owns, and `bureau.audit:read` and `bureau.goals:read` widen that.
  // The list keeps its header and its filter bar in every state, so the page draws its own loading,
  // empty, failed and load-more states (`routes/checks/checks-list.svelte`), as Hooks does; the frame
  // still refuses it (forbidden).
  checks: { scopes: [], canBeEmpty: true, ownsStates: true },
  schedules: {
    scopes: ['schedules:read'],
    canBeEmpty: true,
    ownsStates: true,
  },
  // What is waiting on the caller. It holds no console scope: the console drops the Bureau's, and
  // the Bureau answers the caller its own reviews. The page shows its own empty state, because
  // the engine's reviews are listed beside the Bureau's and the probe asks only the Bureau. It draws
  // its own loading too: the header, the segments with a dash for each count, the J and K hint and
  // three placeholder rows, at once (row 26a).
  reviews: { scopes: [], canBeEmpty: false, pageOwnsLoadingOn: ['/reviews'] },
  // The Health tab keeps its heading, its tab bar and its Live indicator in every state, so the page
  // draws its own loading, empty and failed states under them (`routes/workers/workers-states.svelte`).
  workers: { scopes: ['system:read'], canBeEmpty: false, ownsStates: true },
  storage: { scopes: ['storage:admin'], canBeEmpty: false },
  // Holds no console scope: the Bureau shows each caller the records about what it owns, and a
  // principal that may see none is answered with an empty page, so owner scoping is the gate. The
  // Health tab keeps its heading and tab bar, and the log its filters, in every state, so the page
  // draws its own loading, empty, failed and refresh-failed states (`routes/audit/index.svelte`).
  audit: { scopes: [], canBeEmpty: true, ownsStates: true },
  // The Bureau's runtime settings. They are deployment-wide, so no owner scopes them, and the view
  // holds no console scope: the Bureau answers the scopes it declares. It always has something to show.
  settings: { scopes: [], canBeEmpty: false, pageOwnsLoading: true, pageOwnsFailure: true },
  // In the sidebar after Schedules. Holds no console scope, as the audit trail holds none: a caller
  // sees the goals it owns. `/goals/new` is where the first goal is made, so it is never empty. The
  // list at `/goals` keeps its header and its "+" in every state, so it draws its own loading, empty
  // and failed states (`routes/goals/goal-list.svelte`); so does one goal's page, whose heading reads
  // "Goal" and whose Attempts heading stays while it loads (`routes/goals/goal-detail.svelte`). The
  // frame still says a goal is missing or refused.
  goals: { scopes: [], canBeEmpty: true, ownsStatesOnPatterns: ['/goals', '/goals/:goal'] },
  // In the sidebar after Capabilities. Holds no console scope: a caller sees the hooks it owns. A home that
  // keeps hooks off answers the page's own words, not the frame's. `/hooks/new` is where the first
  // hook is made, so the frame never calls the view empty there. The list keeps its header in every
  // state, so the page draws its own loading, empty, failed and refresh-failed states
  // (`routes/hooks/hook-list.svelte`); the editor reads its own hook and says so when it cannot.
  hooks: { scopes: [], canBeEmpty: true, ownsStates: true },
  // The operator's page: `system:read` alone reaches it, and so does `workflows:read` alone. Each
  // count and band that needs a scope the caller lacks shows a dash instead of failing the page.
  health: { scopes: ['system:read', 'workflows:read'], canBeEmpty: false },
  // A page a plugin's panel places at `/plugins/<plugin>/<path>` (COR-2213). It holds no scope: a
  // caller who can open Interborough can open its plugin pages. The probe settles whether the host
  // serves the address (not found, or a plugin that is disabled), and the page words its own
  // loading, in a skeleton named for the panel, and its own failure, since both name the panel by a
  // title the frame does not know.
  'plugin-page': { scopes: [], canBeEmpty: false, pageOwnsLoading: true, pageOwnsFailure: true },
};
