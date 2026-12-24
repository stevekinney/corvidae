<script lang="ts">
  /**
   * `/chats`, `/chats/:chat` and `/chats/new`: the chats the caller started as a list with the open
   * chat beside it (ListDetail). The list is the pane's own, header and all: "Chats" with a
   * secondary "+" icon button that starts a chat, a "Search chats" field and the status segments
   * (All, Waiting on you, Done, each with its count) under it, then the chats newest first under
   * their days, each day band naming the zone its times are in. A row is the chat's title and the
   * time it last changed on line one, and on line two its status (the one fixed column, so the
   * latest messages line up) and its latest message, or the question it asks while it waits on the
   * person. A pane dragged wide also names the agent before the message, as the list pattern does.
   *
   * The list owns its states, and the rest of the page stays live in each of them: first use is a
   * compact empty state with the one primary New chat, a search that matches nothing says what was
   * searched and offers Clear search, loading is skeleton rows in the rows' own shape (after 300
   * milliseconds, so a fast read never flickers), and a read that fails is an error inside the
   * list with its own Try again.
   *
   * The open chat is the address (`/chats/:chat`), not a query parameter, so a chat is a link that
   * can be shared and reloaded, and choosing a row navigates there. A chat the loaded pages lack is
   * read on its own and listed with the rest, and the open chat stays open when a search or a
   * segment leaves it out of the list. Pages load as the end of the list comes into view, or with
   * Load more; the search and the segments narrow the pages loaded. A chat the pending reviews name
   * is read on its own when its page is not loaded, so Waiting on you holds every waiting chat, and
   * a chat whose latest run failed says Failed (`recent-tasks.ts`, the same reading the
   * notification bell uses).
   *
   * An archived chat (COR-2285 V5) is in none of the status segments: the list leaves archived
   * chats out, and while any is archived one Archived chats row at the end of the list opens them
   * as a view of the same pane (`?view=archived`), with Chats above its title as the way back. An
   * archived chat opened by its address keeps its pane without a row in All.
   */
  import { tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import {
    ChatConversationList,
    ChatConversationListHeader,
    type ConversationSummary,
  } from '@lostgradient/chat';
  import {
    Button,
    EmptyState,
    ListDetail,
    PageHeader,
    Skeleton,
    type DataListGroup,
    type ListDetailSelectionChange,
  } from '@lostgradient/cinder';
  import { Archive, ChevronLeft, MessageSquare, Plus } from '@lucide/svelte';
  import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';

  import { useChatReadiness } from '~/src/application/chat-readiness.svelte.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { CHAT_READINESS_PATHS } from '~/src/application/first-run.ts';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import { listAgentDefinitions } from '~/src/lib/agent-definitions.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import {
    getContext,
    listAgents,
    listContexts,
    type ChatContext,
  } from '~/src/lib/bureau-client.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { listBureauReviews } from '~/src/lib/bureau-reviews.ts';
  import { combinePages } from '~/src/lib/combine-pages.ts';
  import { clockTime, viewerTimeZone } from '~/src/lib/format/clock.ts';
  import { chatSessionPath } from '~/src/lib/identifier-paths.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { chatsWithFailedRun, recentTasksQuery } from '~/src/lib/recent-tasks.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { useMinuteClock } from '~/src/routes/home/home-clock.svelte.ts';
  import ChatPane from './index.svelte';
  import {
    CHAT_SEGMENTS,
    chatDayGroup,
    chatListRows,
    inSegment,
    matchingRows,
    pendingQuestions,
    segmentCounts,
    isArchivedChat,
    sessionRow,
    chatsWithStoppedRun,
    waitingChatIds,
    type ChatSegment,
    type SessionRow,
  } from './session-groups.ts';

  const PAGE_SIZE = 20;
  /** The width of the list pane, in pixels, from which it names the agent and today's date too. */
  const WIDE_PANE_WIDTH = 480;
  /** The header's width under which the status segments no longer fit on one line. */
  const SEGMENTS_MINIMUM_WIDTH = 236;
  /** The query parameter that names the list's view, and its value for the archived chats. */
  const VIEW_PARAMETER = 'view';
  const ARCHIVED_VIEW = 'archived';

  // The outlet mounts a new route for each page, so the draft is named once. A new chat has no
  // session until its first run: the client names the thread now, and its row stands for it until
  // the Bureau lists it. Whether the address is the new chat's is read live: once the run has
  // started it is the chat's own, so a pane mounted from then on (the list narrowing to the pane
  // alone) reads the session instead of starting over.
  const draftId = untrack(() =>
    router.current.route?.pattern === '/chats/new' ? crypto.randomUUID() : null,
  );
  const isNew = $derived(router.current.route?.pattern === '/chats/new');
  // The outlet can still hold Chat for a tick after navigation leaves it.
  const onChats = $derived(router.current.route?.pattern.startsWith('/chats') === true);
  /** The chat that is open: the address's, or the new chat's, which keeps its name once it starts. */
  const openId = $derived(router.current.params['chat'] ?? draftId);
  let automaticallyOpened = $state<string | null>(null);
  // The chats that are not archived. The archived ones are their own list, read only while their
  // view is shown, so a chat put away leaves All, Waiting on you and Done.
  const sessions = createInfiniteQuery(
    () => ({
      queryKey: queryKeys.contexts.list(null),
      queryFn: ({ pageParam, signal }) =>
        listContexts(
          { origin: 'chat', archived: 'exclude', limit: PAGE_SIZE, offset: pageParam },
          { signal },
        ),
      initialPageParam: 0,
      getNextPageParam: (last) => last.nextOffset ?? undefined,
      retry: false,
    }),
    undefined,
  );
  // What each waiting chat asks. The row falls back to the chat's last message while this loads or
  // when the Bureau cannot say, so a failed read never hides a chat.
  const reviews = createQuery(
    () => ({
      queryKey: queryKeys.bureauReviews.list(),
      queryFn: ({ signal }) => listBureauReviews({ signal }),
      retry: false,
    }),
    undefined,
  );

  // The latest run of each chat, for the Failed chip. A Bureau that cannot say shows no chip.
  const tasks = createQuery(() => ({ ...recentTasksQuery(), retry: false }), undefined);

  const loaded = $derived(
    combinePages(
      sessions.data?.pages,
      (page) => page.contexts,
      (context) => context.id,
    ),
  );
  // The list is newest first and a page holds twenty, so a chat that waits on the person can be
  // on a page that is not loaded. The reviews name it, and it is read on its own.
  const missingWaiting = $derived.by(() => {
    if (sessions.data === undefined) return [];
    const have = new Set(loaded.map((context) => context.id));
    return waitingChatIds(reviews.data ?? []).filter((id) => !have.has(id));
  });
  const waiting = createQuery(
    () => ({
      queryKey: queryKeys.contexts.waiting(missingWaiting),
      queryFn: async ({ signal }) => {
        const answers = await Promise.allSettled(
          missingWaiting.map((id) => getContext(id, { signal })),
        );
        // A review's chat may be a goal's or a schedule's session, which Chat does not list; one the
        // Bureau cannot read is left out rather than hiding the others.
        return answers.flatMap((answer) =>
          answer.status === 'fulfilled' && answer.value.origin === 'chat' ? [answer.value] : [],
        );
      },
      enabled: missingWaiting.length > 0,
      retry: false,
    }),
    undefined,
  );

  // The open chat, when it is on no loaded page (a link to an old chat), is listed with the rest. It
  // is read under a key of its own, apart from the pane's read of the same session: two readers of
  // one entry that are given different options ask for it over and over. Its options read no other
  // query's result either, so it asks once, whether the chat is on a loaded page or not.
  const openIsListed = $derived(
    openId === null ||
      loaded.some((context) => context.id === openId) ||
      (waiting.data ?? []).some((context) => context.id === openId),
  );
  const open = createQuery(
    () => ({
      queryKey: queryKeys.contexts.row(openId ?? ''),
      queryFn: ({ signal }) => getContext(openId ?? '', { signal }),
      enabled: openId !== null && openId !== draftId,
      retry: false,
    }),
    undefined,
  );

  const catalog = createQuery(
    () => ({
      queryKey: queryKeys.agents.list(),
      queryFn: ({ signal }) => listAgents({ signal }),
      retry: false,
    }),
    undefined,
  );
  const clock = useMinuteClock();
  const zone = viewerTimeZone();
  const phone = new MediaQuery('(max-width: 639.98px)', false);

  const questions = $derived(pendingQuestions(reviews.data ?? []));
  // The chats a pending review waits on: Waiting on you, as the chat's own page says it (COR-2438).
  const waitingChats = $derived(new Set(waitingChatIds(reviews.data ?? [])));
  const failedChats = $derived(chatsWithFailedRun(tasks.data?.tasks ?? []));
  const stoppedChats = $derived(chatsWithStoppedRun(tasks.data?.tasks ?? []));
  function rowFor(context: ChatContext): SessionRow {
    return sessionRow(
      context,
      questions,
      failedChats,
      waitingChats,
      stoppedChats,
      codexAgents.has(context.agentName),
    );
  }
  /** The open chat as a row, when it is on no loaded page: an old chat, or an archived one. */
  const openChatRow = $derived(
    open.data === undefined || openIsListed ? undefined : rowFor(open.data),
  );
  /**
   * Every chat the list holds that is not archived, whatever the search and the segments leave. An
   * open chat that is archived is not listed with them: it keeps its pane, not a row in All.
   */
  const allRows = $derived(
    chatListRows(
      combinePages(
        [
          loaded,
          missingWaiting.length > 0 ? (waiting.data ?? []) : [],
          open.data !== undefined && !openIsListed && !isArchivedChat(open.data) ? [open.data] : [],
        ],
        (contexts) => contexts,
        (context) => context.id,
      ).map(rowFor),
    ),
  );
  const agentName = (row: SessionRow): string => agentLabel(row.agentName, catalog.data);

  // The pane's own width, which decides whether the day bands and line two name more.
  let paneWidth = $state(0);
  const wide = $derived(paneWidth >= WIDE_PANE_WIDTH);
  // The segments need room for their three labels on one line. In a pane dragged narrower than
  // that, as the long turn's frame draws it (row 21p), they give way to the search, and what was
  // chosen narrows nothing. An unmeasured pane shows them.
  const segmentsFit = $derived(paneWidth === 0 || paneWidth >= SEGMENTS_MINIMUM_WIDTH);

  let typed = $state('');
  let chosen = $state<ChatSegment>('all');
  /**
   * The archived chats are a view of the list of their own (COR-2285 V5), named in the address
   * (`?view=archived`), so it can be reloaded, opened in another tab, and kept while one of its chats
   * is opened. The status segments are not drawn there: they count the chats that are not archived.
   * Desktop search narrows the archived chats. On a phone search and status apply to active chats.
   */
  const showingArchived = $derived(router.current.search.get(VIEW_PARAMETER) === ARCHIVED_VIEW);
  const searchAvailable = $derived(!phone.current || !showingArchived);
  const search = $derived(searchAvailable ? typed : '');
  const segment = $derived<ChatSegment>(!segmentsFit || showingArchived ? 'all' : chosen);
  // Whether any chat is archived, for the Archived chats row at the end of the list: one chat is
  // asked for, and the archived list itself is read only when it is shown.
  const anyArchived = createQuery(
    () => ({
      queryKey: queryKeys.contexts.archivedAny(),
      queryFn: ({ signal }) =>
        listContexts({ origin: 'chat', archived: 'only', limit: 1 }, { signal }),
      retry: false,
    }),
    undefined,
  );
  const hasArchived = $derived((anyArchived.data?.contexts.length ?? 0) > 0);
  // The archived chats, newest first, read while their view is shown.
  const archived = createInfiniteQuery(
    () => ({
      queryKey: queryKeys.contexts.archived(),
      queryFn: ({ pageParam, signal }) =>
        listContexts(
          { origin: 'chat', archived: 'only', limit: PAGE_SIZE, offset: pageParam },
          { signal },
        ),
      initialPageParam: 0,
      getNextPageParam: (last) => last.nextOffset ?? undefined,
      enabled: showingArchived,
      retry: false,
    }),
    undefined,
  );
  // Only a host-stopped row needs the runtime to distinguish a resumable Codex chat.
  const definitions = createQuery(
    () => ({
      queryKey: queryKeys.agents.definitions(),
      queryFn: ({ signal }) => listAgentDefinitions({ signal }),
      enabled:
        open.data?.endReason === 'host-stopped' ||
        loaded.some((context) => context.endReason === 'host-stopped') ||
        archived.data?.pages.some((page) =>
          page.contexts.some((context) => context.endReason === 'host-stopped'),
        ) === true,
      retry: false,
    }),
    undefined,
  );
  const codexAgents = $derived(
    new Set(
      (definitions.data ?? [])
        .filter((agent) => agent.runtime === 'codex')
        .map((agent) => agent.id),
    ),
  );
  const archivedRows = $derived(
    chatListRows(
      combinePages(
        archived.data?.pages,
        (page) => page.contexts,
        (context) => context.id,
      ).map(rowFor),
    ),
  );
  /** The list the view reads: the archived chats, or the rest. */
  const shownList = $derived(showingArchived ? archived : sessions);
  const searched = $derived(matchingRows(allRows, search, agentName));
  // The segments count what the search leaves, so each says how many it would show.
  const counts = $derived(segmentCounts(searched));
  const visible = $derived(
    showingArchived
      ? matchingRows(archivedRows, search, agentName)
      : searched.filter((row) => inSegment(row, segment)),
  );
  const searching = $derived(search.trim() !== '');

  // Automatic selection follows the filter. A directly opened chat, or one that just moved
  // between the regular and archived lists, keeps its pane so the person can finish reading it.
  const automaticChatInList = $derived(
    openId !== null &&
      openId === automaticallyOpened &&
      (showingArchived ? archivedRows : allRows).some((row) => row.id === openId),
  );
  const items = $derived<SessionRow[]>(
    openId === null || automaticChatInList || visible.some((row) => row.id === openId)
      ? visible
      : [
          allRows.find((row) => row.id === openId) ??
            archivedRows.find((row) => row.id === openId) ??
            (openChatRow?.id === openId ? openChatRow : undefined) ?? {
              id: openId,
              title: CHAT_COPY.untitled,
              snippet: '',
              agentName: '',
              updatedAt: null,
              status: 'Done',
            },
          ...visible,
        ],
  );
  // A list with no open chat is first use only when nothing is archived either: with archived
  // chats it says that none is open, over the row that opens the archived ones.
  const listState = $derived.by<
    'loading' | 'failed' | 'first-use' | 'all-archived' | 'no-match' | 'none' | 'rows'
  >(() => {
    if (shownList.data === undefined) return shownList.isError ? 'failed' : 'loading';
    if (visible.length > 0) return 'rows';
    if (!showingArchived && allRows.length === 0) return hasArchived ? 'all-archived' : 'first-use';
    return searching ? 'no-match' : 'none';
  });
  // With no chat at all (none archived either) and none open there is no list pane: one empty state
  // fills the page, and what it offers follows whether a chat can work yet (COR-2438).
  const readiness = useChatReadiness();
  // Only once the archived read has answered: a person whose chats are all archived has a list.
  const firstUse = $derived(
    listState === 'first-use' &&
      openId === null &&
      (anyArchived.data !== undefined || anyArchived.isError),
  );

  function clearFilters(): void {
    typed = '';
    chosen = 'all';
  }

  // The list pane, where the focus is put after a change of view.
  let listPane = $state<HTMLElement | undefined>();

  /** The query that keeps the view: the archived chats', or none. */
  function viewSearch(archivedView: boolean): URLSearchParams {
    return new URLSearchParams(archivedView ? { [VIEW_PARAMETER]: ARCHIVED_VIEW } : {});
  }

  /** A chat's address in the view that is shown, so opening one keeps its list where it was. */
  function chatPath(id: string): string {
    return chatSessionPath(id, viewSearch(showingArchived));
  }

  /** Keep an explicitly chosen chat across views. An automatic selection belongs to its list. */
  function viewPath(archivedView: boolean): string {
    const parameters = new URLSearchParams(router.current.search);
    if (archivedView) parameters.set(VIEW_PARAMETER, ARCHIVED_VIEW);
    else parameters.delete(VIEW_PARAMETER);
    const query = parameters.toString();
    const pathname =
      automaticallyOpened !== null && automaticallyOpened === openId ? '/chats' : router.pathname;
    return query === '' ? pathname : `${pathname}?${query}`;
  }

  /**
   * Goes into the archived view or back out of it. A plain click stays in the application, and the
   * focus lands where the person is going on: the way back once in, the Archived chats row once out.
   * A modified click is left to the browser.
   */
  async function switchView(event: MouseEvent, archivedView: boolean): Promise<void> {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    typed = '';
    const destination = viewPath(archivedView);
    automaticallyOpened = null;
    router.navigate(destination, { keep: true });
    await tick();
    const target = archivedView
      ? listPane?.querySelector<HTMLElement>('[data-chats-view-back]')
      : listPane?.querySelector<HTMLElement>('[data-cinder-conversation-entry] a[href]');
    target?.focus();
  }

  /** Automatic selection keeps the current view and history entry. */
  function openChat(key: string | null, change?: ListDetailSelectionChange): void {
    if (key === openId) return;
    const automatic = change?.automatic === true;
    automaticallyOpened = automatic ? key : null;
    const options = automatic ? { replace: true, keep: true, onlyIfIdle: true } : {};
    if (key !== null) {
      router.navigate(chatPath(key), options);
      return;
    }
    const query = viewSearch(showingArchived).toString();
    router.navigate(query === '' ? '/chats' : `/chats?${query}`, options);
  }

  /** A chat as the shared list draws it (a link, its status word, its latest message or question). */
  function summaryOf(row: SessionRow): ConversationSummary {
    const stamp = row.updatedAt === null ? '' : new Date(row.updatedAt).toISOString();
    return {
      id: row.id,
      title: row.title,
      status: 'active',
      messageCount: 0,
      unreadCount: 0,
      createdAt: stamp,
      updatedAt: stamp,
      participantNames: [],
      lastMessageText: row.snippet,
      agent: { id: row.agentName, name: agentName(row) },
      href: router.href(chatPath(row.id)),
      statusWord: row.status,
    };
  }
  const summaries = $derived(visible.map(summaryOf));

  /** The time a row last changed, as the viewer's clock says it; none for a time the Bureau gave unreadably. */
  function rowTime(summary: ConversationSummary): string | undefined {
    const changed = Date.parse(summary.updatedAt);
    return Number.isNaN(changed) ? undefined : clockTime(changed, zone);
  }

  /** The day band a row is listed under, the viewer's day, with the zone on the first band. */
  function rowGroup(summary: ConversationSummary, context: { first: boolean }): DataListGroup {
    const changed = Date.parse(summary.updatedAt);
    return chatDayGroup(
      { updatedAt: Number.isNaN(changed) ? null : changed },
      clock(),
      zone,
      wide,
      phone.current,
      context.first,
    );
  }

  /** The segments the header's status control draws, each with how many chats the search leaves in it. */
  const segmentOptions = $derived(
    CHAT_SEGMENTS.map((option) => ({
      value: option,
      label: CHAT_COPY.list.segments[option],
      count: sessions.data === undefined ? ('pending' as const) : counts[option],
    })),
  );
</script>

{#snippet newChatButton()}
  <!-- A labelled primary button, never a "+" alone, as on every list page (owner report, 2026-11-19). -->
  <Button data-changes href={router.href('/chats/new')} variant="primary" size="sm">
    {#snippet leadingIcon()}<Plus aria-hidden="true" size={16} />{/snippet}
    {CHAT_COPY.newChat}
  </Button>
{/snippet}

{#snippet firstUseState(headingLevel: 2 | 3)}
  {@const ready = readiness()}
  {@const missing = ready === undefined || ready === 'ready' ? undefined : ready}
  {@const destination = missing === undefined ? '/chats/new' : CHAT_READINESS_PATHS[missing]}
  <ListPageEmpty
    view="chat"
    title={missing === undefined ? CHAT_COPY.list.emptyTitle : CHAT_COPY.readiness[missing].title}
    description={missing === undefined
      ? CHAT_COPY.list.emptyDescription
      : CHAT_COPY.readiness[missing].description}
    {headingLevel}
    create={ready === undefined
      ? undefined
      : {
          // A different action per readiness, never the same button under a new name.
          key: missing ?? 'new-chat',
          label: missing === undefined ? CHAT_COPY.newChat : CHAT_COPY.readiness[missing].action,
          href: router.href(destination),
        }}
  />
{/snippet}

<!-- The archived view's way back to the chats, above its title. Its label says where it goes, so it
     needs no tooltip, which would open on the focus it is given on arrival. -->
{#snippet backToChats()}
  <Button
    data-chats-view-back
    href={router.href(viewPath(false))}
    variant="ghost"
    size="sm"
    onclick={(event: MouseEvent) => void switchView(event, false)}
  >
    <ChevronLeft aria-hidden="true" size={16} />
    {CHAT_COPY.sessionsTitle}
  </Button>
{/snippet}

{#snippet archivedIcon()}<Archive aria-hidden="true" size={16} />{/snippet}

<!-- What the list says when it holds no chat: first use, none archived, a search with no match, an
     empty archive, or a segment with none. Loading and failing are the list's own states. -->
{#snippet emptyState()}
  {#if listState === 'first-use' && isNew}
    <!-- The first chat is being started beside it: the new chat's pane is the one thing to say
         (its greeting, or why a chat cannot work yet), never a second empty state here (COR-2438). -->
  {:else if listState === 'first-use'}
    {@render firstUseState(3)}
  {:else if listState === 'all-archived'}
    {@const empty = CHAT_COPY.list.allArchived}
    <EmptyState
      kind="filtered"
      headingLevel={3}
      title={empty.title}
      description={empty.description}
    >
      {#snippet icon()}<MessageSquare aria-hidden="true" />{/snippet}
      {#snippet action()}
        <Button
          data-changes
          href={router.href('/chats/new')}
          variant="secondary"
          label={CHAT_COPY.newChat}
        />
      {/snippet}
    </EmptyState>
  {:else if listState === 'no-match'}
    <EmptyState
      kind="not-found"
      headingLevel={3}
      title={CHAT_COPY.list.noMatchTitle(search.trim())}
      description={CHAT_COPY.list.noMatchDescription}
    >
      {#snippet action()}
        <Button variant="secondary" onclick={clearFilters} label={CHAT_COPY.list.clearSearch} />
      {/snippet}
    </EmptyState>
  {:else if showingArchived}
    {@const empty = CHAT_COPY.list.archivedEmpty}
    <EmptyState
      kind="filtered"
      headingLevel={3}
      title={empty.title}
      description={empty.description}
    >
      {#snippet action()}
        <Button
          variant="secondary"
          href={router.href(viewPath(false))}
          onclick={(event: MouseEvent) => void switchView(event, false)}
        >
          {empty.back}
        </Button>
      {/snippet}
    </EmptyState>
  {:else}
    {@const empty = CHAT_COPY.list.segmentEmpty[segment === 'done' ? 'done' : 'waiting']}
    <EmptyState
      kind="filtered"
      headingLevel={3}
      title={empty.title}
      description={empty.description}
    >
      {#snippet action()}
        <Button variant="secondary" onclick={clearFilters} label={CHAT_COPY.list.showAll} />
      {/snippet}
    </EmptyState>
  {/if}
{/snippet}

<!-- The list is Chat's (COR-2726): the rows as links under their day bands, the loading and failing
     states, the paging, and the way to the archived chats at the end of the list, which is drawn
     only while a chat is archived (COR-2285 V5). Chats not loaded yet may hold the one a search or
     a segment is for, so the pages load under an empty list too, but not under first use. -->
{#snippet listBody(context: { open: (key: string) => void })}
  {@const pages = listState === 'rows' || listState === 'no-match' || listState === 'none'}
  <ChatConversationList
    presentation="stacked"
    order="given"
    conversations={summaries}
    activeConversationId={openId}
    ariaLabel={CHAT_COPY.sessionsTitle}
    onSelectConversation={context.open}
    groupBy={rowGroup}
    formatTime={rowTime}
    agentVisible={wide}
    titleLines={phone.current ? 2 : 1}
    status={listState === 'loading' ? 'loading' : listState === 'failed' ? 'failed' : 'ready'}
    loadingLabel={CHAT_COPY.loadingSessions}
    failure={{
      title: CHAT_COPY.list.failedTitle,
      description: CHAT_COPY.list.failedDescription,
      props:
        listState === 'failed'
          ? faultErrorStateAdvice(shownList.error, () => void shownList.refetch())
          : {},
    }}
    empty={emptyState}
    hasMore={pages && shownList.hasNextPage}
    loading={pages && shownList.isFetchingNextPage}
    onLoadMore={async () => {
      await shownList.fetchNextPage();
    }}
    buttonLabel={CHAT_COPY.loadMore}
    endOfListMessage=""
    {...!showingArchived && hasArchived
      ? {
          entry: {
            label: CHAT_COPY.list.archivedTitle,
            href: router.href(viewPath(true)),
            icon: archivedIcon,
            onSelect: (event: MouseEvent) => void switchView(event, true),
          },
        }
      : {}}
  />
{/snippet}

<!-- On a phone the top bar's Chat link is the way back to the list. -->
{#if firstUse}
  <section class="ib-records" data-chat-first-use data-testid="chats-first-use">
    <PageHeader
      title={phone.current ? CHAT_COPY.sessionsTitlePhone : CHAT_COPY.sessionsTitle}
      description={CHAT_COPY.list.description}
    />
    {@render firstUseState(2)}
  </section>
{:else}
  <div class="ib-chats" data-shortcut-region="list-detail" bind:this={listPane}>
    <ListDetail
      {items}
      key={(row: SessionRow) => row.id}
      label={CHAT_COPY.sessionsTitle}
      detailLabel={CHAT_COPY.list.detailLabel}
      selectedKey={openId}
      onSelectedKeyChange={openChat}
      openFirst={onChats && !isNew}
      selectionParameter={null}
      storageKey="interborough-chats"
      listCollapsible
      collapseListLabel={CHAT_COPY.list.hideList}
      expandListLabel={CHAT_COPY.list.showList}
      flushDetail
      squareFrame
      backVisible={!phone.current}
      {listBody}
    >
      {#snippet header()}
        <!-- The header's rows are ListDetail's own column (the title row, then the search and the
           status segments), each starting on one edge: the list toggle is a handle on the divider. -->
        <!-- No search or segments over nothing: they come with the first chat (owner report, 2026-11-19). -->
        <ChatConversationListHeader
          title={showingArchived
            ? CHAT_COPY.list.archivedTitle
            : phone.current
              ? CHAT_COPY.sessionsTitlePhone
              : CHAT_COPY.sessionsTitle}
          headingLevel={openId === null ? 1 : 2}
          actions={newChatButton}
          {...showingArchived ? { before: backToChats } : {}}
          bind:titleWidth={paneWidth}
          searchVisible={searchAvailable && listState !== 'first-use'}
          searchLabel={CHAT_COPY.list.searchLabel}
          searchPlaceholder={CHAT_COPY.list.searchPlaceholder}
          bind:search={typed}
          segments={segmentOptions}
          segmentsVisible={segmentsFit && !showingArchived}
          segmentsLabel={CHAT_COPY.list.segmentsLabel}
          {segment}
          onSegmentChange={(next: string) => (chosen = next as ChatSegment)}
        />
      {/snippet}
      {#snippet detail(row)}
        {#if row.id === openId}
          <ChatPane
            sessionId={row.id}
            {isNew}
            agent={row.agentName === '' ? undefined : agentName(row)}
          />
        {/if}
      {/snippet}
      {#snippet empty()}
        {#if listState === 'loading'}
          <div class="ib-chats__loading-detail" data-chats-loading-detail aria-hidden="true">
            <Skeleton lines={5} delay={300} />
          </div>
        {:else if listState === 'rows' || listState === 'failed'}
          <p class="ib-chats__no-chat" data-testid="chats-no-chat-open">
            {CHAT_COPY.list.noChatTitle}
          </p>
        {/if}
      {/snippet}
    </ListDetail>
  </div>
{/if}
