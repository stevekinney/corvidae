import type { CatalogOperations } from '@lostgradient/bureau-sdk';
import type { HttpClient } from '@lostgradient/weft';
import type { QueryClient } from '@tanstack/svelte-query';

import {
  agentSetupNeeded,
  getAgentCatalog,
  getAgentDefinition,
} from '~/src/lib/agent-definitions.ts';
import { agentsListQuery } from '~/src/lib/agent-queries.ts';
import { AUDIT_EVENT_TYPES } from '~/src/lib/audit-event-types.ts';
import { createBureauClient } from '~/src/lib/bureau-api.ts';
import { queryAudit } from '~/src/lib/bureau-audit.ts';
import { listChecks } from '~/src/lib/bureau-checks.ts';
import { listAgents } from '~/src/lib/bureau-client.ts';
import { getGoal, listGoals } from '~/src/lib/bureau-goals.ts';
import { getHook, listHooks } from '~/src/lib/bureau-hooks.ts';
import { listBureauReviews } from '~/src/lib/bureau-reviews.ts';
import { getSettings } from '~/src/lib/bureau-settings.ts';
import { listTasks } from '~/src/lib/bureau-tasks.ts';
import { defaultAgentQuery, workflowAuthorQuery } from '~/src/lib/default-agent.ts';
import { classifyFault } from '~/src/lib/faults.ts';
import { getPanels, loadPluginApp } from '~/src/lib/host-panels.ts';
import { getPlugins, type PluginStanding } from '~/src/lib/host-plugins.ts';
import { startedFromWorkflows } from '~/src/lib/new-chat-address.ts';
import { findPluginPage } from '~/src/lib/plugin-pages.ts';
import { queryKeys } from '~/src/lib/query.ts';
import {
  CATALOG_STALE_TIME_MS,
  loadCatalog,
  orNotFound,
  resolveWorkflow,
} from '~/src/lib/workflow-catalog.ts';
import { getWorkflowFile } from '~/src/lib/workflow-files.ts';
import { PLUGIN_PAGE_COPY } from './copy/plugin-pages.ts';
import type { ViewLink } from './copy/views.ts';
import type { ViewName } from './views.ts';

/**
 * What a view's probe learned: whether the thing the view lists has nothing in it. A probe whose
 * empty answer is about to change by itself, such as a workflow's runs before its first fire, sets
 * `recheckMs` and names the feed that reports the change (`liveSource`): the frame asks again when
 * that feed carries the event that can fill the view (`application/bureau-event-queries.ts` for the Bureau,
 * `lib/live-source/cache-integration.ts` for the engine), and on a timer, that often, only while the
 * feed is not live. Without it an empty view stays as it is until the person leaves and comes back.
 */
export type ViewProbeResult = {
  readonly empty: boolean;
  readonly recheckMs?: number;
  readonly liveSource?: 'bureau' | 'fleet';
};

/** How long the agents a new chat starts with are trusted before the page asks for them again. */
const AGENT_LIST_STALE_TIME_MS = 5_000;

/** How often an empty runs page asks again while the feed that would fill it is not live, the poll `/tasks/:id` uses for a task that has ended. */
export const RUNS_RECHECK_MS = 5_000;

/**
 * The words a not-found page says for one missing thing when they name something the route's own
 * copy cannot, such as the plugin that is disabled (`ViewProbeFault.words`).
 */
export type ViewProbeFaultWords = {
  readonly title: string;
  readonly description: string;
  readonly back: ViewLink;
};

/** A failure with an HTTP status, for a probe that does not go through Weft's client. */
export class ViewProbeFault extends Error {
  readonly status: number;
  /** The not-found words this fault says in place of the view's own, when it has some. */
  readonly words: ViewProbeFaultWords | undefined;

  constructor(message: string, status: number, words?: ViewProbeFaultWords) {
    super(message);
    this.name = 'ViewProbeFault';
    this.status = status;
    this.words = words;
  }
}

/** The route parameters a probe may depend on. */
export type ViewProbeParameters = Readonly<Record<string, string>>;

/**
 * The one request a view makes before it shows its content, to learn whether the view is loading,
 * empty, failing, or forbidden. A probe asks for the least that settles the question.
 */
export type ViewProbe = (client: HttpClient, queryClient: QueryClient) => Promise<ViewProbeResult>;

/** A fault a probe raises itself for something the Bureau answered, with the status the Bureau would have. */
function notFound(what: string): ViewProbeFault {
  return new ViewProbeFault(`No ${what} was found.`, 404);
}

/**
 * An agent the Bureau does not list can still have a page: one that a disabled plugin ships is
 * `unavailable`, which the list leaves out because it lists what can run, and its page is readable
 * (design rows 39c and 46g), and so is the page of one that only waits to be set up, which says what
 * it waits for (COR-3670). Any other agent the list leaves out is not found. The answer is the
 * page's own read of the agent, so the page does not ask again.
 */
async function probeUnlistedAgent(queryClient: QueryClient, agent: string): Promise<void> {
  let hasPage: boolean;
  try {
    const detail = await queryClient.fetchQuery({
      queryKey: queryKeys.agents.definition(agent),
      queryFn: ({ signal }) => getAgentDefinition(agent, { signal }),
      retry: false,
    });
    hasPage = detail.state === 'unavailable' || agentSetupNeeded(detail) !== undefined;
  } catch (error) {
    if (classifyFault(error)?.kind === 'not-found') throw notFound('agent');
    throw error;
  }
  if (!hasPage) throw notFound('agent');
}

/** The audit log: empty when the caller may see no event, which the Bureau answers for any caller. */
async function probeAudit(
  client: Pick<CatalogOperations, 'bureau.audit.query'>,
): Promise<ViewProbeResult> {
  const page = await queryAudit(client, { types: AUDIT_EVENT_TYPES }, undefined, { limit: 1 });
  return { empty: page.records.length === 0 };
}

/** The checks: empty when the caller sees no result. The Bureau answers any caller with the ones about what it owns. */
async function probeChecks(
  client: Pick<CatalogOperations, 'bureau.checks.list'>,
): Promise<ViewProbeResult> {
  const page = await listChecks(client, {}, undefined, { limit: 1 });
  return { empty: page.checks.length === 0 };
}

/** The goals: empty when the caller has none. The Bureau answers any caller with the goals it owns. */
async function probeGoals(): Promise<ViewProbeResult> {
  const page = await listGoals({ limit: 1 });
  return { empty: page.goals.length === 0 };
}

/**
 * Runs a hooks probe, and lets through the answer of a home that keeps hooks off: the page words
 * that itself, so the frame must not call it a failure or an empty list.
 */
async function unlessHooksAreOff(probe: () => Promise<ViewProbeResult>): Promise<ViewProbeResult> {
  try {
    return await probe();
  } catch (error) {
    if (classifyFault(error)?.kind === 'not-supported') return { empty: false };
    throw error;
  }
}

/**
 * The runs: empty when the Bureau has neither a task nor a goal to list. It never asks the engine,
 * which a caller without `workflows:read` may not, and whose own list does not hold what the Bureau's
 * does (the page lists tasks and goals).
 */
async function probeRuns(): Promise<ViewProbeResult> {
  const [tasks, goals] = await Promise.all([listTasks({ limit: 1 }), listGoals({ limit: 1 })]);
  const empty = tasks.tasks.length === 0 && goals.goals.length === 0;
  // A first run can arrive while the page is open, so an empty page asks again: when the Bureau's
  // feed reports a run or a goal, and on a timer while it does not.
  return empty ? { empty, recheckMs: RUNS_RECHECK_MS, liveSource: 'bureau' } : { empty };
}

/** The editor for a new agent needs the models and tools it may offer, so it asks for them. */
async function probeAgentCatalog(): Promise<ViewProbeResult> {
  await getAgentCatalog();
  return { empty: false };
}

/**
 * The editor for one agent needs an agent file it may edit. A code-defined agent can be read but
 * not written, so it answers as one that is not there, as the Bureau does for a write.
 */
async function probeEditableAgent(queryClient: QueryClient, id: string): Promise<ViewProbeResult> {
  const agent = await getAgentDefinition(id);
  if (agent.source === 'code') {
    throw new ViewProbeFault(`The agent "${id}" is defined in code, so it cannot be edited.`, 404);
  }
  // This is deliberately narrower than the mutable definition query: the editor may name the
  // admitted file while its own read loads, but it must not inherit ready form data or invalidation.
  queryClient.setQueryData(queryKeys.agents.displayName(id), agent.name);
  return { empty: false };
}

/**
 * The list: empty when neither the engine nor the Bureau has a workflow to list. The load goes
 * through the query cache under the list's own key, so the page that follows takes it instead of
 * reading every page of both services again.
 */
async function probeWorkflowList(
  client: HttpClient,
  queryClient: QueryClient,
): Promise<ViewProbeResult> {
  const rows = await queryClient.fetchQuery({
    queryKey: queryKeys.workflowCatalog.list(),
    queryFn: ({ signal }) => loadCatalog(client, { signal }),
    staleTime: CATALOG_STALE_TIME_MS,
    // The frame's probe never retries on its own, and the load it shares does not either.
    retry: false,
  });
  return { empty: rows.length === 0 };
}

/**
 * One workflow type's page, its runs, or its editor. The page and the runs need the type to exist,
 * by the rule `resolveWorkflow` states; the editor needs a file, because a code-defined type has
 * none to edit. The runs are empty when the engine lists none of that type's.
 */
async function probeWorkflowType(
  client: HttpClient,
  type: string,
  pattern: string | undefined,
  queryClient: QueryClient,
): Promise<ViewProbeResult> {
  if (pattern === '/workflows/:workflow/edit') {
    const file = await orNotFound(
      queryClient.fetchQuery({
        queryKey: queryKeys.workflowCatalog.file(type),
        queryFn: ({ signal }) => getWorkflowFile(type, { signal }),
        retry: false,
        gcTime: 0,
      }),
    );
    if (file === undefined) throw notFound('workflow');
    return { empty: false };
  }
  if ((await resolveWorkflow(client, type)) === undefined) throw notFound('workflow');
  if (pattern === '/workflows/:workflow/runs') {
    const page = await client.operations['weft.workflows.list']({ type, limit: 1 });
    // A first run of the type is the engine's `workflow:started`.
    return page.items.length === 0
      ? { empty: true, recheckMs: RUNS_RECHECK_MS, liveSource: 'fleet' }
      : { empty: false };
  }
  return { empty: false };
}

/**
 * A plugin's page: found when a panel the host lists places a page at the address, and loaded when
 * the page the panel serves can be read. Otherwise it is
 * not found, and when the plugin is listed and disabled the fault says so in the words of
 * `PLUGIN_PAGE_COPY.disabled`, with a way to its place in Settings (design rows PL8-11 and PL8-12).
 * The read of the panels goes through the query cache under the sidebar's own key, current each
 * time, so a plugin turned off is not a page the next time it is asked.
 */
async function probePluginPage(
  queryClient: QueryClient,
  plugin: string,
  path: string,
): Promise<ViewProbeResult> {
  const panels = await queryClient.fetchQuery({
    queryKey: queryKeys.hostPanels(),
    queryFn: ({ signal }) => getPanels({ signal }),
    staleTime: 0,
    retry: false,
  });
  const page = findPluginPage(panels, plugin, path);
  if (page !== undefined) {
    // The page the panel serves is read here too, under the key the page reads it under, so a page
    // that cannot be loaded is the frame's failed state and a page being loaded its loading state.
    // A failure is the page's own to word (`pageOwnsFailure`), and "Try again" asks this probe again.
    await queryClient.fetchQuery({
      queryKey: queryKeys.hostPanelPage(plugin, page.app),
      queryFn: ({ signal }) => loadPluginApp(plugin, page.app, { signal }),
      staleTime: 0,
      retry: false,
    });
    return { empty: false };
  }
  let standing: PluginStanding | undefined;
  try {
    const snapshot = await queryClient.fetchQuery({
      queryKey: queryKeys.hostPlugins(),
      queryFn: ({ signal }) => getPlugins({ signal }),
      staleTime: 0,
      retry: false,
    });
    standing = snapshot.plugins.find((candidate) => candidate.descriptor.name === plugin);
  } catch {
    // A host that cannot list its plugins cannot say one is disabled: the address is simply not a page.
  }
  if (standing?.status !== 'disabled') throw notFound('page');
  const title = standing.descriptor.title;
  throw new ViewProbeFault(`The plugin "${plugin}" is disabled.`, 404, {
    title: PLUGIN_PAGE_COPY.disabled.title(title),
    description: PLUGIN_PAGE_COPY.disabled.description,
    back: PLUGIN_PAGE_COPY.disabled.back(title, plugin),
  });
}

/**
 * The probe for a view, or `undefined` when the view needs none because the route itself says
 * what it is showing: one run's detail page handles a run that is missing in its own words.
 */
export function probeFor(
  view: ViewName,
  parameters: ViewProbeParameters,
  pattern?: string,
  search: URLSearchParams = new URLSearchParams(),
): ViewProbe | undefined {
  switch (view) {
    case 'chat':
      // One session's page asks for no probe: the pane reads the session itself and words its own
      // loading, failure, forbidden and not-found states in place of the conversation, so the list of
      // chats beside it stays live in each of them (design rows 17c, 17e, 17j and 17y).
      if (parameters['chat'] !== undefined) return undefined;
      // A new chat needs an agent the Bureau lists: an unknown one is not found. Without `?agent=`
      // it starts with the first agent that can run, and with none the view is empty.
      if (pattern === '/chats/new') {
        const agent = search.get('agent');
        return async (_client, queryClient) => {
          // The page lists the agents too (the pill, the greeting, the other agents to chat with), and
          // takes them from here, so it draws with them on its first frame and never a greeting with
          // no agent in it. The read that fails is this view's error (design row 24p).
          const agents = await queryClient.fetchQuery({
            queryKey: queryKeys.agents.list(),
            queryFn: ({ signal }) => listAgents({ signal }),
            staleTime: AGENT_LIST_STALE_TIME_MS,
            retry: false,
          });
          if (agent === null) {
            const empty = (await queryClient.fetchQuery(defaultAgentQuery())) === null;
            // A chat started from Workflows begins with an agent that can create workflows. None
            // is not an empty view: the page says so in its composer and lets the person choose.
            if (!empty && startedFromWorkflows(search)) {
              await queryClient.fetchQuery(workflowAuthorQuery());
            }
            return { empty };
          }
          const found = agents.find((entry) => entry.name === agent);
          if (found === undefined) throw notFound('agent');
          return { empty: false };
        };
      }
      // The list of chats words its own states (loading, first use, a search that matches nothing,
      // and a read that fails) inside its pane, so the rest of the page stays live in each, and
      // asks for no probe. A goal's or a schedule's session is not listed there either.
      return undefined;
    case 'agents':
      return async (_client, queryClient) => {
        // A completed route prefetch may be stale after another host changes membership. Keep
        // concurrent probe/page reads deduplicated, but make this existence observation current.
        const agents = await queryClient.fetchQuery({ ...agentsListQuery(), staleTime: 0 });
        const agent = parameters['agent'];
        if (agent === undefined) return { empty: agents.length === 0 };
        // Every tab of an agent's page asks only whether the agent is there: a tab that cannot
        // load says so in its own body, under the header and the tabs (design rows 39e and 39f).
        if (!agents.some((entry) => entry.name === agent)) {
          await probeUnlistedAgent(queryClient, agent);
        }
        return { empty: false };
      };
    case 'audit': {
      const client = createBureauClient({ baseUrl: '' });
      return () => probeAudit(client);
    }
    case 'settings':
      // Plugins reads the host's own route, and the page words that read's loading and failure itself;
      // the Settings frame around it still reads the Bureau's settings for the restart notice.
      if (pattern === '/settings/plugins') return undefined;
      // API reference gates on nothing: its groups read for themselves, so one failing or refused
      // engine read must not replace the others. Its registry part words its own states.
      if (pattern === '/settings/api-reference') return undefined;
      // Every other section reads the settings.
      // The settings always have something to show: every key is listed, with a value or without.
      // Asking for them settles whether the caller may read them and whether the Bureau answers.
      return async () => {
        await getSettings();
        return { empty: false };
      };
    case 'goals': {
      // The page that makes a goal asks for nothing: it is where the first one is made.
      if (pattern === '/goals/new') return undefined;
      const goal = parameters['goal'];
      if (goal === undefined) return probeGoals;
      // One goal's page asks for that goal, which settles whether it exists and may be seen.
      return async () => {
        await getGoal(goal);
        return { empty: false };
      };
    }
    case 'hooks': {
      // The page that makes a hook asks for nothing: it is where the first one is written.
      if (pattern === '/hooks/new') return undefined;
      const hook = parameters['hook'];
      // One hook's page asks for that hook, which settles whether it exists and may be seen.
      if (hook !== undefined) {
        return () =>
          unlessHooksAreOff(async () => {
            await getHook(hook);
            return { empty: false };
          });
      }
      return () =>
        unlessHooksAreOff(async () => {
          const hooks = await listHooks();
          return { empty: hooks.length === 0 };
        });
    }
    case 'checks':
      return () => probeChecks(createBureauClient({ baseUrl: '' }));
    case 'capabilities':
      // The catalog is what the page cannot do without: asking for it settles whether the caller
      // may read it. The skills are read by the page, which says so itself when they are missing.
      return probeAgentCatalog;
    case 'agent-editor': {
      const agent = parameters['agent'];
      return agent === undefined
        ? probeAgentCatalog
        : (_client, queryClient) => probeEditableAgent(queryClient, agent);
    }
    case 'workflows': {
      // The page that makes a workflow asks for nothing: it is where the first one is written.
      if (pattern === '/workflows/new') return undefined;
      // The internal workflows are listed from the same catalog and say when there are none.
      if (pattern === '/internal-workflows') return undefined;
      const workflow = parameters['workflow'];
      return workflow === undefined
        ? probeWorkflowList
        : (client, queryClient) => probeWorkflowType(client, workflow, pattern, queryClient);
    }
    case 'runs':
      if (parameters['run'] !== undefined) return undefined;
      return probeRuns;
    case 'schedules':
      // The page that makes a schedule asks for nothing: it is where the first one is made.
      if (pattern === '/schedules/new') return undefined;
      // One schedule's page asks for that schedule, and says in its own words when it is not there.
      if (parameters['schedule'] !== undefined) return undefined;
      return async (client) => {
        const page = await client.operations['weft.schedules.list']({});
        return { empty: page.items.length === 0 };
      };
    case 'reviews':
      // The Bureau's list is what the view can be refused, and nothing else it says is the view's
      // to report: the page reads the engine's reviews itself, when the principal may, and shows the
      // Bureau's own failure in a banner beside them. So the probe lets through the two answers that
      // mean the caller may not see the list: a 403, which the frame shows as forbidden, and a 401
      // (the Bureau does not know the caller), which the frame shows as an error with Retry, as it
      // does for every other view's probe. It swallows any other failure (a 5xx, an unreachable
      // Bureau), and a view with reviews of either kind is never empty here.
      return async () => {
        try {
          await listBureauReviews();
        } catch (error) {
          if (classifyFault(error)?.kind === 'unauthorized') throw error;
        }
        return { empty: false };
      };
    case 'workers':
      return async (client) => {
        await client.operations['weft.workers.list']({});
        return { empty: false };
      };
    case 'storage':
      return async (client) => {
        await client.operations['weft.storage.capabilities']({});
        return { empty: false };
      };
    case 'plugin-page': {
      const plugin = parameters['plugin'];
      const path = parameters['*'];
      return plugin === undefined || path === undefined
        ? undefined
        : (_client, queryClient) => probePluginPage(queryClient, plugin, path);
    }
    case 'home':
      // Home reads what other views read, each card on its own, so one failing read shows its own
      // state inside its own card and never replaces the page.
      return undefined;
    case 'health':
      // The page reads the engine band by band, each with its own scope and its own failure, so a
      // principal holding only one of the page's scopes is not turned away by a probe that needs
      // the other.
      return undefined;
  }
}
