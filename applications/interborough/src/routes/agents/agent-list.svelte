<script lang="ts">
  /**
   * `/agents`: every agent the Bureau tells the caller of (board PageAgents, "Agents, /agents"),
   * in two bordered cards. "Available" holds the agents that can run, most recently used first,
   * each a status-first two-line row (`agent-list-row.svelte`). "Unavailable" holds the agents a
   * disabled plugin holds back, read from `bureau.agents.definitions.list`, with one "Enable and
   * restart" in the card's header that opens the question Settings › Plugins asks
   * (`agent-list-enable.svelte`). The segments (All, Available) and a search narrow both cards.
   *
   * An agent file the Bureau cannot use is not an agent that can run, so `bureau.agents.list`
   * leaves it out. The definitions list also shows each invalid file by its name and what to do about it,
   * and a link to its editor, so a broken file is never silently missing.
   *
   * The page keeps its header in every state, so it draws its own (`ownsStatesOnPatterns` in
   * `application/views.ts`): a read in progress shows placeholders after 300 ms and, once it is slow, a
   * Cancel that stops it and shows the failed state; nothing at all is the first-use state; only
   * held-back agents is a state whose first action is Enable and restart; a search or segment that
   * matches nothing is a Clear filters state. A server that does not answer is the shell's banner,
   * with the list still on screen.
   *
   * The chat count and last-chat time are the Bureau's own sessions grouped by agent
   * (`bureau.contexts.list`, every page of it). They are read again each time the page opens, so a
   * chat had since shows.
   */
  import {
    Badge,
    Button,
    Card,
    DataList,
    EdgeToEdgeList,
    EmptyState,
    ErrorState,
    FilterBar,
    PageHeader,
    RelativeTime,
    StackedListItem,
    StaleRegion,
    type FilterSegment,
  } from '@lostgradient/cinder';
  import { Bot, Plug, Plus } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import type { Snippet } from 'svelte';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import FileLocationDetail from '~/src/application/file-location-detail.svelte';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import {
    AGENT_EDITOR_COPY,
    AGENT_SETUP_COPY,
    AGENTS_COPY,
  } from '~/src/application/copy/agents.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { CONNECTION_COPY, RETRY_LABEL, STALE_DATA_LABEL } from '~/src/application/copy/views.ts';
  import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import {
    agentSetupNeeded,
    listAgentDefinitions,
    unavailableHere,
    type AgentListing,
  } from '~/src/lib/agent-definitions.ts';
  import { agentEditPath, agentPath, pluginOfAgent } from '~/src/lib/agent-paths.ts';
  import { agentsListQuery } from '~/src/lib/agent-queries.ts';
  import { listAllContexts } from '~/src/lib/bureau-client.ts';
  import { getHostPaths } from '~/src/lib/host-paths.ts';
  import { getPlugins } from '~/src/lib/host-plugins.ts';
  import { keyedByOccurrence } from '~/src/lib/list-keys.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { useHostProviders } from '~/src/routes/home/home-queries.svelte.ts';
  import AgentListEnable from './agent-list-enable.svelte';
  import AgentListLoading from './agent-list-loading.svelte';
  import {
    activityText,
    availableRow,
    disabledRow,
    holdingPlugins,
    rowMatches,
    sortByActivity,
    unavailableRow,
    type AgentRow,
  } from './agent-list-model.ts';
  import AgentListRow from './agent-list-row.svelte';
  import { chatUsageByAgent } from './agent-presentation.ts';

  const PLUGINS_PATH = '/settings/plugins';
  const queryClient = useQueryClient();
  const phone = $derived(phoneViewport.current);

  const agents = createQuery(agentsListQuery);

  const chats = createQuery(
    () => ({
      queryKey: queryKeys.contexts.usage(),
      queryFn: ({ signal }) => listAllContexts({ signal, origin: 'chat' }),
      retry: false,
    }),
    undefined,
  );
  const usage = $derived(chatUsageByAgent(chats.data ?? []));

  const definitions = createQuery(
    () => ({
      queryKey: queryKeys.agents.definitions(),
      queryFn: ({ signal }) => listAgentDefinitions({ signal }),
    }),
    undefined,
  );
  const unusable = $derived((definitions.data ?? []).filter((entry) => entry.state === 'invalid'));
  // An agent this kind of host never runs (COR-3660) has nothing wrong with its file, so it is
  // listed apart from the ones that do, with the host's reason.
  const refused = $derived(
    unusable.filter((entry) => unavailableHere(entry.problem) !== undefined),
  );
  // The reason is the host's, not the agent's, so the group says it once and a row only its remedy.
  const refusedReason = $derived(
    [...new Set(refused.map((entry) => unavailableHere(entry.problem)?.reason))].join(' '),
  );
  // Nor is anything wrong with the file of an agent that waits to be set up, whether Codex isn't using
  // its payer (COR-3265) or its Worker can't run it now (COR-3670).
  const needingSetup = $derived(unusable.filter((entry) => agentSetupNeeded(entry) !== undefined));
  const invalid = $derived(
    unusable.filter(
      (entry) =>
        unavailableHere(entry.problem) === undefined && agentSetupNeeded(entry) === undefined,
    ),
  );

  // A model agent cannot answer while no provider is connected, so its New chat says so.
  const providers = useHostProviders();
  const noProvider = $derived(
    providers.data !== undefined &&
      !providers.data.providers.some((provider) => provider.connected),
  );

  // The clock the times are counted from, read again whenever the lists are.
  const now = $derived.by(() => {
    void agents.dataUpdatedAt;
    void chats.dataUpdatedAt;
    return Date.now();
  });

  // The agents that can run, most recently used first; an unavailable agent is one the Bureau does
  // not list as able to run, so an agent in both lists is available.
  // An agent a person disabled (COR-2429) stays among them, marked Disabled, so it can be enabled again.
  const availableRows = $derived.by(() => {
    const codexAgents = new Set(
      (definitions.data ?? [])
        .filter((entry) => entry.runtime === 'codex')
        .map((entry) => entry.id),
    );
    const running = (agents.data ?? []).map((agent) => ({
      ...availableRow(agent, usage.get(agent.name)),
      codex: codexAgents.has(agent.name),
    }));
    const listed = new Set(running.map((row) => row.id));
    const disabledRows = (definitions.data ?? [])
      .filter((entry) => entry.state === 'disabled' && !listed.has(entry.id))
      .map((entry) => disabledRow(entry, usage.get(entry.id)));
    return sortByActivity([...running, ...disabledRows]);
  });
  const heldRows = $derived.by(() => {
    const running = new Set(availableRows.map((row) => row.id));
    return (definitions.data ?? [])
      .filter((entry) => entry.state === 'unavailable' && !running.has(entry.id))
      .map((entry) => unavailableRow(entry, usage.get(entry.id)));
  });

  // The plugins that hold agents back, as a person reads them: the host's title for each, or its
  // name in words while the plugins are not read.
  const plugins = createQuery(
    () => ({
      queryKey: queryKeys.hostPlugins(),
      queryFn: ({ signal }) => getPlugins({ signal }),
      enabled: heldRows.length > 0,
      retry: false,
    }),
    undefined,
  );
  const heldPlugins = $derived(
    holdingPlugins(heldRows).map((name) => ({
      name,
      title:
        plugins.data?.plugins.find((plugin) => plugin.descriptor.name === name)?.descriptor.title ??
        agentLabel(name, undefined),
    })),
  );

  type Segment = 'all' | 'available';
  let segment = $state<Segment>('all');
  let search = $state('');
  const needle = $derived(search.trim().toLowerCase());
  const filtered = $derived(segment !== 'all' || needle !== '');

  const matchedAvailable = $derived(availableRows.filter((row) => rowMatches(row, needle)));
  const matchedHeld = $derived(heldRows.filter((row) => rowMatches(row, needle)));
  const matchedInvalid = $derived(
    needle === '' ? invalid : invalid.filter((entry) => entry.id.toLowerCase().includes(needle)),
  );
  function listingMatches(entry: AgentListing): boolean {
    return `${entry.name}\n${entry.id}\n${entry.description ?? ''}`.toLowerCase().includes(needle);
  }
  const matchedRefused = $derived(refused.filter(listingMatches));
  const matchedNeedingSetup = $derived(needingSetup.filter(listingMatches));
  const shownHeld = $derived(segment === 'all' ? matchedHeld : []);
  const shownInvalid = $derived(segment === 'all' ? matchedInvalid : []);
  const shownRefused = $derived(segment === 'all' ? matchedRefused : []);
  const shownNeedingSetup = $derived(segment === 'all' ? matchedNeedingSetup : []);
  const segments = $derived<FilterSegment[]>([
    {
      value: 'all',
      label: AGENTS_COPY.segments.all,
      count:
        matchedAvailable.length +
        matchedHeld.length +
        matchedInvalid.length +
        matchedRefused.length +
        matchedNeedingSetup.length,
    },
    {
      value: 'available',
      label: AGENTS_COPY.segments.available,
      count: matchedAvailable.length,
    },
  ]);

  // What the page is: placeholders, the failed state (also after Cancel), the first-use state, the
  // state where only held-back agents exist, or the cards under the segments.
  let canceled = $state(false);
  const connection = getConnection();
  const failed = $derived((agents.isError && agents.data === undefined) || canceled);
  // A refresh that failed over a list already read leaves the list in place under the failure and
  // the age of what is shown. A server that does not answer is the shell's banner instead.
  const refreshFailed = $derived(
    agents.isRefetchError && agents.data !== undefined && !connection.unreachable,
  );
  const loading = $derived(!failed && agents.data === undefined);
  const nothing = $derived(
    agents.isSuccess &&
      availableRows.length === 0 &&
      heldRows.length === 0 &&
      unusable.length === 0,
  );
  const hostPaths = createQuery(() => ({
    queryKey: queryKeys.hostPaths(),
    queryFn: ({ signal }) => getHostPaths({ signal }),
    enabled: nothing,
  }));
  const directory = $derived(hostPaths.data?.agentDirectory ?? AGENT_EDITOR_COPY.fallbackDirectory);
  const onlyHeld = $derived(
    agents.isSuccess &&
      availableRows.length === 0 &&
      heldRows.length > 0 &&
      refused.length === 0 &&
      needingSetup.length === 0,
  );
  const nothingShown = $derived(
    matchedAvailable.length === 0 &&
      shownHeld.length === 0 &&
      shownInvalid.length === 0 &&
      shownRefused.length === 0 &&
      shownNeedingSetup.length === 0,
  );
  // Only the host's own agents exist, so a compact line offers to make the first of the owner's.
  const noneOfYours = $derived(
    !filtered &&
      availableRows.length > 0 &&
      availableRows.every((row) => row.builtIn) &&
      heldRows.length === 0 &&
      unusable.length === 0,
  );

  const enableLabel = AGENTS_COPY.enable.action;
  let enabling = $state(false);

  function clearFilters(): void {
    search = '';
    segment = 'all';
  }

  function cancelLoading(): void {
    canceled = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.agents.list() });
  }

  function tryAgain(): void {
    canceled = false;
    void agents.refetch();
    void queryClient.refetchQueries({ queryKey: queryKeys.view('agents', null) });
  }

  const activityOf = (row: AgentRow): string | undefined =>
    !chats.isSuccess || (row.state === 'unavailable' && row.usage === undefined)
      ? undefined
      : activityText(row.usage?.lastChatAt ?? null, now);
</script>

{#snippet enableButton()}
  <Button
    variant="secondary"
    size="sm"
    onclick={() => (enabling = true)}
    mutating
    data-changes
    data-testid="agents-enable"
  >
    {enableLabel}
  </Button>
{/snippet}

{#snippet agentRow(row: AgentRow)}
  <AgentListRow
    {row}
    {phone}
    activity={activityOf(row)}
    countsKnown={chats.isSuccess}
    editSlot={matchedAvailable.some((agent) => agent.editable)}
    chatBlocked={noProvider && row.needsProvider}
  />
{/snippet}

{#snippet newAgentAction(variant: 'primary' | 'secondary')}
  <Button href={router.href('/agents/new')} {variant} mutating>
    {#snippet leadingIcon()}<Plus size={14} aria-hidden="true" />{/snippet}
    {AGENT_EDITOR_COPY.newAction}
  </Button>
{/snippet}

{#snippet enableAction(variant: 'primary' | 'secondary')}
  <Button
    {variant}
    onclick={() => (enabling = true)}
    mutating
    data-changes
    data-testid="agents-enable"
  >
    {#snippet leadingIcon()}<Plug size={14} aria-hidden="true" />{/snippet}
    {enableLabel}
  </Button>
{/snippet}

<section class="ib-agents ib-records" aria-label={CHAT_COPY.agentsTitle} data-page="agents">
  <!-- The list remains readable while offline; only its operations join the shell's change hold. -->
  <StaleRegion stale={connection.unreachable} reason={CONNECTION_COPY.changesOff}>
    <PageHeader
      title={CHAT_COPY.agentsTitle}
      description={AGENTS_COPY.subtitle}
      headingLevel={1}
      createAction={{
        label: AGENT_EDITOR_COPY.newAction,
        href: router.href('/agents/new'),
      }}
    />

    <div class="ib-agents__body">
      <!-- Always mounted: the banners that follow a restart outlive the held-back agents they were for. -->
      <AgentListEnable
        bind:open={enabling}
        plugins={heldPlugins}
        agents={heldRows.map((row) => row.title)}
      />

      {#if refreshFailed}
        <div data-testid="agents-refresh-failed">
          <ErrorState
            variant="flat"
            title={VIEW_COPY.agents.error.title}
            description={VIEW_COPY.agents.error.description}
            headingLevel={2}
            retryLabel={RETRY_LABEL}
            {...faultErrorStateAdvice(agents.error, tryAgain)}
          />
          <p>{STALE_DATA_LABEL} <RelativeTime date={agents.dataUpdatedAt} /></p>
        </div>
      {/if}

      {#if failed}
        <div role="alert">
          <EmptyState
            kind="blocked"
            title={VIEW_COPY.agents.error.title}
            description={VIEW_COPY.agents.error.description}
            headingLevel={2}
            actions={[{ label: RETRY_LABEL, variant: 'primary', onclick: tryAgain }]}
          />
        </div>
      {:else if loading}
        <AgentListLoading
          {segments}
          segmentValue={segment}
          onSegmentChange={(value) => (segment = value === 'available' ? 'available' : 'all')}
          onCancel={cancelLoading}
        />
      {:else if nothing}
        <!-- The one list-page first use (owner report, 2026-11-19): the Agents icon, New agent and Add
           a plugin as buttons, and the folder behind a closed row, never in the sentence. -->
        <!-- The header's "+" is the page's one way to make the first item, so the state has no button of its own (owner, 2026-12-15). -->
        <ListPageEmpty
          view="agents"
          title={AGENTS_COPY.empty.title}
          description={AGENTS_COPY.empty.description}
          secondary={[
            {
              label: AGENTS_COPY.empty.addPlugin,
              href: router.href(PLUGINS_PATH),
            },
          ]}
        >
          <FileLocationDetail
            label={AGENTS_COPY.empty.files.label}
            lead={AGENTS_COPY.empty.files.lead}
            {directory}
            copyLabel={AGENTS_COPY.empty.files.copyLabel}
            copiedLabel={AGENTS_COPY.empty.files.copiedLabel}
            data-testid="agents-file-location"
          />
        </ListPageEmpty>
      {:else if onlyHeld}
        <!-- Nothing can run: the list page's empty state too, in its one layout with the Agents icon.
             Enable and restart is its one action: the header's New agent is the one create, so the
             state repeats no create (owner, 2026-12-15). -->
        <EmptyState
          kind="disabled"
          title={AGENTS_COPY.onlyUnavailable.title}
          description={AGENTS_COPY.onlyUnavailable.description(
            heldRows.map((row) => row.title),
            heldPlugins.map((plugin) => plugin.title),
          )}
          headingLevel={2}
          data-list-empty="agents"
        >
          {#snippet icon()}<Bot aria-hidden="true" />{/snippet}
          {#snippet action()}
            {@render enableAction('primary')}
          {/snippet}
        </EmptyState>
      {:else}
        <FilterBar
          aria-label={AGENTS_COPY.filtersLabel}
          {segments}
          segmentsLabel={AGENTS_COPY.statusLabel}
          segmentValue={segment}
          onSegmentChange={(value) => (segment = value === 'available' ? 'available' : 'all')}
          searchQuery={search}
          searchPlaceholder={AGENTS_COPY.searchPlaceholder}
          searchAriaLabel={AGENTS_COPY.searchLabel}
          onSearchChange={(query) => (search = query)}
        />

        {#if nothingShown}
          <EmptyState
            kind="filtered"
            title={AGENTS_COPY.noMatch.title}
            description={AGENTS_COPY.noMatch.description}
            headingLevel={2}
            clearFiltersLabel={AGENTS_COPY.clearAction}
            onClearFilters={clearFilters}
          />
        {/if}

        {#if matchedAvailable.length > 0 && phone}
          <!-- A phone draws no card: the list runs edge to edge under a caption on the page's edge. -->
          <section class="ib-agents__flat" data-testid="agents-available">
            <div class="ib-agents__caption">
              <h2 class="ib-agents__caption-title">
                {AGENTS_COPY.groups.availableCount(matchedAvailable.length)}
              </h2>
              <span class="ib-agents__sorted">{AGENTS_COPY.groups.sortedBy}</span>
            </div>
            <EdgeToEdgeList gutter="var(--weft-outlet-gutter)">
              <DataList
                items={matchedAvailable}
                key={(row) => row.id}
                aria-label={AGENTS_COPY.groups.availableLabel}
              >
                {#snippet children(row)}
                  {@render agentRow(row)}
                {/snippet}
              </DataList>
            </EdgeToEdgeList>
          </section>
        {:else if matchedAvailable.length > 0}
          <Card
            class="ib-agents__group"
            title={AGENTS_COPY.groups.availableCount(matchedAvailable.length)}
            headingLevel={2}
            variant="card"
            edge="border"
            padding="none"
            data-testid="agents-available"
          >
            {#snippet actions()}
              <span class="ib-agents__sorted">{AGENTS_COPY.groups.sortedBy}</span>
            {/snippet}
            <DataList
              items={matchedAvailable}
              key={(row) => row.id}
              aria-label={AGENTS_COPY.groups.availableLabel}
            >
              {#snippet children(row)}
                {@render agentRow(row)}
              {/snippet}
            </DataList>
          </Card>
        {/if}

        {#if noneOfYours}
          <EmptyState
            kind="first-use"
            title={AGENTS_COPY.noneOfYours.title}
            description={AGENTS_COPY.noneOfYours.description}
            headingLevel={2}
            data-testid="agents-none-of-yours"
          >
            {#snippet icon()}<Plus aria-hidden="true" />{/snippet}
            {#snippet action()}
              {@render newAgentAction('primary')}
            {/snippet}
          </EmptyState>
        {/if}

        {#if shownHeld.length > 0}
          <!-- A phone's group is flat, as the Available one is: a caption that says why, with the one
               Enable and restart, over rows that run edge to edge. -->
          {#if phone}
            <section class="ib-agents__flat ib-agents__held" data-testid="agents-unavailable">
              <div class="ib-agents__caption">
                <h2 class="ib-agents__caption-title">
                  {AGENTS_COPY.groups.unavailableCount(shownHeld.length)}
                </h2>
                {@render enableButton()}
                <p class="ib-agents__caption-note">
                  {AGENTS_COPY.groups.held(
                    heldPlugins.map((plugin) => plugin.title),
                    heldRows.length,
                  )}
                </p>
              </div>
              <EdgeToEdgeList gutter="var(--weft-outlet-gutter)">
                <DataList
                  items={shownHeld}
                  key={(row) => row.id}
                  aria-label={AGENTS_COPY.groups.unavailableLabel}
                >
                  {#snippet children(row)}
                    {@render agentRow(row)}
                  {/snippet}
                </DataList>
              </EdgeToEdgeList>
            </section>
          {:else}
            <Card
              class="ib-agents__group"
              title={AGENTS_COPY.groups.unavailableCount(shownHeld.length)}
              headingLevel={2}
              description={AGENTS_COPY.groups.held(
                heldPlugins.map((plugin) => plugin.title),
                heldRows.length,
              )}
              variant="card"
              edge="border"
              padding="none"
              data-testid="agents-unavailable"
            >
              {#snippet actions()}
                {@render enableButton()}
              {/snippet}
              <DataList
                items={shownHeld}
                key={(row) => row.id}
                aria-label={AGENTS_COPY.groups.unavailableLabel}
              >
                {#snippet children(row)}
                  {@render agentRow(row)}
                {/snippet}
              </DataList>
            </Card>
          {/if}
        {/if}

        {#snippet invalidRows()}
          <DataList
            items={[...keyedByOccurrence(shownInvalid, (entry) => entry.id)]}
            key={(entry) => entry.key}
            aria-label={AGENTS_COPY.invalidListLabel}
          >
            {#snippet children({ item: entry })}
              <StackedListItem
                href={router.href(agentEditPath(entry.id))}
                data-agent={entry.id}
                data-state="invalid"
              >
                {#snippet title()}
                  <span class="ib-agent-name" data-identifier>{entry.id}</span>
                {/snippet}
                {#snippet badge()}<Badge variant="danger" size="sm"
                    >{AGENT_EDITOR_COPY.invalidBadge}</Badge
                  >{/snippet}
                {#snippet description()}
                  {#if entry.problem}
                    <span class="ib-agent-row__description" data-testid="agent-problem">
                      <code>{entry.problem.code}</code>: {AGENT_EDITOR_COPY.invalid.description}
                    </span>
                  {/if}
                {/snippet}
              </StackedListItem>
            {/snippet}
          </DataList>
        {/snippet}

        {#snippet refusedRows()}
          <DataList
            items={shownRefused}
            key={(entry) => entry.id}
            aria-label={AGENTS_COPY.unavailableHereLabel}
          >
            {#snippet children(entry: AgentListing)}
              {@const remedy = unavailableHere(entry.problem)?.remedy}
              {#snippet description()}{entry.description}{/snippet}
              {#snippet detail()}{remedy}{/snippet}
              <!-- Two lines, as the rows of the other groups, and below them what makes it work again. -->
              <StackedListItem
                lines
                href={router.href(agentEditPath(entry.id))}
                data-agent={entry.id}
                data-state="refused"
                {...entry.description === null ? {} : { description }}
                {...remedy === undefined ? {} : { detail }}
              >
                {#snippet title()}
                  <span class="ib-agent-name">{entry.name}</span>
                {/snippet}
              </StackedListItem>
            {/snippet}
          </DataList>
        {/snippet}

        {#snippet setupRows()}
          <DataList
            items={shownNeedingSetup}
            key={(entry) => entry.id}
            aria-label={AGENTS_COPY.needSetupLabel}
          >
            {#snippet children(entry: AgentListing)}
              {@const setup = agentSetupNeeded(entry)}
              <!-- The same lines as the rows of the agents this host never runs, with what is missing. -->
              <StackedListItem
                lines
                href={router.href(agentPath(entry.id))}
                data-agent={entry.id}
                data-state="needs-setup"
              >
                {#snippet title()}
                  <span class="ib-agent-name">{entry.name}</span>
                {/snippet}
                {#snippet badge()}<Badge variant="warning" size="sm"
                    >{setup?.kind === 'codex'
                      ? AGENT_EDITOR_COPY.codexSetup.title
                      : AGENTS_COPY.needsSetupBadge}</Badge
                  >{/snippet}
                {#snippet detail()}{setup?.kind === 'save' && pluginOfAgent(entry.id) === null
                    ? AGENT_SETUP_COPY.save
                    : setup?.message}{/snippet}
              </StackedListItem>
            {/snippet}
          </DataList>
        {/snippet}

        {#snippet fileGroup(label: string, rows: Snippet, note?: string)}
          {#if phone}
            <!-- As the Available list is on a phone: a caption on the page's edge over rows that
                 run edge to edge, so no card title sits a border and padding in from the rows. -->
            <section class="ib-agents__flat">
              <div class="ib-agents__caption">
                <h2 class="ib-agents__caption-title">{label}</h2>
                {#if note !== undefined}<p class="ib-agents__caption-note">{note}</p>{/if}
              </div>
              <EdgeToEdgeList gutter="var(--weft-outlet-gutter)">
                {@render rows()}
              </EdgeToEdgeList>
            </section>
          {:else}
            <Card
              class="ib-agents__group"
              title={label}
              headingLevel={2}
              {...note === undefined ? {} : { description: note }}
              variant="card"
              edge="border"
              padding="none"
            >
              {@render rows()}
            </Card>
          {/if}
        {/snippet}

        {#if shownNeedingSetup.length > 0}
          {@render fileGroup(AGENTS_COPY.needSetupLabel, setupRows)}
        {/if}
        {#if shownRefused.length > 0}
          {@render fileGroup(AGENTS_COPY.unavailableHereLabel, refusedRows, refusedReason)}
        {/if}
        {#if shownInvalid.length > 0}
          {@render fileGroup(AGENTS_COPY.invalidListLabel, invalidRows)}
        {/if}
      {/if}
    </div>
  </StaleRegion>
</section>
