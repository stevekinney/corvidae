/**
 * A Bureau served over A2A to one API key, whose agent charges a card only with an approval.
 *
 * `openServed` opens it over its own SQLite store, or over one in memory with no durable event
 * history, and closes it after the test. {@link Served.reopen} closes the Bureau and opens another
 * over the same store, as a host that restarts does.
 */
import type { AuthenticatedPrincipal } from '@lostgradient/backchannel';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import type { GenerateFunction } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';

import type { AgentDefinitions } from '../agent-catalog.ts';
import type { Bureau } from '../bureau-types/facade.ts';
import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import {
  apiKey,
  approvalOf,
  type ApprovalWorld,
  type ApprovalWorldOptions,
  createApprovalWorld,
  dayForKeyRuns,
  serveCallers,
} from '../testing/expired-reviews.test-support.ts';

// A JSON-RPC body read back from the wire: each test asserts the shape it needs.
export type Json = any;

export const WORKING = 'TASK_STATE_WORKING';
export const INPUT_REQUIRED = 'TASK_STATE_INPUT_REQUIRED';
export const CANCELED = 'TASK_STATE_CANCELED';
export const COMPLETED = 'TASK_STATE_COMPLETED';
export const FAILED = 'TASK_STATE_FAILED';

/**
 * What each test leaves open, closed after it in reverse order by {@link cleanUp}, which each test
 * file calls from its own `afterEach`: one registered here would belong to the first file alone.
 */
export const cleanups: Array<() => Promise<void> | void> = [];
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
}

export const question = (signalName = 'which') => ({
  id: `ask-${signalName}`,
  name: 'requestHumanInput',
  arguments: { signalName, prompt: 'Which card?' },
});
export const charge = { id: 'charge-1', name: 'charge-card', arguments: { cents: 4242 } };

/** Asks a question, then ends the turn with the answer it was given. */
export function asksFirst(): GenerateFunction {
  let calls = 0;
  return async () => {
    calls += 1;
    return calls === 1
      ? { content: '', toolCalls: [question()] }
      : { content: 'Done.', toolCalls: [] };
  };
}

export interface Served {
  readonly world: ApprovalWorld;
  readonly bureau: Bureau<AgentDefinitions>;
  /** One A2A method, as the key. */
  rpc(method: string, params: Json, headers?: Record<string, string>): Promise<Json>;
  /** Sends a message and answers with its task at once. */
  start(text?: string, headers?: Record<string, string>): Promise<Json>;
  /** Every `result` a stream sends, collected as they come. */
  follow(method: string, params: Json, headers?: Record<string, string>): Promise<Json[]>;
  /** Closes this Bureau and serves another over the same store. */
  reopen(overrides?: Partial<ApprovalWorldOptions>): Promise<Served>;
}

let messages = 0;
export const message = (text: string, extra: Json = {}): Json => {
  messages += 1;
  return { messageId: `held-${messages}`, role: 'ROLE_USER', parts: [{ text }], ...extra };
};

/** Serves `bureau` over A2A to the key. */
export function serveOverA2A(
  world: ApprovalWorld,
  bureau: Bureau<AgentDefinitions>,
): Omit<Served, 'reopen'> {
  const { post } = serveCallers(
    bureau,
    { key: apiKey as AuthenticatedPrincipal },
    { publicUrl: 'http://localhost', a2aAgents: [world.agentName] },
  );
  const request = (method: string, params: Json, headers: Record<string, string> = {}) =>
    post(
      'key',
      `/a2a/${world.agentName}`,
      { jsonrpc: '2.0', id: 1, method, params },
      { 'A2A-Version': '1.0', ...headers },
    );
  const rpc = async (method: string, params: Json, headers?: Record<string, string>) => {
    const response = await request(method, params, headers);
    return response.json();
  };
  return {
    world,
    bureau,
    rpc,
    start: async (text = 'Charge it', headers) => {
      const sent: Json = await rpc(
        'SendMessage',
        { message: message(text), configuration: { returnImmediately: true } },
        headers,
      );
      return sent.result.task;
    },
    follow: async (method, params, headers) => {
      const response = await request(method, params, headers);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      cleanups.push(() => reader.cancel().catch(() => undefined));
      const results: Json[] = [];
      void (async () => {
        const decoder = new TextDecoder();
        let buffered = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          buffered += decoder.decode(chunk.value, { stream: true });
          const frames = buffered.split('\n\n');
          buffered = frames.pop() ?? '';
          for (const frame of frames) {
            const data = frame.split('\n').find((line) => line.startsWith('data:'));
            if (data !== undefined) results.push(JSON.parse(data.slice(5)).result ?? {});
          }
        }
      })().catch(() => undefined);
      return results;
    },
  };
}

export async function openServed(
  options: ApprovalWorldOptions & { readonly durableHistory?: boolean } = {},
): Promise<Served> {
  const { durableHistory = true, ...rest } = options;
  const fixture = durableHistory
    ? createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() })
    : undefined;
  if (fixture !== undefined) cleanups.push(() => fixture.dispose());
  const world = await createApprovalWorld({
    authority: dayForKeyRuns,
    ...(fixture === undefined ? {} : { storage: fixture.storage }),
    ...rest,
  });
  cleanups.push(() => world.dispose());
  const open = async (overrides?: Partial<ApprovalWorldOptions>): Promise<Served> => ({
    ...serveOverA2A(world, await world.open(overrides)),
    reopen: open,
  });
  return open();
}

/** The state each streamed event says the task is in, artifacts left out. */
export const statesOf = (results: readonly Json[]): string[] =>
  results
    .map((result) => result.task?.status?.state ?? result.statusUpdate?.status?.state)
    .filter((state) => state !== undefined);

/** Nothing the caller reads names the approval, its call or its tool. */
export function expectNoCall(value: unknown): void {
  const text = JSON.stringify(value);
  for (const name of ['charge-card', 'charge-1', 'approval:', 'codex-1', 'Operator approval']) {
    expect(text).not.toContain(name);
  }
}

export async function readTask(
  served: Pick<Served, 'rpc'>,
  id: string,
  headers?: Record<string, string>,
): Promise<Json> {
  const answer = await served.rpc('GetTask', { id }, headers);
  return answer.result;
}

/** The task once it reads as `state`. */
export async function taskIn(
  served: Pick<Served, 'rpc'>,
  id: string,
  state: string,
): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      task = await readTask(served, id);
      return task.status.state === state;
    },
    { message: `the task to read ${state}` },
  );
  return task;
}

/** A task held by its tool approval. */
export async function heldTask(
  served: Served,
): Promise<{ id: string; contextId: string; review: string }> {
  const task = await served.start();
  const review = await approvalOf(served.bureau, task.id);
  return { id: task.id, contextId: task.contextId, review: review.id };
}
