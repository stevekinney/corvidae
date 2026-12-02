/**
 * Feeds the notification store from the Bureau. It reads what is waiting on the person (the same
 * reviews query the navigation's count and `/reviews` read, so a decision made in a chat or on
 * Reviews refreshes the bell at once), the caller's notifications (a failed run, a run over its
 * budget, whatever a host wrote), the schedules that missed fires, the host's firing rules, and the
 * chats they belong to. A finished chat is not listed: nothing is waiting on the person. All of them follow `bureau.events` (a run, a session, a review, a notification)
 * and are asked on a timer, every {@link REVIEW_POLL_MILLISECONDS}, only while it is not live. Call it once, while the shell
 * initializes: the queries and effects belong to the calling component.
 *
 * Opening a chat reads the items about it, including one that arrives while the chat is open: it is
 * read on arrival, so it is not new when the person leaves.
 */
import { createQuery, useQueryClient } from '@tanstack/svelte-query';

import { agentLabel } from '~/src/lib/agent-label.ts';
import { listAttentionAlerts } from '~/src/lib/bureau-attention.ts';
import { listAgents } from '~/src/lib/bureau-client.ts';
import {
  listBureauNotifications,
  markBureauNotificationsRead,
} from '~/src/lib/bureau-notifications.ts';
import { queryKeys } from '~/src/lib/query.ts';
import { reviewsNavigation } from '~/src/lib/reviews-navigation.ts';
import {
  REVIEW_POLL_MILLISECONDS,
  waitingReviewsQuery,
} from '~/src/routes/reviews/reviews-data.ts';
import { useBureauEventsLive, useFleetEventsLive } from './live-polling.svelte.ts';
import { buildNotificationEntries } from './notification-items.ts';
import { loadChats, loadMissedFires, loadScheduleNames } from './notification-sources.ts';
import type { NotificationStore } from './notifications.svelte.ts';
import { ATTENTION_POLL_MILLISECONDS } from './shell/attention-count.svelte.ts';

/** The chat the person has open, or `undefined` on any other page (and on a chat not yet started). */
function openChatSessionId(router: ReturnType<typeof reviewsNavigation>): string | undefined {
  const { route, params } = router.current;
  return route?.pattern === '/chats/:chat' ? params['chat'] : undefined;
}

export interface NotificationFeedOptions {
  /** Whether the principal may read schedules; without it the fires they missed are not looked up. Allowed when omitted. */
  readonly canReadSchedules?: () => boolean;
}

export function connectNotificationFeed(
  store: NotificationStore,
  options: NotificationFeedOptions = {},
): void {
  const router = reviewsNavigation();
  // Reviews itself and the sidebar already observe this cache. Keep the bell attached there, but
  // do not give a just-failed arrival a second mount-triggered fetch before the next poll or retry.
  const reviews = waitingReviewsQuery({ enabled: () => router.pathname !== '/reviews' });
  const bureauLive = useBureauEventsLive();
  // Read in the option getters, so a query goes back to its timer when the feed is lost.
  // The chats follow `session.created`, `session.saved` and `session.deleted`.
  const chats = createQuery(() => {
    const polling = !bureauLive();
    return {
      queryKey: queryKeys.contexts.titles(),
      queryFn: ({ signal }: { signal: AbortSignal }) => loadChats({ signal }),
      // poll-reason: fallback
      refetchInterval: polling ? REVIEW_POLL_MILLISECONDS : false,
      retry: false,
    };
  });
  // The Bureau writes a notification after the event that caused it, so `notification.created` is
  // what tells the bell it exists; a host's own notification has no other event.
  const notifications = createQuery(() => {
    const polling = !bureauLive();
    return {
      queryKey: queryKeys.bureauNotifications.list(),
      queryFn: ({ signal }: { signal: AbortSignal }) => listBureauNotifications({ signal }),
      // poll-reason: fallback
      refetchInterval: polling ? REVIEW_POLL_MILLISECONDS : false,
      retry: false,
    };
  });
  const scheduleIds = $derived(
    [
      ...new Set(
        (notifications.data ?? []).flatMap((notification) =>
          notification.subject?.scheduleId === undefined ? [] : [notification.subject.scheduleId],
        ),
      ),
    ].toSorted(),
  );
  const scheduleNames = createQuery(() => {
    // The notifications are read once, so the lookup answers for exactly the schedules its key names.
    const wanted = scheduleIds;
    return {
      queryKey: ['bureau-schedules', 'notification-names', wanted] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => loadScheduleNames(wanted, { signal }),
      enabled: wanted.length > 0,
      // A schedule's name does not change under a failure already recorded.
      staleTime: Infinity,
      retry: false,
    };
  });

  // The fires a schedule missed are not notifications the Bureau writes: the schedules hold them,
  // and the engine's fleet feed (`schedule:missed-fire`) is what tells the bell, so it is that
  // feed's liveness, not the Bureau's, that decides whether a timer is needed.
  const fleetLive = useFleetEventsLive();
  const missedFires = createQuery(() => {
    const polling = !fleetLive();
    return {
      queryKey: queryKeys.schedules.missedFires(),
      queryFn: ({ signal }: { signal: AbortSignal }) => loadMissedFires({ signal }),
      enabled: options.canReadSchedules?.() ?? true,
      // poll-reason: fallback
      refetchInterval: polling ? REVIEW_POLL_MILLISECONDS : false,
      retry: false,
    };
  });

  // The rules that are firing are Health's (`bureau.health.attention`): nothing in the event feeds
  // announces one starting or stopping, so the list is asked for again on a timer. A caller the
  // Bureau refuses it to gets no such item, and the bell is not called failed for it.
  const alerts = createQuery(() => ({
    queryKey: queryKeys.bureauAttention.alerts(),
    queryFn: ({ signal }: { signal: AbortSignal }) => listAttentionAlerts({ signal }),
    // poll-reason: fallback
    refetchInterval: ATTENTION_POLL_MILLISECONDS,
    retry: false,
  }));
  // The name an agent goes by on screen is the catalog's; the identifier stands in until it arrives.
  const agents = createQuery(() => ({
    queryKey: queryKeys.agents.list(),
    queryFn: ({ signal }: { signal: AbortSignal }) => listAgents({ signal }),
    retry: false,
  }));

  const queryClient = useQueryClient();
  // Reading an item in the bell reads it in the Bureau, so another browser agrees. The store holds
  // the item as read at once and as unread again when the Bureau does not accept it, and the list
  // is read again either way so it shows what the Bureau holds.
  store.setRemote({
    markRead: async (notificationIds, scope) => {
      try {
        await markBureauNotificationsRead(notificationIds, scope);
      } finally {
        void queryClient.invalidateQueries({ queryKey: ['bureau-notifications'] });
      }
    },
    reload: () => {
      void reviews.refetch();
      void chats.refetch();
      void notifications.refetch();
      // An explicit refetch ignores `enabled`, so the schedules gate is applied here too.
      if (options.canReadSchedules?.() ?? true) void missedFires.refetch();
    },
  });

  // A list that could not be read is not an empty one: the bell says so, with what it last read.
  $effect(() => {
    store.setLoadFailed(
      reviews.isError || chats.isError || notifications.isError || missedFires.isError,
    );
  });

  $effect(() => {
    store.setActivity(
      buildNotificationEntries({
        reviews: reviews.data?.filter((review) => review.source === 'bureau') ?? [],
        notifications: notifications.data ?? [],
        chats: chats.data ?? new Map(),
        scheduleNames: scheduleNames.data ?? new Map(),
        missedFires: missedFires.data ?? [],
        alerts: alerts.data ?? [],
        agentName: (identifier) => agentLabel(identifier, agents.data),
        nowMs: Date.now(),
      }),
    );
  });

  $effect(() => {
    const sessionId = openChatSessionId(router);
    // Read after the items above are set, so what arrives while the chat is open is read on arrival.
    if (sessionId !== undefined) store.markSessionRead(sessionId);
  });
}
