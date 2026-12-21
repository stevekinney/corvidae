/**
 * What the Chat reads from a host over HTTP, and every time in it, for the tests that boot a host to
 * see which clock its times came from (COR-3319).
 *
 * @module e2e-chat-host-times.test-support
 */
import { waitUntil } from '@lostgradient/testing/wait-until';

import { bureauCall } from '~/fixtures/sample-world-host.ts';

import type { Host } from './host.ts';

/** A review as `bureau.reviews.list` answers it, as far as these tests read it. */
export interface ListedReview {
  readonly id: string;
  readonly sessionId?: string;
  readonly requestedAt: number;
}

/** A host these tests call: its address is all they use of it. */
export type Addressed = Pick<Host, 'url'>;

const call = <T>(host: Addressed, method: string, params: Record<string, unknown> = {}) =>
  bureauCall<T>(host as Host, method, params);

/** Sends `content` to `agent` in `threadId` and answers the events of the whole run. */
export async function sendMessage(
  host: Addressed,
  agent: string,
  threadId: string,
  content: string,
): Promise<unknown[]> {
  const response = await fetch(
    new URL(`/bureau/ag-ui/agents/${encodeURIComponent(agent)}/run`, host.url),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        threadId,
        runId: `run-${crypto.randomUUID()}`,
        messages: [{ id: `user-${crypto.randomUUID()}`, role: 'user', content }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    },
  );
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as unknown);
}

/** The review `threadId` waits on, once it is asked; `not` skips one already decided. */
export async function pendingReview(
  host: Addressed,
  threadId: string,
  not?: string,
): Promise<ListedReview> {
  let found: ListedReview | undefined;
  await waitUntil(
    async () => {
      const { reviews } = await call<{ reviews: ListedReview[] }>(host, 'bureau.reviews.list');
      found = reviews.find(({ id, sessionId }) => sessionId === threadId && id !== not);
      return found !== undefined;
    },
    { message: `a review of ${threadId}` },
  );
  return found!;
}

/** Decides a review as the local owner. */
export async function decide(
  host: Addressed,
  id: string,
  decision: 'approve' | 'deny',
): Promise<void> {
  await call(host, 'bureau.reviews.resolve', { id, decision });
}

/** What a page of `threadId` reads: its messages, its row in the list, and the reviews waiting. */
export async function chatReads(host: Addressed, threadId: string): Promise<unknown> {
  const messages = await fetch(new URL(`/bureau/ag-ui/threads/${threadId}/messages`, host.url));
  const { contexts } = await call<{
    contexts: { id: string; createdAt: string; updatedAt: string }[];
  }>(host, 'bureau.contexts.list');
  const { reviews } = await call<{ reviews: ListedReview[] }>(host, 'bureau.reviews.list');
  return {
    messages: ((await messages.json()) as { messages: unknown }).messages,
    chat: contexts
      .filter(({ id }) => id === threadId)
      .map(({ createdAt, updatedAt }) => ({ createdAt, updatedAt })),
    reviews: reviews.filter(({ sessionId }) => sessionId === threadId),
  };
}

/** Every instant in `value` with the path it is at, array positions left out of the path. */
export function instantsOf(value: unknown, path = ''): [path: string, instant: number][] {
  if (typeof value === 'number') return value > Date.parse('2015-01-01') ? [[path, value]] : [];
  if (typeof value === 'string') {
    return /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? [[path, Date.parse(value)]] : [];
  }
  if (Array.isArray(value)) return value.flatMap((entry) => instantsOf(entry, `${path}[]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, entry]) => instantsOf(entry, `${path}.${key}`));
}
