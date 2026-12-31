/**
 * COR-3683 — one host of the chat that `ended-run-crash-recovery.slow.test.ts` starts runs on,
 * over SQLite or PostgreSQL. The test opens hosts with it, and so does the child that dies between
 * a run's last commit and the save of its rows.
 */
import {
  createAgent,
  type GuardrailsOptions,
  stopWhen,
  type Toolbox,
} from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

import type { AgentDefinitions } from '../agent-catalog';
import { createMemoryAssetStorage } from '../assets/storage';
import { createBureau } from '../create-bureau';
import { createBureauHandler } from '../http/create-bureau-handler';
import { deferred, savesSessionAs, seamStorage } from './session-input-fixtures';

/** Where the hosts store: a SQLite file, or a table of a PostgreSQL database. */
export type EndedRunStore =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgres'; readonly url: string; readonly table: string };

const OPENING = { id: 'user-1', role: 'user' as const, content: 'hello' };
export const FOLLOW_UP = { id: 'follow-up-1', role: 'user' as const, content: 'One more thing' };
const THREAD = 'thread-1';

function openStorage(store: EndedRunStore): {
  readonly storage: Storage;
  close(): Promise<void>;
} {
  if (store.kind === 'sqlite') {
    const storage = new BunSQLiteStorage(store.path);
    return { storage, close: async () => storage[Symbol.dispose]() };
  }
  const storage = new PostgresStorage({ url: store.url, table: store.table });
  return { storage, close: async () => await storage[Symbol.asyncDispose]() };
}

/** The answer that calls the tool of {@link approvalToolbox}. */
export const CHARGE = {
  content: 'Charging.',
  toolCalls: [{ id: 'call-1', name: 'charge-card', arguments: { cents: 500 } }],
};

/** One tool, every call of which waits for a person's approval. */
export function approvalToolbox(): Toolbox {
  return createToolbox(
    [
      createTool({
        name: 'charge-card',
        version: '1.0.0',
        description: 'Charge a payment card',
        input: z.object({ cents: z.number() }),
        execute: async ({ cents }) => ({ charged: cents }),
      }),
    ],
    {
      approvalSecret: 'ended-run-secret',
      policy: {
        beforeExecute: () => ({
          allow: false,
          status: 'needs_approval',
          reason: 'Operator approval required',
          action: { message: 'Approve charge' },
        }),
      },
    },
  ) as unknown as Toolbox;
}

/** An input guardrail that replaces `secret` in a prompt with `[redacted]`. */
export function redacting(secret: string): GuardrailsOptions {
  const detect = (input: unknown) =>
    typeof input === 'string' && input.includes(secret)
      ? {
          triggered: true,
          confidence: 1,
          category: 'pii' as const,
          sanitized: input.replaceAll(secret, '[redacted]'),
        }
      : { triggered: false, confidence: 0, category: 'pii' as const };
  return { input: { action: 'sanitize', detectors: [{ name: 'secret', detect }] } };
}

/** Opens a host on `store`, whose model answers each turn with the next of `answers`. */
export async function openEndedRunHost(
  store: EndedRunStore,
  answers: readonly (string | typeof CHARGE)[],
  guardrails?: GuardrailsOptions,
) {
  const { storage, close } = openStorage(store);
  const seam = seamStorage(storage);
  let asked = deferred();
  let answer = deferred();
  const requests: unknown[][] = [];
  const bureau = await createBureau<AgentDefinitions>({
    id: 'ended-run',
    agents: {
      default: createAgent({
        generate: async ({ conversation }) => {
          requests.push(conversation.getMessages().map((message) => message.content));
          const next = answers[requests.length - 1];
          if (next === undefined) throw new Error('The model was asked once too often.');
          asked.resolve();
          await answer.promise;
          return typeof next === 'string' ? { content: next, toolCalls: [] } : next;
        },
        toolbox: approvalToolbox(),
        stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
        ...(guardrails === undefined ? {} : { guardrails }),
      }),
    },
    storage: seam.storage,
    assets: { storage: createMemoryAssetStorage() },
    durable: true,
  });
  const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });

  /** Sends the opening message and `message`, as the chat page does, and answers with the events. */
  const start = async (
    runId: string,
    message?: { readonly id: string; readonly role: 'user'; readonly content: string },
  ): Promise<Response> =>
    handler(
      new Request('http://localhost/ag-ui/agents/default/run', {
        method: 'POST',
        headers: { Accept: 'text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          threadId: THREAD,
          runId,
          messages: [OPENING, ...(message === undefined ? [] : [message])],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        }),
      }),
    );

  return {
    bureau,
    /** What the model was asked, turn by turn. */
    requests,
    start,
    /** Lets the model answer. */
    answer: () => answer.resolve(),
    /** Has the model wait for {@link answer} again; `asked` resolves once it is asked. */
    pauseModel() {
      asked = deferred();
      answer = deferred();
      return { asked: asked.promise };
    },
    /** The texts of the chat's rows, in order. */
    async rows() {
      const session = await bureau.contexts.get(THREAD);
      const { ids, messages } = session!.conversationHistory;
      return ids.map((id) => messages[id]!.content);
    },
    /** The chat's rows, in order. */
    async history() {
      const session = await bureau.contexts.get(THREAD);
      const { ids, messages } = session!.conversationHistory;
      return ids.map((id) => messages[id]!);
    },
    async metadata() {
      const session = await bureau.contexts.get(THREAD);
      return session!.metadata;
    },
    async lastRunId() {
      const session = await bureau.contexts.get(THREAD);
      return session!.metadata['lastRunId'] as string;
    },
    /** Holds this host's next read of the transcript of `runId`. */
    holdTranscriptRead: (runId: string) =>
      seam.holdRead((key) => key === `durable-run:${runId}:transcript`),
    /** Holds this host's next save of a run's end. */
    holdSave: () => seam.holdWrite(savesSessionAs('completed')),
    /** Starts a run on the chat past what it waits on, which a start from the chat page may not. */
    startTask: (message: string) =>
      bureau.tasks.start('default', message, { contextId: THREAD, principal: 'anonymous:local' }),
    /** Runs the opening message to its end, and resolves with the save of that end held. */
    async askWithSaveHeld() {
      const save = seam.holdWrite(savesSessionAs('completed'));
      answer.resolve();
      const response = await start('client-run-1');
      await save.reached;
      await response.body?.cancel();
      return save;
    },
    /**
     * Runs the opening message and the follow-up to the end, and resolves with the save of the
     * run's end held: its workflow has settled, and the chat has neither the follow-up nor a reply.
     */
    async endWithSaveHeld() {
      const save = seam.holdWrite(savesSessionAs('completed'));
      const response = await start('client-run-1');
      await asked.promise;
      const admitted = await bureau.contexts.input(THREAD, {
        id: FOLLOW_UP.id,
        principal: 'anonymous:local',
        deliveryMode: 'steer',
        payload: FOLLOW_UP.content,
      });
      if (admitted.outcome !== 'admitted') throw new Error(`The follow-up: ${admitted.outcome}`);
      answer.resolve();
      await save.reached;
      await response.body?.cancel();
      return save;
    },
    async close() {
      await bureau.dispose();
      await close();
    },
  };
}
