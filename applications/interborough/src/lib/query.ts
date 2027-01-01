/**
 * `QueryClient` factory + query-key helpers (plan §4, T1.5). Frozen after the
 * Phase 1 Foundation gate — see PROJECT-BRIEF "Shared contracts".
 *
 * TanStack Query owns all server state (plan §1.5); this module is the one
 * place that decides its defaults so every domain track builds
 * `createQuery`/`createMutation` calls against the same retry/placeholder/
 * error-reporting behavior instead of re-deciding it per call site.
 *
 * ## Where a fault surfaces (three paths, not one)
 *
 * This client intentionally never sets `throwOnError` on queries — a query
 * failure is meant to degrade the surface to its last-known cached state
 * (plan §5), not unmount it — so `<FaultBoundary>` (`src/application/fault-boundary.svelte`)
 * does NOT see query errors; it only catches exceptions thrown while
 * rendering (a rendering bug, not a wire fault). Route components read
 * `$query.error` directly and pass it through `classifyFault`/`faultTreatment`
 * (`./faults.ts`) to render the same six-treatment `FaultDisplay` banner
 * inline. Mutation failures are the one path this module owns end-to-end:
 * the `mutations.onError` default below reports them as a toast via
 * `showFault`. Three distinct delivery mechanisms for the same
 * classification — not competing ones.
 */
import type { ReviewListFilter, ScheduleFilter } from '@lostgradient/weft';

import { keepPreviousData, QueryClient, type QueryKey } from '@tanstack/svelte-query';

import { showFault } from '~/src/application/toast-host.svelte';
import type { AuditFilter } from './bureau-audit.ts';
import { classifyFault, faultTreatment } from './faults.ts';
import type { WorkflowListQuery } from './filters.ts';

/** `group_by` grammar for `weft.workflows.aggregate` (plan §4, Appendix A) — not a public `@lostgradient/weft` export, so named here. */
export type WorkflowAggregateGroupBy =
  'status' | 'type' | 'failureCategory' | `attribute:${string}`;

/**
 * Query-key builders for every domain (plan §4, list verbatim). Each key is
 * a `readonly` tuple so it hashes stably for TanStack Query's cache and stays
 * assignable wherever a plain `QueryKey` is expected.
 */
export const queryKeys = {
  contexts: {
    /** One chat session, as `bureau.contexts.get` shows it. */
    detail: (contextId: string) => ['contexts', 'detail', contextId] as const,
    /** The newest chats, for a picker that continues one (`bureau.contexts.list`). */
    picker: () => ['contexts', 'picker'] as const,
    /** How full one chat's context window is, and what fills it (`bureau.contexts.window`). */
    window: (contextId: string) => ['contexts', 'window', contextId] as const,
    /** One chat as a row of the chat list, read apart from the chat's own page. */
    row: (contextId: string) => ['contexts', 'row', contextId] as const,
    /** The caller's sessions, all of them or one agent's. */
    list: (agentName: string | null) => ['contexts', 'list', agentName] as const,
    /** The caller's archived chats, which the chat list's archived view lists apart from the rest. */
    archived: () => ['contexts', 'archived'] as const,
    /** Whether any chat is archived (one is read), for the Archived chats row at the list's end. */
    archivedAny: () => ['contexts', 'archived-any'] as const,
    /** One agent's chats under the filters of its page, so pages read under one filter never merge with another's. */
    filtered: (agentName: string, filters: Readonly<Record<string, string>>) =>
      ['contexts', 'list', agentName, filters] as const,
    /** The chats a pending review names that the list's loaded pages do not hold, by id. */
    waiting: (contextIds: readonly string[]) => ['contexts', 'waiting', contextIds] as const,
    /** The newest chat, read by the first-run checklist to learn whether the person has had one. */
    firstRun: () => ['contexts', 'first-run'] as const,
    /** The newest chats, for Home's Recent chats card (`bureau.contexts.list`). */
    recent: (limit: number) => ['contexts', 'recent', limit] as const,
    /** One agent's chats, whoever started them, read to count the segments of its Chats tab. */
    counts: (agentName: string) => ['contexts', 'counts', agentName] as const,
    /** Every session the caller owns, read to count and date each agent's chats. */
    usage: () => ['contexts', 'usage'] as const,
    /** The chats' titles, read by the notification feed to name what finished. */
    titles: () => ['contexts', 'titles'] as const,
    /** Every session, read by the runs list to name the chat each run belongs to. */
    runs: () => ['contexts', 'runs'] as const,
  },
  /** What an agent remembers (`bureau.memory.*`), under one agent's identifier. */
  memory: {
    /** Every query of one agent's memory, for the invalidation a forget or a correction needs. */
    all: (agentId: string) => ['memory', agentId] as const,
    list: (agentId: string) => ['memory', agentId, 'list'] as const,
    /** The agent's quarantined memories, which `bureau.memory.list` answers for `state: 'quarantined'`. */
    quarantined: (agentId: string) => ['memory', agentId, 'quarantined'] as const,
    /** Whether the agent has any quarantined memory, which decides if the tab offers their view. */
    quarantinedAny: (agentId: string) => ['memory', agentId, 'quarantined-any'] as const,
    search: (agentId: string, query: string) => ['memory', agentId, 'search', query] as const,
    detail: (agentId: string, id: string) => ['memory', agentId, 'detail', id] as const,
  },
  agents: {
    list: () => ['agents', 'list'] as const,
    /** The first listed agent that can run, or `null` (`lib/default-agent.ts`). */
    default: () => ['agents', 'default'] as const,
    /** The first listed agent that can run and has the Create workflow tool, or `null` (`lib/default-agent.ts`). */
    workflowAuthor: () => ['agents', 'workflow-author'] as const,
    /** Every agent definition, invalid files included (`bureau.agents.definitions.list`). */
    definitions: () => ['agents', 'definitions'] as const,
    /** One agent as `bureau.agents.definitions.get` shows it. */
    definition: (id: string) => ['agents', 'definition', id] as const,
    /** The display name a route-admission probe learned before an editor reads its full definition. */
    displayName: (id: string) => ['agents', 'display-name', id] as const,
    /** What a person changed on one code agent, and the hash a save names (`bureau.agents.overrides.get`). */
    overrides: (id: string) => ['agents', 'overrides', id] as const,
    /** The versions of one agent that have run (`bureau.agents.definitions.revisions`). */
    revisions: (id: string) => ['agents', 'revisions', id] as const,
    /** The saved versions of one agent (`bureau.agents.versions.list`). */
    versions: (id: string) => ['agents', 'versions', id] as const,
    /** What finds one agent by its identifier: schedules, workflows and hooks (`bureau.agents.references`). */
    references: (id: string) => ['agents', 'references', id] as const,
    /** The models and tools an agent may name (`bureau.agents.catalog`). */
    catalog: () => ['agents', 'catalog'] as const,
    /** The models a session of one agent may be switched to (`bureau.agents.models`). */
    models: (agentName: string) => ['agents', 'models', agentName] as const,
  },
  /** The tool sources the host saved (`GET /host/tool-sources`). */
  toolSources: {
    list: () => ['tool-sources', 'list'] as const,
    /** The agent files a removal of one source would leave invalid. */
    removal: (id: string) => ['tool-sources', 'removal', id] as const,
    /** A saved source as Edit connection reads it (COR-2436). */
    editing: (id: string) => ['tool-sources', 'editing', id] as const,
  },
  /** The executable skills the host discovered (`bureau.skills.list`). */
  skills: {
    list: () => ['skills', 'list'] as const,
    /** The agents that name each skill, read from the code-defined agents' own statements. */
    users: () => ['skills', 'users'] as const,
    /** One skill's SKILL.md (`bureau.skills.get`, COR-2435). */
    instructions: (name: string) => ['skills', 'instructions', name] as const,
  },
  /** The guardrails installed in the Bureau (`bureau.guardrails.list`). */
  guardrails: {
    list: () => ['guardrails', 'list'] as const,
  },
  /** The Workflows area: the engine's definitions joined with the Bureau's files (`lib/workflow-catalog.ts`). */
  workflowCatalog: {
    list: () => ['workflow-catalog', 'list'] as const,
    /** What the engine says of the code-defined types the list shows: their counts and schedules. */
    activity: (names: readonly string[]) => ['workflow-catalog', 'activity', names] as const,
    /** How many times each internal type has run, and when it last did (`/internal-workflows`). */
    internalActivity: (names: readonly string[]) =>
      ['workflow-catalog', 'internal-activity', names] as const,
    /** The newest runs of one type, from the Bureau for a file and the engine for a code type. */
    recentRuns: (kind: 'code' | 'agent-authored', type: string) =>
      ['workflow-catalog', 'recent-runs', kind, type] as const,
    /** How many runs one type has and its newest, which the page's header and its Runs tab say. */
    headline: (type: string) => ['workflow-catalog', 'headline', type] as const,
    /** One type, and what each service says of it. */
    detail: (type: string) => ['workflow-catalog', 'detail', type] as const,
    /** One workflow file as `bureau.workflows.get` shows it, for the editor. */
    file: (type: string) => ['workflow-catalog', 'file', type] as const,
    /**
     * What saving the editor's draft of one file would do (`bureau.workflows.impact`), over the file
     * with the hash `base` that the save is written against, so a new file on disk asks again.
     */
    impact: (type: string, base: string | null, draft: string) =>
      ['workflow-catalog', 'impact', type, base, draft] as const,
    /** The schedules that start one type (`weft.schedules.list` with `workflowType`). */
    schedules: (type: string) => ['workflow-catalog', 'schedules', type] as const,
    /** A code-defined workflow's description and registered contract (`bureau.workflows.internal.get`). */
    codeSource: (type: string) => ['workflow-catalog', 'code-source', type] as const,
    /** The run revisions and total saved count for one workflow (`bureau.workflows.revisions`). */
    revisions: (type: string) => ['workflow-catalog', 'revisions', type] as const,
    /** Every saved version of one workflow's file (`bureau.workflows.history`). */
    savedVersions: (type: string) => ['workflow-catalog', 'saved-versions', type] as const,
  },
  /** The caller's goals (`bureau.goals.list`). */
  goals: {
    list: () => ['goals', 'list'] as const,
    /** One goal, read by its page. */
    detail: (goalRunId: string) => ['goals', 'detail', goalRunId] as const,
    /** Every goal, a page at a time, read by the runs list and a run's page for a goal's attempts. */
    runs: () => ['goals', 'runs'] as const,
    /** The checks a goal may name (`bureau.validators.list`), read by the goal form. */
    validators: () => ['goals', 'validators'] as const,
    /** One attempt's verdict (`bureau.goals.verdict`), read when its panel is opened. */
    verdict: (goalRunId: string, attemptIndex: number) =>
      ['goals', 'verdict', goalRunId, attemptIndex] as const,
  },
  /** The trigger and hook action kinds running plugins contribute (`bureau.plugins.contributions`). */
  pluginKinds: () => ['plugin-kinds'] as const,
  /** The embedding memory uses, the switch to another and the embedders registered (`bureau.memory.embedding`). */
  memoryEmbedding: () => ['embedding', 'status'] as const,
  /** The catalog rows that can answer decisions, with their availability and the row that answers (`bureau.decisions.models`). */
  decisionModels: () => ['decisions', 'models'] as const,
  /** The model providers running plugins contribute, with their plugins' configuration schemas (`bureau.plugins.contributions`). */
  contributedProviders: () => ['plugin-kinds', 'providers'] as const,
  /** The caller's hooks (`bureau.hooks.*`) and the event kinds a hook can listen to. */
  hooks: {
    list: () => ['hooks', 'list'] as const,
    /** The hooks scoped to one agent, which that agent's Hooks tab lists. */
    ofAgent: (agent: string) => ['hooks', 'of-agent', agent] as const,
    /** One hook, read by its page. */
    detail: (hookId: string) => ['hooks', 'detail', hookId] as const,
    /** The newest deliveries of one hook. */
    deliveries: (hookId: string) => ['hooks', 'deliveries', hookId] as const,
    /** The workflows a hook can start, or be limited to. */
    workflows: () => ['hooks', 'workflows'] as const,
    /** The schedules a hook can be limited to. */
    schedules: () => ['hooks', 'schedules'] as const,
    /** The event kinds a hook can listen to (`bureau.events.catalog`). */
    events: () => ['hooks', 'events'] as const,
  },
  /** The audit log, narrowed by a search (`bureau.audit.query`). */
  audit: {
    list: (filter: AuditFilter) => ['audit', 'list', filter] as const,
    /** How many events a filter matches, read once beside the first page. */
    total: (filter: AuditFilter) => ['audit', 'total', filter] as const,
    /** Whether the log holds any event at all, asked once a filtered read finds none. */
    anyEvent: () => ['audit', 'any-event'] as const,
    /** The schedules' names, which the events of a schedule are worded with. */
    schedules: () => ['audit', 'schedules'] as const,
  },
  /** The check results, under the filter the address holds as its query string (`bureau.checks.list`). */
  checks: {
    list: (filter: string) => ['checks', 'list', filter] as const,
    /** The agents the Agent chip offers, which the catalog names besides the rows' own. */
    agents: () => ['checks', 'agents'] as const,
  },
  /** The Bureau's runtime settings: their values (`bureau.settings.get`) and their schema (`bureau.settings.schema`). */
  settings: {
    snapshot: () => ['settings', 'snapshot'] as const,
    schema: () => ['settings', 'schema'] as const,
  },
  workflows: {
    list: (filter: WorkflowListQuery) => ['workflows', 'list', filter] as const,
    detail: (id: string) => ['workflows', 'detail', id] as const,
    /** The Bureau's record of one instance of a workflow file (`bureau.workflows.runs.get`). */
    fileRun: (id: string) => ['workflows', 'file-run', id] as const,
    events: (id: string, cursor?: string) => ['workflows', 'events', id, cursor] as const,
    aggregate: (groupBy: WorkflowAggregateGroupBy, filter: WorkflowListQuery) =>
      ['workflows', 'aggregate', groupBy, filter] as const,
    /** Which of the agents a workflow builder's steps name need a model while no provider is connected. */
    builderBlockedAgents: (agentIds: readonly string[]) =>
      ['workflows', 'builder', 'provider-blocked', agentIds] as const,
    /** The activities a step can call and the code workflows a `workflow` step can start (`bureau.workflows.catalog`). */
    builderCatalog: () => ['workflows', 'builder', 'catalog'] as const,
  },
  schedules: {
    list: (filter: ScheduleFilter) => ['schedules', 'list', filter] as const,
    /** What the Bureau knows of the engine's schedules: the agent each runs, and the workflow files (`lib/schedule-kinds.ts`). */
    overlay: () => ['schedules', 'overlay'] as const,
    /** The newest fire each schedule that missed one recorded, for the bell. Under `list`, so a fleet event that changes the schedules reads it again. */
    missedFires: () => ['schedules', 'list', 'missed-fires'] as const,
    /** The Bureau's own view of every schedule (`bureau.schedules.list`), for Home's missed-runs row and for the name of a scheduled run in Running now. Under `list`, so a fleet event reads it again. */
    bureau: () => ['schedules', 'list', 'bureau'] as const,
    /** What the schedule rows read besides the schedules: the engine's workflow types, the agents, and what needs attention. Under `list`, so a fleet event that changes the schedules reads it again. */
    rowContext: () => ['schedules', 'list', 'row-context'] as const,
    /** The agents each workflow ran in its last saved version, for the rows of workflows that cannot load. Under `list` for the same reason. */
    workflowAgents: (workflowTypes: readonly string[]) =>
      ['schedules', 'list', 'workflow-agents', workflowTypes] as const,
    /** Which of the agents the rows name need a model, read from each agent's definition. Under `list` for the same reason. */
    modelAgents: (agentIds: readonly string[]) =>
      ['schedules', 'list', 'model-agents', agentIds] as const,
    /** Whether the agent the new schedule page has chosen needs a model while no provider is connected. */
    providerBlocked: (agentName: string) =>
      ['schedules', 'new', 'provider-blocked', agentName] as const,
  },
  workers: {
    list: () => ['workers', 'list'] as const,
    manifests: (workerIds: readonly string[]) => ['workers', 'manifests', workerIds] as const,
    manifest: (workerId: string) => ['workers', 'manifest', workerId] as const,
    rejections: () => ['workers', 'rejections'] as const,
    /** Deployment versions and routing pointers (COR-277). */
    deployments: () => ['workers', 'deployments'] as const,
  },
  queues: {
    list: () => ['queues', 'list'] as const,
    /** The waiting and failed-for-good tasks of one queue, for one tab of the Workers page. */
    tasks: (queue: string, tab: string) => ['queues', 'tasks', queue, tab] as const,
  },
  diagnostics: () => ['diagnostics'] as const,
  /** `weft.alerts.list`: the alert rules firing now, read by the Alerts tab and the Health line. */
  activeAlerts: () => ['system', 'alerts', 'active'] as const,
  conformance: {
    /** `weft.conformance.targets` (COR-160): the worker commands the server can run. */
    targets: () => ['conformance', 'targets'] as const,
  },
  /** Diagnostics narrowed by provenance filters; extends `diagnostics()` so one prefix invalidates both. */
  diagnosticsFiltered: (filters: Readonly<Record<string, string | undefined>>) =>
    ['diagnostics', 'filtered', filters] as const,
  tasks: {
    detail: (operationId: string) => ['tasks', 'detail', operationId] as const,
    /** `weft.tasks.deliveries` (COR-284): the server's answers to one task's result submissions. */
    deliveries: (operationId: string) => ['tasks', 'deliveries', operationId] as const,
    /** `weft.tasks.deadletters.get` (COR-284): a dead-lettered attempt's retained result. */
    deadLetter: (operationId: string) => ['tasks', 'dead-letter', operationId] as const,
  },
  reviews: {
    list: (filter: ReviewListFilter) => ['reviews', 'list', filter] as const,
    /**
     * The inbox's merged list (`bureau.reviews.list`): the Bureau's reviews and the engine's in one
     * list, waiting (`pending`) or decided (`resolved`). It sits under `['reviews', 'list']`, so a
     * fleet frame about a review asks it again, and under `['reviews']`, which every decision does.
     */
    inbox: (status: 'pending' | 'resolved') => ['reviews', 'list', 'inbox', status] as const,
  },
  /** The Bureau's tasks (`bureau.tasks.*`), apart from `tasks`, which is the engine's task ledger. */
  bureauTasks: {
    detail: (taskId: string) => ['bureau-tasks', 'detail', taskId] as const,
    /** The tasks of one chat session, paged, under the session's own entry. */
    ofSession: (contextId: string) => ['bureau-tasks', 'session', contextId] as const,
    /** One step's reply details (`bureau.tasks.inspect` with `step`). */
    step: (taskId: string, step: number) => ['bureau-tasks', 'step', taskId, step] as const,
    /** One run's hook plan and the hooks that threw (`bureau.tasks.inspect`, COR-2115). */
    hooks: (taskId: string) => ['bureau-tasks', 'hooks', taskId] as const,
    /** Why one failed run failed (`bureau.tasks.explain`, COR-2533), for an agent run or an instance. */
    explanation: (runId: string) => ['bureau-tasks', 'explanation', runId] as const,
    /** What a model wrote about why one failed agent run failed, when asked (COR-2534). */
    modelExplanation: (runId: string) => ['bureau-tasks', 'model-explanation', runId] as const,
    /** The steps of one workflow run, read by its page for what they used and cost (COR-3266). */
    stepsOf: (runId: string) => ['bureau-tasks', 'steps-of', runId] as const,
    /** Every task, read by the Goals list for what each attempt's run cost (COR-3266). */
    goalCosts: () => ['bureau-tasks', 'goal-costs'] as const,
    /** How many runs are running now: working or not yet started, never waiting on a person. */
    running: () => ['bureau-tasks', 'running'] as const,
    /**
     * The newest runs of one chat session, read while the chat waits for the run a decision made
     * elsewhere continues it with (COR-2016). Under the session's entry, so what invalidates the
     * session's runs invalidates this too.
     */
    sessionLatest: (contextId: string) => ['bureau-tasks', 'session', contextId, 'latest'] as const,
    /**
     * The run a chat is on, read while it goes on for what it waits for its Worker for (COR-3671).
     * `turn` counts the chat's runs on this page, so a run never shows what the one before it waited for.
     */
    sessionWait: (contextId: string, turn: number) =>
      ['bureau-tasks', 'session', contextId, 'wait', turn] as const,
  },
  /** What needs attention now (`bureau.health.attention`), for the sidebar's Health dot. */
  bureauAttention: {
    count: () => ['bureau-attention', 'count'] as const,
    /** The rules that are firing, for the notification bell. */
    alerts: () => ['bureau-attention', 'alerts'] as const,
    /** Every problem, for Home's Needs attention card. */
    items: () => ['bureau-attention', 'items'] as const,
    /** The whole list and its checks, for the Health page. */
    list: () => ['bureau-attention', 'list'] as const,
  },
  /** The caller's notifications (`bureau.notifications.*`, COR-1941). */
  bureauNotifications: {
    list: () => ['bureau-notifications', 'list'] as const,
  },
  /** The Bureau's reviews (`bureau.reviews.*`), apart from `reviews`, which is the engine's. */
  bureauReviews: {
    list: () => ['bureau-reviews', 'list'] as const,
    detail: (reviewId: string) => ['bureau-reviews', 'detail', reviewId] as const,
    /** Every review read by its id: an approval superseded at a new round keeps its id. */
    details: () => ['bureau-reviews', 'detail'] as const,
  },
  /** Raw `weft.system.registry` response (and projections of it) for consumers that read it unvalidated. */
  registry: () => ['registry'] as const,
  /**
   * The `parseRegistrySnapshot`-validated snapshot behind contract verification
   * (Worker detail, System → Registry). Its own entry, so a raw response cached
   * under `registry()` never reaches the verification panels unvalidated
   * (COR-162). It sits under the `registry` prefix, so invalidating
   * `registry()` refreshes it too.
   */
  registrySnapshot: () => ['registry', 'snapshot'] as const,
  /** `weft.realms.diagnostics` (COR-243) — host-wide, no query params. */
  realms: () => ['realms'] as const,
  retention: () => ['retention'] as const,
  metrics: () => ['metrics'] as const,
  principal: () => ['principal'] as const,
  /** Where the host keeps what a person may edit by hand (`/host/paths`). */
  hostPaths: () => ['host', 'paths'] as const,
  /** Who this session is and the scopes of Interborough's API it holds (`/host/session`). */
  hostSession: () => ['host', 'session'] as const,
  /** The remote A2A calls the audit trail kept, newest first (`bureau.audit.query`, type `a2a.call`). */
  a2aCalls: () => ['a2a', 'calls'] as const,
  /** The key prefixes the Bureau writes, which the storage explorer locks (`/host/storage`). */
  hostStorage: () => ['host', 'storage'] as const,
  /** When the host cleans up, and how the last clean-up went (`/host/clean-up`). */
  hostCleanUp: () => ['host', 'clean-up'] as const,
  /** How many keys storage holds under a prefix, and its size (`/host/storage/summary`). */
  hostStorageSummaries: () => ['host', 'storage', 'summary'] as const,
  hostStorageSummary: (prefix: string) => ['host', 'storage', 'summary', prefix] as const,
  /** The model providers, the models they offer, and the catalog edits (`/host/providers`). */
  hostProviders: () => ['host', 'providers'] as const,
  /** The agents that name a model of one provider, read before the provider is disconnected. */
  hostProviderAgents: (provider: string) => ['host', 'providers', 'agents', provider] as const,
  /** The plugins the host loaded, what they add, and their secrets (`/host/plugins`). */
  hostPlugins: () => ['host', 'plugins'] as const,
  /** The runs a plugin's agents have in flight, read as the question to turn it off opens (COR-2235). */
  hostPluginRuns: (plugin: string) => ['host', 'plugins', 'runs', plugin] as const,
  /** The plugin panels the host serves, which the run page mounts (`/host/panels`). */
  hostPanels: () => ['host', 'panels'] as const,
  /** One panel's page and its security metadata, which a plugin's page mounts (`/host/plugins/<plugin>/apps/<app>`). */
  hostPanelPage: (plugin: string, app: string) => ['host', 'panels', 'page', plugin, app] as const,
  /** The probe behind a view's loading, empty, error, and forbidden states (`application/view-frame.svelte`). */
  view: (view: string, instance: string | null) => ['view', view, instance] as const,
  /** `weft.system.lease` (COR-124), read only by the Health page's Health tab. */
  systemLease: () => ['system', 'lease'] as const,
  /** The `weft.workflows.revisions.*`/`weft.workflows.active.get` catalog operations (WFT-11/WFT-115) — per-workflow-name keys, additive (WFT-115). */
  catalog: {
    revisions: (name: string) => ['catalog', 'revisions', name] as const,
    /** `weft.workflows.revisions.get` (COR-1464) — extends `revisions(name)`, so invalidating the list invalidates every open detail too. */
    revision: (name: string, revision: string) => ['catalog', 'revisions', name, revision] as const,
    active: (name: string) => ['catalog', 'active', name] as const,
  },
} as const;

/**
 * The filter for every list and search of one agent's memory, which any change makes stale, and
 * not the details of one memory: a memory that was forgotten has none to read again, and asking
 * would answer the page's own outcome with "not found".
 */
export function memoryListingsFilter(agentId: string): {
  readonly queryKey: readonly unknown[];
  readonly predicate: (query: { readonly queryKey: readonly unknown[] }) => boolean;
} {
  return {
    queryKey: ['memory', agentId],
    predicate: (query) => query.queryKey[2] !== 'detail',
  };
}

/**
 * The instance a view frame keys its probe under for one workflow type's route, so the page that
 * finds the type gone can ask the frame to look again (`queryKeys.view('workflows', instance)`).
 */
export function workflowViewInstance(pattern: string, type: string): string {
  return `${pattern}:${type}`;
}

/**
 * Query-key prefixes that identify a paginated/filtered list (plan §4:
 * "keepPreviousData placeholder for lists"). `workers.list`/`queues.list`
 * take no filter argument (Appendix A has no query params for either
 * endpoint) so there is nothing for `keepPreviousData` to smooth over — a
 * refetch of an unparameterized key isn't a "switched page/filter" the user
 * is waiting through. `diagnostics`/`registry`/`retention`/`metrics`/
 * `principal` are single-resource fetches, not lists, for the same reason.
 */
const LIST_QUERY_KEY_PREFIXES: readonly QueryKey[] = [
  ['workflows', 'list'],
  ['schedules', 'list'],
  ['reviews', 'list'],
];

const MAX_QUERY_RETRIES = 3;

/**
 * Retry predicate shared by every query (plan §4: "retry policy that never
 * retries 4xx faults"). `classifyFault` returning `null` means the error
 * never crossed the Weft fault wire — a network blip, a dropped connection —
 * which is transient and worth retrying. Of the six wire treatments, only
 * `internal` is: the other five describe the CURRENT state of the resource
 * or request (missing, conflicting, invalid, unauthorized, unsupported) and
 * retrying with the same input reproduces the identical fault. A request that got no answer
 * (`unreachable`) retries too: the host may be back before the last attempt. `Timeout`
 * (`FaultCode`) is bucketed under `internal` in `faults.ts` specifically so
 * it retries here — see that module's comment.
 */
function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;

  const treatment = classifyFault(error);
  return treatment === null || treatment.kind === 'internal' || treatment.kind === 'unreachable';
}

/**
 * Builds the app's single `QueryClient` (plan §4). Defaults:
 *   - queries never retry a classified 4xx-shaped fault (`shouldRetryQuery`).
 *   - list queries (`LIST_QUERY_KEY_PREFIXES`) keep the previous page's data
 *     visible while refetching, instead of flashing to a loading state.
 *   - any mutation error is reported as a toast via the fault mapping
 *     (`showFault`) — call sites needing a different treatment pass their
 *     own `onError` to `createMutation`, which replaces this default
 *     (TanStack Query merges the two option objects; it does not run both).
 *   - `notifyOnChangeProps: 'all'` disables TanStack Query's default
 *     "tracked properties" optimization, which only notifies subscribers
 *     when a result property that was actually READ on the previous render
 *     changes. Several route components derive booleans like `isLoading`
 *     from short-circuited expressions (`scopeGranted && query.isPending`)
 *     — once the left side goes false, the right side stops being read, so
 *     the tracked-properties set silently drops `isPending` and a later
 *     settle never notifies the component (confirmed empirically: the
 *     dashboard's critical-alerts band hangs on its loading skeleton
 *     forever after a query resolves, and stops hanging the moment
 *     anything else in the component unconditionally reads the same
 *     property). `'all'` trades a small amount of over-notification for
 *     correctness independent of which properties a given render happens
 *     to touch.
 */
export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        notifyOnChangeProps: 'all',
      },
      mutations: {
        onError: (error) => {
          showFault(faultTreatment(error));
        },
      },
    },
  });

  for (const prefix of LIST_QUERY_KEY_PREFIXES) {
    client.setQueryDefaults(prefix, { placeholderData: keepPreviousData });
  }

  return client;
}
