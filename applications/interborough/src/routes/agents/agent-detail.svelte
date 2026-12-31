<script lang="ts">
  /**
   * An agent's page: one frame with one header over six tabs, each at its own address
   * (`lib/agent-paths.ts`): Chats (`/agents/:agent`, the chats had with it, filtered), Instructions
   * (`/instructions`, the body of its file and the reference documents it reads), Access
   * (`/access`, its tools and when each asks first, its skills, guardrails and budgets), Hooks
   * (`/hooks`, the hooks limited to it), Memory (`/memory`, what it remembers, with the open memory
   * in `?selected=`) and Settings (`/settings`, its model and step limit, Delete, and its saved
   * versions with Restore). A reload and the breadcrumb keep the tab. An address from before the
   * tabs had paths of their own (`?tab=access`) is replaced with the tab's path, and one that names
   * no tab is Chats.
   *
   * The header is the same on every tab (board PageAgent, rows 38a to 38c): the agent's name with
   * its identifier small and monospaced beside it when the name does not already say it, its description, a status line (what its chats
   * are doing and how many there are), and, for an agent that needs a model while no provider is
   * connected, the reason it cannot answer with a link to connect one. Its actions are Edit for an
   * agent file the owner keeps, Duplicate for one defined in code or shipped by a plugin (the way to
   * a file of one's own; a running code agent is also changed in place, on its Settings and Access
   * tabs, as versions of its overrides), and New chat, the one
   * primary action, except that it is secondary while the Chats tab shows its own empty state,
   * whose New chat is then the page's only primary (row 39p). The tab bar carries each tab's count
   * once it is known. Choosing a tab writes its address and keeps the page mounted, so the header
   * and the tab bar never reload; a tab only opens on a click or Enter, because each one is a
   * history entry. A link, the breadcrumb, and back and forward between tabs keep the page too:
   * the route outlet mounts one page for one agent, and another agent is another page.
   *
   * Each tab's body words its own loading, failure and old data (`agent-tab-state.svelte`), so the
   * header and the tabs stay live while it does, and while a tab that fails to render shows the
   * fault boundary's error state in its panel. While a tab shows data its last read failed to
   * refresh, Edit is held back (`agent-tab-stale.ts`).
   *
   * An agent a disabled plugin ships is not in the agent list, which lists what can run, so the
   * page reads it from its definition: its status is Unavailable, New chat is held with the reason,
   * Duplicate stays, and a banner over every tab says why, with Enable and restart
   * (`agent-unavailable-banner.svelte`).
   */
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  import {
    Alert,
    Button,
    PageHeader,
    StaleRegion,
    StatusDot,
    Tabs,
    Tooltip,
  } from '@lostgradient/cinder';
  import { CopyPlus, Pencil, Plus } from '@lucide/svelte';
  import {
    createInfiniteQuery,
    createMutation,
    createQuery,
    useQueryClient,
  } from '@tanstack/svelte-query';

  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import {
    AGENT_EDITOR_COPY,
    AGENT_PAGE_COPY,
    AGENT_SETUP_COPY,
    AGENTS_COPY,
  } from '~/src/application/copy/agents.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
  import FaultBoundary from '~/src/application/fault-boundary.svelte';
  import { hasToastHost, showToast } from '~/src/application/toast-host.svelte';
  import { chatReadiness, CHAT_READINESS_PATHS } from '~/src/application/first-run.ts';
  import {
    agentDuplicatePath,
    agentEditPath,
    agentPath,
    agentTabPath,
    isAgentTab,
    pluginOfAgent,
    type AgentTab,
  } from '~/src/lib/agent-paths.ts';
  import {
    agentFaultOf,
    agentSetupNeeded,
    duplicateAgent,
    getAgentDefinition,
    getAgentOverrides,
    type AgentDetail,
  } from '~/src/lib/agent-definitions.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { agentsListQuery } from '~/src/lib/agent-queries.ts';
  import { listAllContexts } from '~/src/lib/bureau-client.ts';
  import { listHooks } from '~/src/lib/bureau-hooks.ts';
  import { combinePages } from '~/src/lib/combine-pages.ts';
  import { getPlugins } from '~/src/lib/host-plugins.ts';
  import { getProviders } from '~/src/lib/host-providers.ts';
  import { listMemories, MEMORY_PAGE_SIZE } from '~/src/lib/memory-client.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import AgentAccess from './agent-access.svelte';
  import type { ChatCounts } from './agent-chat-filters.ts';
  import { nameSaysIdentifier } from './agent-list-model.ts';
  import { AgentOverridesBinding, isOverridable, overridableDetail } from './agent-overrides.ts';
  import AgentChats from './agent-chats.svelte';
  import { AgentDocuments } from './agent-documents.svelte.ts';
  import AgentDuplicateDialog from './agent-duplicate-dialog.svelte';
  import AgentHooks from './agent-hooks.svelte';
  import AgentInstructions from './agent-instructions.svelte';
  import AgentMemory from './agent-memory.svelte';
  import AgentSettings from './agent-settings.svelte';
  import AgentSetupNotice from './agent-setup-notice.svelte';
  import AgentTabState from './agent-tab-state.svelte';
  import AgentUnavailableBanner from './agent-unavailable-banner.svelte';
  import {
    agentStatusLine,
    allowedToolCount,
    chatUsageByAgent,
    copiedFromNotice,
    newChatPath,
    tabCountText,
  } from './agent-presentation.ts';
  import { provideAgentTabStale } from './agent-tab-stale.ts';

  const id = untrack(() => router.current.params['agent'] ?? '');
  const plugin = pluginOfAgent(id);
  const copy = AGENT_PAGE_COPY;
  const queryClient = useQueryClient();

  /** The tab the address names: the last segment of its route, and Chats for the agent's own path. */
  function tabOfRoute(): AgentTab {
    const last = router.current.route?.pattern.split('/').at(-1) ?? '';
    return isAgentTab(last) ? last : 'chats';
  }

  let activeTab = $state<string>(untrack(tabOfRoute));

  const agents = createQuery(agentsListQuery);
  const listed = $derived(agents.data?.find((entry) => entry.name === id));

  // The agent's own statement of itself: the tabs other than Chats read it, the header counts an
  // agent file's tools from it, and it is what says that an agent the list leaves out is held back
  // by a disabled plugin. On Chats an agent defined in code needs none of that: its listing names
  // its tools.
  const definition = createQuery(
    () => ({
      queryKey: queryKeys.agents.definition(id),
      queryFn: ({ signal }) => getAgentDefinition(id, { signal }),
      enabled:
        agents.data !== undefined &&
        (listed === undefined || listed.kind === 'file' || activeTab !== 'chats'),
      retry: false,
    }),
    undefined,
  );
  const unavailable = $derived(listed === undefined && definition.data?.state === 'unavailable');
  // COR-2429: an agent a person disabled is left out of the list too, and its page still opens.
  const disabled = $derived(listed === undefined && definition.data?.state === 'disabled');

  // COR-3670: an agent that waits to be set up is in no list of what can run either. Its page says what
  // it waits for on every tab, and its tabs still read and save it.
  const setup = $derived(agentSetupNeeded(definition.data));
  const documents = new AgentDocuments(readAgain);
  /**
   * The agent as it is now, for the page too, or `undefined` when it can't be read. Asked past the
   * query, whose own read can be cancelled by the next one and then answers what it had before.
   */
  async function readAgain(): Promise<AgentDetail | undefined> {
    try {
      const read = await getAgentDefinition(id);
      queryClient.setQueryData(queryKeys.agents.definition(id), read);
      return read;
    } catch {
      return undefined;
    }
  }
  $effect(() => {
    const read = definition.data;
    if (read !== undefined) untrack(() => documents.refresh(read));
  });
  const toasts = hasToastHost();
  /** Whether the last save here left the agent waiting. */
  let savedStillWaits = $state(false);
  /**
   * After a save on one of the tabs. While the agent waited, the page says itself whether it can run
   * now, and answers `true`, so that the tab doesn't say "Saved" beside a reason it can't.
   */
  function tabSaved(): boolean {
    const waited = setup !== undefined;
    documents.saved();
    savedStillWaits = false;
    if (waited) void sayWhetherItRuns();
    return waited;
  }
  async function sayWhetherItRuns(): Promise<void> {
    const data = await readAgain();
    if (data === undefined) return;
    documents.take(data);
    savedStillWaits = agentSetupNeeded(data) !== undefined;
    if (toasts && !savedStillWaits) {
      showToast(AGENT_SETUP_COPY.runs(data.name), { variant: 'success' });
    }
  }

  // An agent defined in code that the catalog runs (a built-in agent, or a running plugin's) is
  // changed through its overrides (COR-2229): they are read here, beside its definition, and the
  // Settings and Access tabs are given the agent as a definition with them applied, and a writer
  // that saves each change as the next version of the overrides (`agent-overrides.ts`).
  const overridable = $derived(isOverridable(definition.data));
  const overrides = createQuery(
    () => ({
      queryKey: queryKeys.agents.overrides(id),
      queryFn: ({ signal }) => getAgentOverrides(id, { signal }),
      enabled: overridable,
      retry: false,
    }),
    undefined,
  );
  const overridesBinding = new AgentOverridesBinding(id);
  $effect(() => {
    const state = overrides.data;
    if (state !== undefined && overridable) overridesBinding.sync(state);
  });
  /** The agent as the Settings and Access tabs take it: a code agent with its overrides applied. */
  const tabDetail = $derived(
    overridable && definition.data !== undefined && overrides.data !== undefined
      ? overridableDetail(definition.data, overrides.data)
      : definition.data,
  );
  /** What the tabs write overrides through, once the overrides are read. */
  const settingsOverrides = $derived(
    overridable && overrides.data !== undefined
      ? { write: overridesBinding.writerFor('settings'), ownTools: overrides.data.ownTools }
      : undefined,
  );
  // An override replaces the agent's own Asks or guardrails whole, so while the agent states some
  // (the Bureau reports them as what a copy would drop) that are not overridden yet, the Access tab
  // holds them as they are. Changing the tools drops the agent's own Asks as well (an override of
  // the tools rebuilds the run's toolbox with only the Asks the overrides state), so the tools are
  // held with them. A built-in agent reports nothing it would drop, because its own policy cannot
  // be read, so for it both are held until they are overridden.
  const keptOwn = $derived(
    overridable && overrides.data !== undefined && definition.data !== undefined
      ? (['approvals', 'guardrails'] as const).filter(
          (key) =>
            (plugin === null || definition.data?.dropped.includes(key) === true) &&
            overrides.data?.overrides[key] === null,
        )
      : [],
  );
  const accessOverrides = $derived(
    overridable && overrides.data !== undefined
      ? {
          write: overridesBinding.writerFor('access'),
          ownTools: overrides.data.ownTools,
          keptOwn,
        }
      : undefined,
  );
  // Both reads make a tab: it waits for the overrides too, and a failure of either is its failure.
  const editPending = $derived(definition.isPending || (overridable && overrides.isPending));
  const editError = $derived(definition.error ?? (overridable ? overrides.error : null));
  const editUpdatedAt = $derived(
    overridable
      ? Math.min(definition.dataUpdatedAt, overrides.dataUpdatedAt)
      : definition.dataUpdatedAt,
  );
  function retryEdit(): void {
    void definition.refetch();
    if (overridable) void overrides.refetch();
  }
  /** The agent's name as a person reads it, and its description: the listing's, or its definition's. */
  const name = $derived(
    (listed?.kind === 'code' && plugin === null
      ? agentLabel(id, agents.data)
      : listed?.displayName) ??
      // One that was just set up is read as ready before the list of what can run says so.
      (definition.data !== undefined && (definition.data.state !== 'invalid' || setup !== undefined)
        ? agentLabel(definition.data.name, undefined)
        : undefined),
  );
  const description = $derived(
    listed !== undefined ? listed.description : (definition.data?.description ?? null),
  );
  // A copy whose source has changed since it was made (COR-2234): the Bureau answers the version the
  // source is at now beside the one the copy recorded, and the page compares the two and nothing else.
  const copiedFrom = $derived(copiedFromNotice(definition.data, agents.data, name));
  // The top bar's trail names the agent as a person reads it, once the Bureau has answered.
  usePageLabel(() => ({ path: agentPath(id), label: name }));

  // The chats a person started, as the agent list counts them, so the list and the page agree.
  const chats = createQuery(
    () => ({
      queryKey: queryKeys.contexts.usage(),
      queryFn: ({ signal }) => listAllContexts({ signal, origin: 'chat' }),
      retry: false,
    }),
    undefined,
  );
  const usage = $derived(
    chats.data === undefined ? undefined : chatUsageByAgent(chats.data).get(id),
  );
  // Every chat the Chats tab lists before a filter is chosen, whoever started it. The tab opens on
  // Anyone and leaves archived chats out, so its own count and its segments count the same rows.
  const listedChats = createQuery(
    () => ({
      queryKey: queryKeys.contexts.counts(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listAllContexts({ signal, agentName: id, archived: 'exclude' }),
      retry: false,
    }),
    undefined,
  );
  const listedUsage = $derived(
    listedChats.data === undefined ? undefined : chatUsageByAgent(listedChats.data).get(id),
  );
  const status = $derived(
    agentStatusLine(usage, {
      known: chats.data !== undefined,
      unavailable,
      othersStarted: (listedUsage?.count ?? 0) > 0,
    }),
  );
  /** The counts the Chats tab's segments carry: the chats it lists for anyone, by state. */
  const chatCounts = $derived<ChatCounts | undefined>(
    listedChats.data === undefined
      ? undefined
      : {
          all: listedUsage?.count ?? 0,
          'needs-you': listedUsage?.waiting ?? 0,
          running: listedUsage?.running ?? 0,
        },
  );
  /** Whether the Chats tab is its empty state, where its own New chat is the page's one primary (row 39p). */
  let chatsEmpty = $state(false);
  const newChatVariant = $derived(activeTab === 'chats' && chatsEmpty ? 'secondary' : 'primary');
  // The empty Chats tab says "No chats yet" itself, so the header does not say it again there.
  const shownStatus = $derived(
    activeTab === 'chats' && chatsEmpty && status?.text === copy.header.noChats
      ? undefined
      : status,
  );

  // Whether any provider is connected, the rule the first-run checklist states. An agent that runs
  // on a model cannot answer without one; one that names no model, such as a script, or that runs on
  // a paired Worker can.
  const providers = createQuery(
    () => ({
      queryKey: queryKeys.hostProviders(),
      queryFn: ({ signal }) => getProviders({ signal }),
      retry: false,
    }),
    undefined,
  );
  const needsProvider = $derived(
    !unavailable &&
      listed !== undefined &&
      providers.data !== undefined &&
      chatReadiness({
        agents: [{ media: listed.media, worker: listed.worker }],
        providers: providers.data.providers,
      }) === 'needs-provider',
  );

  // The plugin's title, as Settings › Plugins shows it, for the one line on each tab that names the
  // plugin of any plugin's agent, and the words about a disabled one.
  const plugins = createQuery(
    () => ({
      queryKey: queryKeys.hostPlugins(),
      queryFn: ({ signal }) => getPlugins({ signal }),
      enabled: plugin !== null,
      retry: false,
    }),
    undefined,
  );
  const pluginTitle = $derived(
    plugins.data?.plugins.find((entry) => entry.descriptor.name === plugin)?.descriptor.title ??
      /^Plugin (.+) is disabled$/.exec(definition.data?.unavailable?.message ?? '')?.[1] ??
      plugin ??
      '',
  );

  // The memory tab's own query, so the count and the tab warm each other. A failure drops the count
  // and keeps the tab: the tab itself says why it cannot show memories.
  //
  // A forgotten memory stays in the server's list until its Undo toast closes and the forget is
  // answered, so the count leaves it out by identifier (row 45s). The set lives here, not in the
  // tab, because a forget sent as the tab is left is still unanswered when the tab is gone.
  const forgottenMemories = new SvelteSet<string>();
  const memories = createInfiniteQuery(
    () => ({
      queryKey: queryKeys.memory.list(id),
      queryFn: ({ pageParam, signal }) =>
        listMemories(id, { limit: MEMORY_PAGE_SIZE, offset: pageParam }, { signal }),
      initialPageParam: 0,
      getNextPageParam: (last) => last.nextOffset ?? undefined,
      retry: false,
    }),
    undefined,
  );
  const memoryCount = $derived(
    memories.data === undefined
      ? undefined
      : combinePages(
          memories.data.pages,
          (page) => page.memories,
          (memory) => memory.id,
        ).filter((memory) => !forgottenMemories.has(memory.id)).length,
  );

  // The Hooks tab's own query, for its count.
  const hooks = createQuery(
    () => ({
      queryKey: queryKeys.hooks.ofAgent(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listHooks({ scope: { kind: 'agent', id } }, { signal }),
      retry: false,
    }),
    undefined,
  );

  const counts = $derived({
    chats: tabCountText(chatCounts?.all),
    access: tabCountText(
      definition.data === undefined && listed?.tools === undefined
        ? undefined
        : allowedToolCount(definition.data, listed?.tools),
    ),
    hooks: tabCountText(hooks.data?.length),
    memory: tabCountText(memoryCount, memories.hasNextPage),
  });

  // How many tab bodies show data a read failed to refresh: while any does, Edit is held back.
  let staleTabs = $state(0);
  let staleReason = $state<string | undefined>(undefined);
  provideAgentTabStale((reason) => {
    staleTabs += 1;
    staleReason = reason;
    return () => {
      staleTabs -= 1;
      if (staleTabs === 0) staleReason = undefined;
    };
  });

  let duplicateProblem = $state<string | null>(null);
  /** The confirmation before a copy that leaves something out, and what it lists. */
  let confirmOpen = $state(false);
  let confirmError = $state<string | null>(null);
  let droppedItems = $state<readonly string[]>([]);
  let duplicateButton = $state<HTMLElement | null>(null);

  /** What a failed read or write of a copy says, in the words of the fault. */
  function duplicateFaultWords(error: unknown): string {
    const fault = agentFaultOf(error);
    const words = copy.plugin;
    if (fault.kind === 'identifier-taken') return words.exists(id.slice(id.indexOf(':') + 1));
    if (fault.kind === 'not-found') return words.notLoaded;
    if (fault.kind === 'forbidden') return words.forbidden;
    return words.failed;
  }

  // Duplicate writes a copy of a plugin's agent into the owner's agents and opens it: the way to an
  // agent file of one's own, beside changing the agent in place through its overrides.
  const duplicate = createMutation(() => ({
    mutationFn: () => duplicateAgent(id),
    onMutate: () => {
      duplicateProblem = null;
      confirmError = null;
    },
    onSuccess: (result) => {
      confirmOpen = false;
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definitions() });
      router.navigate(agentPath(result.id));
    },
    onError: (error) => {
      // While the question is open the failure shows in it, with Duplicate armed as the retry.
      if (confirmOpen) confirmError = duplicateFaultWords(error);
      else duplicateProblem = duplicateFaultWords(error);
    },
  }));

  // Pressing Duplicate reads the source's definition now, because the Bureau states what a copy
  // would lose there, before any write. A list with something in it asks first; an empty one (a
  // plugin's file agent loses nothing) writes at once; a read that fails writes nothing.
  let reading = $state(false);
  async function startDuplicate(): Promise<void> {
    reading = true;
    duplicateProblem = null;
    try {
      const source = await queryClient.fetchQuery({
        queryKey: queryKeys.agents.definition(id),
        queryFn: ({ signal }) => getAgentDefinition(id, { signal }),
        staleTime: 0,
      });
      if (source.dropped.length === 0) {
        duplicate.mutate();
        return;
      }
      droppedItems = [...source.dropped];
      confirmError = null;
      confirmOpen = true;
    } catch (error) {
      duplicateProblem = duplicateFaultWords(error);
    } finally {
      reading = false;
    }
  }

  const editPath = agentEditPath(id);
  // Duplicate on an agent defined in code opens the form for a new agent filled from it.
  const duplicatePath = agentDuplicatePath(id);
  const connectPath = CHAT_READINESS_PATHS['needs-provider'];

  // The address owns the tab, so a tab can be linked and the back button returns to it:
  // `activeTab` follows the route, and a tab the person picks writes the address before Tabs
  // commits it (`onValueChangeRequest`), so a jump through history to an older tab is only read,
  // never written back over. Choosing a tab keeps the page mounted: the address names the same
  // agent. A tab holding changes that are not saved may refuse the move and ask first (row 39b);
  // the tab the address still names is then the one Tabs keeps, so the asking tab stays mounted.
  function requestTab(next: string): string {
    if (!isAgentTab(next) || tabOfRoute() === next) return next;
    router.navigate(agentTabPath(id, next), { keep: true });
    return tabOfRoute();
  }

  $effect(() => {
    const fromUrl = tabOfRoute();
    if (fromUrl !== activeTab) activeTab = fromUrl;
  });

  // An address from before each tab had a path (`?tab=access`) goes to the tab's path, in place;
  // one that names no tab is Chats. Any other part of the query stays.
  $effect(() => {
    const named = router.search.get('tab');
    if (named === null) return;
    const search = new URLSearchParams(router.search);
    search.delete('tab');
    const query = search.size === 0 ? '' : `?${search.toString()}`;
    const tab: AgentTab = isAgentTab(named) ? named : 'chats';
    untrack(() =>
      router.navigate(`${agentTabPath(id, tab)}${query}`, { replace: true, keep: true }),
    );
  });
</script>

{#snippet identifier()}
  <code class="ib-agent-id" data-testid="agent-identifier">{id}</code>
{/snippet}

{#snippet headerActions()}
  {#if plugin !== null}
    <!-- A plugin's agent, running or held back, has Duplicate here for a copy the owner keeps. A
         held agent names its only available recovery action in full; a running code agent is also
         changed in place, on its Settings and Access tabs. -->
    <Tooltip text={copy.plugin.duplicate}>
      <Button
        data-changes
        variant="secondary"
        size="sm"
        loading={reading || (duplicate.isPending && !confirmOpen)}
        onclick={(event) => {
          duplicateButton = event.currentTarget;
          void startDuplicate();
        }}
      >
        <CopyPlus aria-hidden="true" size={14} />
        {copy.plugin.duplicate}
      </Button>
    </Tooltip>
  {:else if listed?.kind === 'file' || definition.data?.source === 'file'}
    <Button href={router.href(editPath)} variant="secondary" size="sm" mutating>
      {#snippet leadingIcon()}<Pencil aria-hidden="true" size={14} />{/snippet}
      {AGENT_EDITOR_COPY.editAction}
    </Button>
  {:else}
    <!-- An agent defined in code has no file to edit. Nothing is written here: the copy is named
         and created in the form. -->
    <Button href={router.href(duplicatePath)} variant="secondary" size="sm">
      {#snippet leadingIcon()}<CopyPlus aria-hidden="true" size={14} />{/snippet}
      {copy.duplicate}
    </Button>
  {/if}
  {#if unavailable}
    <!-- Held, not removed: it keeps its place and its focus, and says why it is off. -->
    <Tooltip text={copy.unavailable.newChatReason(pluginTitle)}>
      <Button variant={newChatVariant} size="sm" aria-disabled="true">
        {#snippet leadingIcon()}<Plus aria-hidden="true" size={14} />{/snippet}
        {CHAT_COPY.newChat}
      </Button>
    </Tooltip>
  {:else if disabled}
    <Tooltip text={copy.settings.disable.newChatReason(name ?? id)}>
      <Button variant={newChatVariant} size="sm" aria-disabled="true">
        {#snippet leadingIcon()}<Plus aria-hidden="true" size={14} />{/snippet}
        {CHAT_COPY.newChat}
      </Button>
    </Tooltip>
  {:else if setup !== undefined}
    <Tooltip text={setup.message}>
      <Button variant={newChatVariant} size="sm" aria-disabled="true">
        {#snippet leadingIcon()}<Plus aria-hidden="true" size={14} />{/snippet}
        {CHAT_COPY.newChat}
      </Button>
    </Tooltip>
  {:else if needsProvider}
    <!-- Held as for an unavailable agent (rows 38c and 45a); the line under the status still
         links to the page that connects a provider. -->
    <Tooltip text={AGENTS_COPY.row.connectToChat}>
      <Button variant={newChatVariant} size="sm" aria-disabled="true">
        {#snippet leadingIcon()}<Plus aria-hidden="true" size={14} />{/snippet}
        {CHAT_COPY.newChat}
      </Button>
    </Tooltip>
  {:else}
    <Button href={router.href(newChatPath(id))} variant={newChatVariant} size="sm">
      {#snippet leadingIcon()}<Plus aria-hidden="true" size={14} />{/snippet}
      {CHAT_COPY.newChat}
    </Button>
  {/if}
{/snippet}

<!-- The name and a count, as a tab carries them: "Access 3". -->
{#snippet counted(label: string, count: string | undefined)}
  {label}
  {#if count !== undefined}
    <span class="ib-agent-tabs__count">{count}</span>
  {/if}
{/snippet}

<!-- What an agent waits for, or a document that changed under a save, over every tab. -->
{#snippet setupNotice()}
  <AgentSetupNotice
    {id}
    {setup}
    {documents}
    saved={savedStillWaits}
    saves={activeTab === 'settings' || activeTab === 'access'}
    onSettings={activeTab === 'settings'}
  />
{/snippet}

{#snippet unavailableBanner()}
  {#if unavailable && plugin !== null}
    <AgentUnavailableBanner {id} name={name ?? id} {plugin} {pluginTitle} />
  {/if}
  {@render setupNotice()}
{/snippet}

{#if name !== undefined}
  <StaleRegion stale={staleTabs > 0} reason={staleReason ?? copy.tabState.staleTitle}>
    <article class="ib-agent" data-page="agent-detail">
      <PageHeader
        data-testid="agent-header"
        headingLevel={1}
        title={name}
        {...nameSaysIdentifier(name, id) ? {} : { status: identifier }}
        statusPlacement="inline"
        actions={headerActions}
      />

      {#if duplicateProblem !== null}
        <Alert variant="danger" dismissible onDismiss={() => (duplicateProblem = null)}>
          <p>{duplicateProblem}</p>
        </Alert>
      {/if}

      {#if plugin !== null}
        <AgentDuplicateDialog
          bind:open={confirmOpen}
          {name}
          dropped={droppedItems}
          busy={duplicate.isPending}
          error={confirmError}
          triggerRef={duplicateButton}
          onConfirm={() => duplicate.mutate()}
          onCancel={() => undefined}
        />
      {/if}

      <div class="ib-agent__summary">
        {#if description}
          <p class="ib-agent__description">{description}</p>
        {/if}
        {#if shownStatus !== undefined}
          <p class="ib-agent__status ib-fact-line" data-testid="agent-status">
            {#if shownStatus.tone !== null}
              <span><StatusDot size="sm" status={shownStatus.tone} label={shownStatus.text} /></span
              >
            {:else if shownStatus.text !== undefined}
              <span>{shownStatus.text}</span>
            {/if}
            {#if shownStatus.chats !== undefined}
              <!-- A button so it takes focus and a tap: what it counts is in its tooltip. -->
              <span
                ><Tooltip text={copy.header.chatsStartedNote} closeOnPress={false}
                  ><Button
                    variant="link"
                    class="ib-agent__chat-count"
                    label={AGENTS_COPY.chatCount(shownStatus.chats)}
                  /></Tooltip
                ></span
              >
            {/if}
          </p>
        {/if}
        {#if copiedFrom !== undefined}
          <!-- Where a copy came from, once the source has changed: one plain line on every tab,
               not a banner, because it asks for nothing. -->
          <p class="ib-agent__reason" data-testid="agent-copied-from">
            {copy.header.copiedFrom.lead}
            <a href={router.href(agentPath(copiedFrom.agent))}>{copiedFrom.name}</a
            >{copiedFrom.versions === null
              ? copy.header.copiedFrom.changed
              : copy.header.copiedFrom.changedFrom(
                  copiedFrom.versions.copied,
                  copiedFrom.versions.now,
                )}
          </p>
        {/if}
        <!-- On every tab, Settings too: the tabs share one header (row 38a), so they never move. -->
        {#if needsProvider}
          <p class="ib-agent__reason" data-testid="agent-provider-reason">
            {copy.header.needsProvider}
            <a href={router.href(connectPath)}>{copy.header.connectProvider}</a>
          </p>
        {/if}
      </div>

      <Tabs bind:value={activeTab} onValueChangeRequest={requestTab} activateOnFocus={false}>
        <Tabs.List label={copy.tabsLabel}>
          <Tabs.Trigger value="chats" label={copy.tabs.chats}
            >{@render counted(copy.tabs.chats, counts.chats)}</Tabs.Trigger
          >
          <Tabs.Trigger value="instructions" label={copy.tabs.instructions}
            >{copy.tabs.instructions}</Tabs.Trigger
          >
          <Tabs.Trigger value="access" label={copy.tabs.access}
            >{@render counted(copy.tabs.access, counts.access)}</Tabs.Trigger
          >
          <Tabs.Trigger value="hooks" label={copy.tabs.hooks}
            >{@render counted(copy.tabs.hooks, counts.hooks)}</Tabs.Trigger
          >
          <Tabs.Trigger value="memory" label={copy.tabs.memory}
            >{@render counted(copy.tabs.memory, counts.memory)}</Tabs.Trigger
          >
          <Tabs.Trigger value="settings" label={copy.tabs.settings}
            >{copy.tabs.settings}</Tabs.Trigger
          >
        </Tabs.List>
        <!-- Each tab's body has its own fault boundary: one that fails to render says so in its
             panel, and the header and the tabs stay, so the person can choose another. -->
        <Tabs.Panel lazy value="chats">
          <FaultBoundary>
            {@render unavailableBanner()}
            <AgentChats
              {id}
              name={name ?? id}
              counts={chatCounts}
              bind:empty={chatsEmpty}
              needsProvider={needsProvider || setup !== undefined}
              {unavailable}
              {pluginTitle}
            />
          </FaultBoundary>
        </Tabs.Panel>
        <Tabs.Panel lazy value="instructions">
          <FaultBoundary>
            {@render unavailableBanner()}
            <AgentTabState
              tab={copy.tabs.instructions}
              shape="form"
              pending={definition.isPending}
              error={definition.error}
              updatedAt={definition.dataUpdatedAt}
              onRetry={() => void definition.refetch()}
            >
              <AgentInstructions
                {id}
                {editPath}
                {plugin}
                detail={definition.data}
                {pluginTitle}
                {unavailable}
                {overridable}
              />
            </AgentTabState>
          </FaultBoundary>
        </Tabs.Panel>
        <Tabs.Panel lazy value="access">
          <FaultBoundary>
            {@render unavailableBanner()}
            <AgentTabState
              tab={copy.tabs.access}
              shape="rows"
              pending={editPending}
              error={editError}
              updatedAt={editUpdatedAt}
              onRetry={retryEdit}
            >
              <AgentAccess
                {id}
                detail={tabDetail}
                {pluginTitle}
                {unavailable}
                overrides={accessOverrides}
                {documents}
                onSaved={tabSaved}
              />
            </AgentTabState>
          </FaultBoundary>
        </Tabs.Panel>
        <Tabs.Panel lazy value="hooks">
          <FaultBoundary>
            {@render unavailableBanner()}
            <AgentHooks {id} name={name ?? id} />
          </FaultBoundary>
        </Tabs.Panel>
        <Tabs.Panel lazy value="memory">
          <FaultBoundary>
            {#if unavailable && plugin !== null}
              <!-- The same amber notice, with its Enable and restart, as every other tab, saying what
                   Memory keeps readable and what waits. -->
              <AgentUnavailableBanner
                {id}
                name={name ?? id}
                {plugin}
                {pluginTitle}
                title={MEMORY_COPY.unavailable.title(name ?? id)}
                description={MEMORY_COPY.unavailable.description(pluginTitle)}
                reasonId="agent-memory-unavailable-reason"
                testId="agent-memory-unavailable"
              />
            {/if}
            {@render setupNotice()}
            <AgentMemory
              {...unavailable ? { agentName: name } : {}}
              readOnly={unavailable}
              hidden={forgottenMemories}
            />
          </FaultBoundary>
        </Tabs.Panel>
        <Tabs.Panel lazy value="settings">
          <FaultBoundary>
            {@render unavailableBanner()}
            <AgentTabState
              tab={copy.tabs.settings}
              shape="form"
              pending={editPending}
              error={editError}
              updatedAt={editUpdatedAt}
              onRetry={retryEdit}
            >
              <AgentSettings
                {id}
                detail={tabDetail}
                name={name ?? id}
                chats={chatCounts?.all}
                {pluginTitle}
                {unavailable}
                overrides={settingsOverrides}
                {documents}
                onSaved={tabSaved}
              />
            </AgentTabState>
          </FaultBoundary>
        </Tabs.Panel>
      </Tabs>
    </article>
  </StaleRegion>
{/if}
