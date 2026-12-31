/**
 * COR-3683 — one host of the chat that `ended-run-crash-recovery.slow.test.ts` starts runs on,
 * over SQLite or PostgreSQL. The test opens hosts with it, and so does the child that dies between
 * a run's last commit and the save of its rows.
 */
import { stopWhen, createAgent } from '@lostgradient/operative';
import type { Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { createToolbox } from 'armorer';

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

/** Opens a host on `store`, whose model answers each turn with the next of `answers`. */
export async function openEndedRunHost(store: EndedRunStore, answers: readonly string[]) {
  const { storage, close } = openStorage(store);
  const seam = seamStorage(storage);
  const asked = deferred();
  const answer = deferred();
  const requests: unknown[][] = [];
  const bureau = await createBureau<AgentDefinitions>({
    id: 'ended-run',
    agents: {
      default: createAgent({
        generate: async ({ conversation }) => {
          requests.push(conversation.getMessages().map((message) => message.content));
          const content = answers[requests.length - 1];
          if (content === undefined) throw new Error('The model was asked once too often.');
          asked.resolve();
          await answer.promise;
          return { content, toolCalls: [] };
        },
        toolbox: createToolbox([]),
        stopWhen: stopWhen.noToolCalls(),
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
    /** The texts of the chat's rows, in order. */
    async rows() {
      const session = await bureau.contexts.get(THREAD);
      const { ids, messages } = session!.conversationHistory;
      return ids.map((id) => messages[id]!.content);
    },
    async lastRunId() {
      const session = await bureau.contexts.get(THREAD);
      return session!.metadata['lastRunId'] as string;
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
