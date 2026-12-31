/**
 * COR-3680: a boot records the end of a run whose session still says it is running, when the engine
 * says it ended while it waited on an approval.
 */
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import {
  createAgentSession,
  createCheckpointStore,
  createSessionStore,
  type SessionSummary,
} from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import type { RegistryAgnosticEngine } from '@lostgradient/weft';
import { describe, expect, it } from 'bun:test';
import { Conversation, createConversationHistory } from 'conversationalist';

import { endedReviewSessionOrListed } from './reserved-review-recovery';

const ASKED = 'approval:run-1:asked';
const ABANDONED = 'approval:run-1:abandoned';

/** A session waiting on `run-1`, whose checkpoint holds the step that asked, and its engine's word. */
async function stopped({
  status,
  ...result
}: {
  status: string;
  finishReason?: string;
  errorMessage?: string;
}) {
  const runtime = createManualRuntimeServices();
  const store = textValueStore(new MemoryStorage());
  const sessions = createSessionStore(store, { runtime });
  const checkpoints = createCheckpointStore(store);
  await sessions.save(
    createAgentSession({
      id: 'session-1',
      agentName: 'payer',
      conversationHistory: createConversationHistory({ id: 'session-1' }),
      metadata: {
        lastRunId: 'run-1',
        lastRunStatus: 'running',
        pendingApprovalOverrides: { [ASKED]: {}, [ABANDONED]: {} },
      },
      runtime,
    }),
  );
  const conversation = new Conversation(undefined, { runtime });
  conversation.appendAssistantMessage('One charge to approve.');
  await checkpoints.saveConversation('run-1', conversation.snapshot());
  await checkpoints.saveStep('run-1', {
    schemaVersion: 2,
    step: 0,
    content: '',
    parts: [],
    toolCalls: [],
    results: [
      {
        callId: 'asked',
        toolCallId: 'asked',
        toolName: 'charge',
        outcome: 'action_required',
        content: '',
        pendingApproval: { callId: 'asked' },
      } as never,
    ],
    final: true,
  });
  const engine = {
    get: async () => ({
      status,
      type: 'agentRun',
      input: { runId: 'run-1', sessionId: 'session-1' },
      result,
    }),
  } as unknown as RegistryAgnosticEngine;
  const [listed] = await sessions.list();
  const reported: string[] = [];
  const read = (session: SessionSummary = listed!) =>
    endedReviewSessionOrListed(session, {
      sessions,
      engine,
      checkpoints,
      runtime,
      diagnose: ({ message }) => reported.push(message),
    });
  const transcript = conversation.current;
  return { runtime, store, sessions, transcript, listed: listed!, read, reported };
}

describe('endedReviewSessionOrListed (COR-3680)', () => {
  it('records the end with the transcript and the approvals a step asks for, at the time they were asked', async () => {
    const { runtime, sessions, listed, read } = await stopped({
      status: 'completed',
      finishReason: 'stop-condition',
    });
    await runtime.advance(60_000);

    const session = await read();

    expect(session.metadata).toMatchObject({
      lastRunStatus: 'completed',
      lastFinishReason: 'stop-condition',
      pendingApprovalOverrides: { [ASKED]: {} },
    });
    expect(session.metadata['pendingApprovalOverrides']).not.toHaveProperty(ABANDONED);
    expect(session.updatedAt).toBe(listed.updatedAt);
    const stored = await sessions.load('session-1');
    expect(stored?.conversationHistory.ids).toHaveLength(1);
  });

  it('records a run that ended on a failure as one, with its error', async () => {
    const { read } = await stopped({
      status: 'completed',
      finishReason: 'error',
      errorMessage: 'The provider refused the call.',
    });
    const session = await read();
    expect(session.metadata).toMatchObject({
      lastRunStatus: 'error',
      lastError: 'The provider refused the call.',
    });
  });

  it('saves what the run changed in a row the session has, once and in its place', async () => {
    const { sessions, transcript, read } = await stopped({ status: 'completed' });
    const [id] = transcript.ids;
    const row = transcript.messages[id!]!;
    await sessions.update('session-1', (session) => ({
      ...session!,
      conversationHistory: {
        ...session!.conversationHistory,
        ids: [id!, 'later'],
        messages: {
          [id!]: { ...row, content: 'Not redacted.' },
          later: { ...row, id: 'later', position: 1, content: 'Later.' },
        },
      },
    }));

    await read();

    const stored = await sessions.load('session-1');
    expect(stored?.metadata['lastRunStatus']).toBe('completed');
    const { ids, messages } = stored!.conversationHistory;
    expect(ids.map((key) => messages[key]?.content)).toEqual(['One charge to approve.', 'Later.']);
  });

  it('keeps the answer the session has to a question that is open in the transcript', async () => {
    const { store, sessions, runtime, read } = await stopped({ status: 'completed' });
    const conversation = new Conversation(undefined, { runtime });
    conversation.appendToolCall({ id: 'earlier', name: 'charge', arguments: {} });
    conversation.appendToolResult({
      callId: 'earlier',
      outcome: 'action_required',
      content: 'Waits.',
    });
    await createCheckpointStore(store).saveConversation('run-1', conversation.snapshot());
    const { ids, messages } = conversation.current;
    const answer = messages[ids.at(-1)!]!;
    const toolResult = { callId: 'earlier', outcome: 'success' as const, content: 'Charged.' };
    await sessions.update('session-1', (session) => ({
      ...session!,
      conversationHistory: {
        ...session!.conversationHistory,
        ids,
        messages: { ...messages, [answer.id]: { ...answer, toolResult } },
      },
    }));

    await read();

    const stored = await sessions.load('session-1');
    expect(stored?.metadata['lastRunStatus']).toBe('completed');
    expect(stored?.conversationHistory.ids).toEqual([...ids]);
    expect(stored?.conversationHistory.messages[answer.id]?.toolResult?.outcome).toBe('success');
  });

  it('leaves a run that is still going to the host that has it', async () => {
    const { listed, read } = await stopped({ status: 'running' });
    expect(await read()).toBe(listed);
  });

  it('takes the end the closing host saved since the session was listed', async () => {
    const { sessions, read } = await stopped({ status: 'completed' });
    await sessions.update('session-1', (session) => ({
      ...session!,
      metadata: { ...session!.metadata, lastRunStatus: 'completed', savedBy: 'closing host' },
    }));
    const session = await read();
    expect(session.metadata['savedBy']).toBe('closing host');
  });

  it('reports a checkpoint it cannot read, and leaves the session as it was listed', async () => {
    const { store, listed, read, reported } = await stopped({ status: 'completed' });
    const keys = await store.list('durable-run:');
    await store.set(
      keys.find((key) => key.endsWith(':transcript'))!,
      '{',
    );

    expect(await read()).toBe(listed);
    expect(reported).toEqual([expect.stringContaining('session-1')]);
  });
});
