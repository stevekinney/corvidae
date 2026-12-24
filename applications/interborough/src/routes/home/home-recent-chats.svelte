<script lang="ts">
  /**
   * Home's Recent chats section: the chats you were last in, newest first, as one Cinder
   * `GroupedList`. Each row is the chat's title, then a subtitle that leads with its shared status dot and
   * goes on with the latest message, and the time it last changed at the end
   * ("10:42 AM" today, "Yesterday, 4:12 PM" before). The whole row is a link that opens the chat.
   *
   * It reads what the chat list reads: the recent runs, so a chat whose latest run failed says
   * Failed here too, and the reviews waiting, so a chat that waits on you says what it asks. When
   * either read fails the rows still show, without it. A latest message that only repeats the
   * chat's title (a chat titled by its first message) is not said twice: the row says its status
   * alone. With no chat to list the section draws nothing (owner, 2026-11-19): Recent chats appears
   * once a chat exists. A list that cannot be read says so in place, with a Try again and no link;
   * while it has not answered the section holds Cinder's grouped placeholder rows.
   */
  import { GroupedList, GroupedListItem, Skeleton, StatusDot } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { HOME_COPY } from '~/src/application/copy/home.ts';
  import { chatSessionPath } from '~/src/lib/identifier-paths.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { chatsWithFailedRun, recentTasksQuery } from '~/src/lib/recent-tasks.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { listIsClear } from '~/src/lib/worth-showing.ts';
  import {
    chatsWithStoppedRun,
    pendingQuestions,
    waitingChatIds,
  } from '~/src/routes/chat/session-groups.ts';
  import { bureauReviewsQuery } from '~/src/routes/reviews/reviews-data.ts';
  import { useMinuteClock } from './home-clock.svelte.ts';
  import HomeCard from './home-card.svelte';
  import HomeCardError from './home-card-error.svelte';
  import { useRecentChats } from './home-queries.svelte.ts';
  import { recentChatRows } from './home-rows.ts';

  const copy = HOME_COPY.recent;
  const clock = useMinuteClock();
  const chats = useRecentChats();
  const tasks = createQuery(() => ({ ...recentTasksQuery(), retry: false }));
  const reviews = bureauReviewsQuery();

  const rows = $derived(
    recentChatRows(
      chats.data?.contexts ?? [],
      pendingQuestions(reviews.data ?? []),
      chatsWithFailedRun(tasks.data?.tasks ?? []),
      clock(),
      undefined,
      // Waiting on you as the chat list and the chat itself say it (COR-2438).
      new Set(waitingChatIds(reviews.data ?? [])),
      chatsWithStoppedRun(tasks.data?.tasks ?? []),
    ),
  );
</script>

{#if !(chats.data !== undefined && listIsClear(rows))}
  <HomeCard
    title={copy.title}
    class="ib-home-column-card"
    link={chats.data === undefined ? undefined : { label: copy.link, href: '/chats' }}
  >
    {#if chats.data === undefined && chats.isError}
      <HomeCardError
        title={HOME_COPY.states.cardFailed.recent}
        error={chats.error}
        onRetry={() => void chats.refetch()}
      />
    {:else if chats.data === undefined}
      <Skeleton variant="grouped" rows={3} />
    {:else}
      <div class="ib-home-column-fill">
        <GroupedList
          class="ib-home-column-list ib-home-column-fill"
          data-home-column-list
          aria-label={copy.listLabel}
        >
          {#each rows as row (row.id)}
            <GroupedListItem data-chat={row.id} href={router.href(chatSessionPath(row.id))}>
              {#snippet title()}{row.title}{/snippet}
              {#snippet subtitle()}
                {#snippet first()}<StatusDot word={row.status} />{/snippet}
                <RowFacts {first} facts={row.latest === undefined ? [] : [row.latest]} prose />
              {/snippet}
              {#snippet trailing()}{row.time}{/snippet}
            </GroupedListItem>
          {/each}
        </GroupedList>
      </div>
    {/if}
  </HomeCard>
{/if}
