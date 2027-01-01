/**
 * COR-3728 — one host of a run that asks for an approval, over SQLite or PostgreSQL, for the tests
 * that cancel the run. Several hosts opened on one store share it and nothing else, as the
 * processes of a deployment do.
 */
import { principalFromUnauthenticatedLocal } from '@lostgradient/backchannel';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { createAgent, stopWhen, type Toolbox } from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import type { AgentDefinitions } from '../agent-catalog';
import { createMemoryAssetStorage } from '../assets/storage';
import type { BureauOptions } from '../bureau-types/options';
import { createBureau } from '../create-bureau';
import { createBureauHandler } from '../http/create-bureau-handler';
import type { EndedRunStore } from './ended-run-host';
import { deferred, seamStorage, textOf } from './session-input-fixtures';

const OWNER = 'anonymous:local';
const AGENT = 'payer';
/** The amount an approver can change a charge to that the policy asks about again. */
export const CHANGED_CENTS = 600;

/** Who cancels. */
export const CANCELERS = ['tasks.cancel', 'Stop on the page', 'an A2A caller'] as const;

/** How a run is when it is canceled, and whether a host that does not hold it cancels. */
export const RUNS = {
  'ended on the approval': { goesOn: false, elsewhere: false },
  'is still going': { goesOn: true, elsewhere: false },
  'is held by another host': { goesOn: true, elsewhere: true },
};

/** What an answer to an approval that a cancel closed is told. */
export const CANCELED = /was canceled, so review ".+" is closed$/;

/** What `held` reads of a chat whose one approval a cancel closed. */
export const nothingHeldBut = (review: string) => ({
  approvals: [],
  rounds: [],
  authorities: [],
  resolved: [review],
});

/** The write that `field` of a chat's session first holds something in. */
export const writesOf =
  (field: string) =>
  (operations: readonly Parameters<typeof textOf>[0][]): boolean =>
    operations.some(
      (operation) =>
        operation.key.startsWith('agent-session') &&
        new RegExp(`"${field}":[\\[{]+"`).test(textOf(operation)),
    );

export interface CanceledApprovalHostOptions {
  /** The agent asks the model again after the question, and waits there until the host closes. */
  readonly goesOn?: boolean;
  /** The charges the tool makes, across every host that is given the array. */
  readonly charges?: number[];
  /** Awaited by a charge that has begun, before it is recorded. Given the signal the call has. */
  readonly beforeCharge?: (signal: AbortSignal | undefined) => Promise<void>;
  /** Awaited by the model before it asks for the charge. */
  readonly beforeAsk?: () => Promise<void>;
  /** Awaited by the policy that gates a charge of {@link CHANGED_CENTS} again. */
  readonly beforeGate?: () => Promise<void>;
  /**
   * The runs whose charge gave back what it had reserved. With it the agent is one of a plugin's,
   * and the plugin says how a charge that never ran is released.
   */
  readonly released?: string[];
  /** Says who may read and answer the approvals. */
  readonly reviewPolicy?: BureauOptions['reviewPolicy'];
  /** Whole milliseconds this host's clock runs ahead, past the claims a killed host still holds. */
  readonly ahead?: number;
}

function openStorage(store: EndedRunStore): { storage: Storage; close(): Promise<void> } {
  if (store.kind === 'sqlite') {
    const storage = new BunSQLiteStorage(store.path);
    return { storage, close: async () => storage[Symbol.dispose]() };
  }
  const storage = new PostgresStorage({ url: store.url, table: store.table });
  return { storage, close: async () => await storage[Symbol.asyncDispose]() };
}

/** Opens a host on `store`. */
export async function openCanceledApprovalHost(
  store: EndedRunStore,
  options: CanceledApprovalHostOptions = {},
) {
  const { storage, close } = openStorage(store);
  const seam = seamStorage(storage);
  const charges = options.charges ?? [];
  const modelReleased = deferred();
  const modelWaits = deferred();
  /** The last message of each model call. */
  const requests: unknown[] = [];
  const defaults = createDefaultRuntimeServices();
  const now = () => defaults.clock.now() + (options.ahead ?? 0);
  const runtime = {
    ...defaults,
    clock: { now, nowISO: () => new Date(now()).toISOString() },
  };
  const chargeCard = createTool({
    name: 'charge-card',
    version: '1.0.0',
    description: 'Charge a payment card',
    input: z.object({ cents: z.number() }),
    execute: async ({ cents }, context) => {
      await options.beforeCharge?.(context.signal);
      charges.push(cents);
      return { charged: cents };
    },
  });
  const toolbox = createToolbox([chargeCard], {
    approvalSecret: 'canceled-approval-secret',
    runtime,
    policy: {
      beforeExecute: async ({ params }) => {
        if ((params as { cents?: number }).cents === CHANGED_CENTS) await options.beforeGate?.();
        return {
          allow: false,
          status: 'needs_approval',
          reason: 'Operator approval required',
          action: { message: 'Approve charge' },
        };
      },
    },
  }) as unknown as Toolbox;
  const { released } = options;
  const agentName = released === undefined ? AGENT : `till:${AGENT}`;
  const till = definePlugin({
    name: 'till',
    version: '1.0.0',
    description: 'Releases what a charge reserved.',
    setup: () => ({
      releases: [
        {
          name: 'charge',
          agent: AGENT,
          tool: 'charge-card',
          toolRevision: chargeCard.id,
          identifier: (charge) => JSON.stringify(charge),
          release: async ({ runId }) => {
            released?.push(runId);
          },
        },
      ],
    }),
  });
  const bureau = await createBureau<AgentDefinitions>({
    id: 'canceled-approval',
    ...(released === undefined
      ? {}
      : {
          plugins: [{ descriptor: till, source: 'package', location: 'till' }],
          pluginConfiguration: { till: { enabled: true } },
        }),
    ...(options.reviewPolicy === undefined ? {} : { reviewPolicy: options.reviewPolicy }),
    agents: {
      [agentName]: createAgent({
        name: agentName,
        generate: async ({ conversation, signal }) => {
          const last = conversation.getMessages().at(-1);
          requests.push(last?.content);
          if (last?.role === 'user') {
            if (last.content === 'Just talk.') return { content: 'Talking.', toolCalls: [] };
            await options.beforeAsk?.();
            const id = `call-${conversation.getMessages().length}`;
            return {
              content: 'Charging.',
              toolCalls: [{ id, name: 'charge-card', arguments: { cents: 500 } }],
            };
          }
          if (options.goesOn === true) {
            modelWaits.resolve();
            const stopped = deferred();
            signal?.addEventListener('abort', () => stopped.resolve(), { once: true });
            await Promise.race([modelReleased.promise, stopped.promise]);
            signal?.throwIfAborted();
          }
          return { content: 'Done.', toolCalls: [] };
        },
        toolbox,
        stopWhen:
          options.goesOn === true
            ? stopWhen.noToolCalls()
            : stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
      }),
    },
    storage: seam.storage,
    runtime,
    assets: { storage: createMemoryAssetStorage() },
    durable: true,
  });
  const handler = createBureauHandler(bureau, {
    unauthenticatedAccess: 'allow',
    agUi: {},
    publicUrl: 'http://localhost',
    a2aAgents: released === undefined ? [AGENT] : [],
  });
  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    handler(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  /** One A2A method; its result or its error. */
  const a2a = async (method: string, params: unknown) => {
    const response = await post(
      `/a2a/${AGENT}`,
      { jsonrpc: '2.0', id: 1, method, params },
      { 'A2A-Version': '1.0' },
    );
    return (await response.json()) as {
      result?: { status?: { state: string }; task?: { id: string; contextId: string } };
      error?: { message: string };
    };
  };
  const startOnPage = async (contextId: string, runId: string, input: object): Promise<string> => {
    const response = await post(
      `/ag-ui/agents/${AGENT}/run`,
      {
        threadId: contextId,
        runId,
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
        ...input,
      },
      { accept: 'text/event-stream' },
    );
    return response.text();
  };
  /** Sends a message on the page's own route, and answers with the event stream's text. */
  const say = (contextId: string, runId: string, content: string): Promise<string> =>
    startOnPage(contextId, runId, {
      messages: [{ id: `message-${runId}`, role: 'user', content }],
    });
  const start = async (
    through: 'task' | 'a2a' | 'page' = 'task',
  ): Promise<{ readonly runId: string; readonly contextId: string }> => {
    if (through === 'a2a') {
      const sent = await a2a('SendMessage', {
        message: { messageId: 'charge', role: 'ROLE_USER', parts: [{ text: 'Charge it.' }] },
        configuration: { returnImmediately: true },
      });
      const { id, contextId } = sent.result!.task!;
      return { runId: id, contextId };
    }
    if (through === 'page') {
      const contextId = 'page-chat';
      void say(contextId, 'page-run', 'Charge it.');
      await waitUntil(() => bureau.reviews.list().length > 0, { message: 'the page to be asked' });
      return { runId: bureau.reviews.list()[0]!.runId, contextId };
    }
    const task = await bureau.tasks.start(agentName, 'Charge it.', { principal: OWNER });
    const { contextId } = (await bureau.tasks.get(task.id))!;
    return { runId: task.id, contextId };
  };
  /** What the page's Stop button sends. */
  const stop = async (runId: string) => {
    const response = await post(`/ag-ui/runs/${encodeURIComponent(runId)}/cancel`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const sessionOf = async (contextId: string) => {
    const session = await bureau.contexts.get(contextId);
    if (session === undefined) throw new Error(`No chat ${contextId}`);
    return session;
  };

  return {
    bureau,
    seam,
    charges,
    requests,
    a2a,
    /** Resolves once an agent that goes on waits in its second model call. */
    modelWaits: modelWaits.promise,
    sessionOf,
    say,
    /** Answers an approval on the page the chat is on, and answers with the event stream's text. */
    approveInChat: (contextId: string, runId: string, review: string): Promise<string> =>
      startOnPage(contextId, runId, {
        messages: [],
        resume: [{ interruptId: review, status: 'resolved', payload: { decision: 'approve' } }],
      }),
    /** Approves as the Reviews page does, which also continues the chat. */
    approveInReviews: async (review: string) => {
      const response = await post('/jsonrpc', {
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.reviews.resolve',
        params: { id: review, decision: 'approve' },
      });
      const body = (await response.json()) as {
        result?: { receipt?: string; warning?: string; continuation?: Record<string, unknown> };
        error?: { message?: string };
      };
      return body.result ?? { refused: body.error?.message };
    },
    stop,
    /** Reads the run's events until they end, as the page does after Stop. */
    follow: async (runId: string): Promise<string> => {
      const response = await handler(
        new Request(`http://localhost/ag-ui/runs/${encodeURIComponent(runId)}`, {
          headers: { accept: 'text/event-stream' },
        }),
      );
      return response.text();
    },
    /** Cancels the run as `canceler` does. Answers `canceled`, or what the canceler was told. */
    cancel: async (canceler: (typeof CANCELERS)[number], runId: string): Promise<string> => {
      if (canceler === 'Stop on the page') {
        const { status, body } = await stop(runId);
        return status === 200 && body['status'] === 'aborting' ? 'canceled' : JSON.stringify(body);
      }
      if (canceler === 'an A2A caller') {
        const { result, error } = await a2a('CancelTask', { id: runId });
        return result?.status?.state === 'TASK_STATE_CANCELED'
          ? 'canceled'
          : JSON.stringify(error ?? result);
      }
      const { receipt } = await bureau.tasks.cancel(runId);
      return receipt === 'rejected' ? receipt : 'canceled';
    },
    /** Starts a run that asks for a charge. */
    start,
    /** Asks for a charge and resolves once its approval is listed. */
    ask: async (through: 'task' | 'a2a' | 'page' = 'task') => {
      const { runId, contextId } = await start(through);
      await waitUntil(() => bureau.reviews.list().some((review) => review.runId === runId), {
        message: 'the approval to be listed',
      });
      const review = bureau.reviews.list().find((held) => held.runId === runId)!.id;
      return { runId, contextId, review };
    },
    /** The approvals this host lists. */
    listed: async () => {
      const pending = await bureau.reviews.listPending();
      return pending.map((review) => review.id);
    },
    /** Answers an approval as the local person; resolves with the reason when it is refused. */
    decide: async (
      review: string,
      decision: 'approve' | 'deny' = 'approve',
      change: { readonly arguments?: { readonly cents: number } } = {},
    ) => {
      try {
        await bureau.reviews.resolve({
          id: review,
          decision,
          ...change,
          principal: OWNER,
          reviewer: principalFromUnauthenticatedLocal(),
        });
        return 'accepted';
      } catch (error) {
        return `${(error as Error).name}: ${(error as Error).message}`;
      }
    },
    /** What the chat's session holds of its approvals. */
    held: async (contextId: string) => {
      const { metadata } = await sessionOf(contextId);
      const keys = (key: string) => Object.keys((metadata[key] ?? {}) as object);
      return {
        approvals: keys('pendingApprovalOverrides'),
        rounds: keys('pendingApprovalRounds'),
        authorities: keys('lastRequestAuthorities'),
        resolved: (metadata['resolvedReviewIds'] ?? []) as string[],
      };
    },
    /** How each tool call of the chat came out, in the order of its rows. */
    outcomes: async (contextId: string) => {
      const { conversationHistory } = await sessionOf(contextId);
      return conversationHistory.ids.flatMap((id) => {
        const result = conversationHistory.messages[id]?.toolResult;
        return result === undefined ? [] : [result.outcome];
      });
    },
    statusOf: async (runId: string) => {
      const task = await bureau.tasks.get(runId);
      return task?.status;
    },
    /** The runs of the chat, those that continue a run included. */
    runsOf: async (contextId: string) => {
      const session = await sessionOf(contextId);
      const ids = await bureau.internals.taskRegistry.taskIdsOfContext(
        contextId,
        session.incarnation,
      );
      return [...ids];
    },
    async close() {
      // A model that still waits is stopped by the closing host. It does not finish first.
      await bureau.dispose();
      modelReleased.resolve();
      await close();
    },
  };
}

export type CanceledApprovalHost = Awaited<ReturnType<typeof openCanceledApprovalHost>>;
