/**
 * Reads what the audit log needs to word its records (`audit-events.ts`): the chats runs belong to,
 * the reviews tool calls wait in, the schedules that missed runs, the memories that were corrected,
 * and the catalogs that name agents and tools for a person. Each is its own query, keyed by what it
 * reads, so a page of records that arrives later asks only for what it adds, and a lookup that
 * fails leaves its sentence plainer instead of failing the log.
 *
 * The lookups of single things (a chat, a review, a memory) wait their turn behind
 * {@link AUDIT_LOOKUPS_IN_FLIGHT} at a time. A search reads up to twenty pages of records, which on a
 * busy host name hundreds of different chats, and the browser refuses requests past its own limit
 * (`net::ERR_INSUFFICIENT_RESOURCES`), which would read as chats that were deleted.
 */
import { createQueries, createQuery } from '@tanstack/svelte-query';

import type { CatalogOperations } from '@lostgradient/bureau-sdk';
import { getAgentCatalog } from '~/src/lib/agent-definitions.ts';
import { agentLabel } from '~/src/lib/agent-label.ts';
import type { AuditRecord } from '~/src/lib/bureau-audit.ts';
import { getContext, listAgents } from '~/src/lib/bureau-client.ts';
import { listHooks } from '~/src/lib/bureau-hooks.ts';
import { getBureauReview, type BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import { listBureauSchedules } from '~/src/lib/bureau-schedules.ts';
import { getMemory } from '~/src/lib/memory-client.ts';
import { queryKeys } from '~/src/lib/query.ts';
import { lookupRequestsFor, type AuditLookups, type AuditTool } from './audit-events.ts';

/** How many lookups of single things the page has in flight at once. */
export const AUDIT_LOOKUPS_IN_FLIGHT = 4;

/**
 * Runs each task once fewer than `maximum` are running, in the order they were asked for. A task
 * whose query was cancelled while it waited gives its turn up without asking.
 */
function inTurn(maximum: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (running < maximum) running += 1;
    // A finishing task hands its place straight to the next, so `running` never passes `maximum`.
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}

/** The lookups for the records the page holds, which fill in as the reads arrive. */
export function useAuditLookups(
  client: CatalogOperations,
  scope: () => readonly unknown[],
  records: () => readonly AuditRecord[],
): {
  readonly current: AuditLookups;
} {
  const requests = $derived(lookupRequestsFor(records()));
  const turn = inTurn(AUDIT_LOOKUPS_IN_FLIGHT);

  const catalog = createQuery(
    () => ({
      queryKey: [...queryKeys.agents.list(), scope()],
      queryFn: ({ signal }) => listAgents({ signal }, client),
      retry: false,
      staleTime: 60_000,
    }),
    undefined,
  );
  const tools = createQuery(
    () => ({
      queryKey: [...queryKeys.agents.catalog(), scope()],
      queryFn: ({ signal }) => getAgentCatalog({ signal }, client),
      retry: false,
      staleTime: 60_000,
    }),
    undefined,
  );
  const schedules = createQuery(
    () => ({
      queryKey: [...queryKeys.audit.schedules(), scope()],
      queryFn: ({ signal }) => listBureauSchedules({ signal }, client),
      enabled: requests.scheduleIds.length > 0,
      retry: false,
      staleTime: 60_000,
    }),
    undefined,
  );
  const hooks = createQuery(
    () => ({
      queryKey: [...queryKeys.hooks.list(), scope()],
      queryFn: ({ signal }) => listHooks(undefined, { signal }),
      enabled: requests.hookIds.length > 0,
      retry: false,
      staleTime: 60_000,
    }),
    undefined,
  );
  const reviews = createQueries(() => ({
    queries: requests.reviewIds.map((reviewId) => ({
      queryKey: [...queryKeys.bureauReviews.detail(reviewId), scope()],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        turn(signal, () => getBureauReview(reviewId, { signal }, client)),
      retry: false,
      staleTime: 60_000,
    })),
  }));
  // A tool's records name no chat, so the chat of one is the chat of the review it waits in.
  const reviewSessionIds = $derived(
    reviews.flatMap((result) =>
      result.isSuccess && result.data.kind === 'tool-approval' ? [result.data.sessionId] : [],
    ),
  );
  const sessionIds = $derived([...new Set([...requests.sessionIds, ...reviewSessionIds])]);
  const chats = createQueries(() => ({
    queries: sessionIds.map((sessionId) => ({
      queryKey: [...queryKeys.contexts.detail(sessionId), scope()],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        turn(signal, () => getContext(sessionId, { signal }, client)),
      retry: false,
      staleTime: 60_000,
    })),
  }));
  const memories = createQueries(() => ({
    queries: requests.memories.map(({ agent, id }) => ({
      queryKey: [...queryKeys.memory.detail(agent, id), scope()],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        turn(signal, () => getMemory(agent, id, { signal }, client)),
      retry: false,
      staleTime: 60_000,
    })),
  }));

  const current = $derived.by((): AuditLookups => {
    const chatTitles = new Map<string, string | null>();
    sessionIds.forEach((sessionId, index) => {
      const result = chats[index];
      if (result?.isSuccess === true) chatTitles.set(sessionId, result.data.title);
      // A chat that was deleted since has no title, which is different from one not read yet.
      else if (result?.isError === true) chatTitles.set(sessionId, null);
    });
    const reviewsById = new Map<string, BureauToolApproval | null>();
    requests.reviewIds.forEach((reviewId, index) => {
      const result = reviews[index];
      if (result?.isSuccess === true) {
        reviewsById.set(reviewId, result.data.kind === 'tool-approval' ? result.data : null);
      } else if (result?.isError === true) reviewsById.set(reviewId, null);
    });
    const memoryText = new Map<string, string>();
    requests.memories.forEach(({ id }, index) => {
      const result = memories[index];
      if (result?.isSuccess === true) memoryText.set(id, result.data.memory.content);
    });
    const scheduleNames = new Map<string, string>();
    for (const schedule of schedules.data ?? []) {
      if (schedule.description !== null) scheduleNames.set(schedule.id, schedule.description);
    }
    const hookNames = new Map<string, string>();
    for (const hook of hooks.data ?? []) {
      if (hook.name !== null && hook.name !== '') hookNames.set(hook.id, hook.name);
    }
    const toolsByName = new Map<string, AuditTool>();
    for (const tool of tools.data?.tools ?? []) {
      toolsByName.set(tool.name, { title: tool.title, tier: tool.tier });
    }
    const agents = catalog.data;
    return {
      chatTitles,
      scheduleNames,
      hookNames,
      reviews: reviewsById,
      memories: memoryText,
      tools: toolsByName,
      agentName: (identifier) => agentLabel(identifier, agents),
    };
  });

  return {
    get current() {
      return current;
    },
  };
}
