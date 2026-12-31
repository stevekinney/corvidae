import {
  type AgentSession,
  createAgentSession,
  type JSONValue,
  type RunState,
  type SessionStore,
} from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';
import { Conversation, createConversationHistory } from 'conversationalist';

import { createSessionPersistence } from './bureau-session-persistence';

describe('createSessionPersistence', () => {
  it('matches native object-spread semantics for malformed incoming strings and arrays', async () => {
    let storedSession: AgentSession | undefined = createAgentSession({
      id: 'session-merge',
      agentName: 'default',
      conversationHistory: createConversationHistory({ id: 'session-merge' }),
      metadata: {
        lastRequestAuthorities: { existing: 'keep' },
        lastRunOwningPrincipals: { existing: 'keep' },
      },
    });
    const sessionStore: Pick<SessionStore, 'load' | 'update'> = {
      load: async () => storedSession,
      update: async (_id, updater) => {
        storedSession = (await updater(storedSession)) ?? undefined;
        return storedSession;
      },
    };
    const persistence = createSessionPersistence({
      sessionStore,
      orphanedRunIds: new Set(),
      store: { getRun: () => undefined },
      retryDelayMilliseconds: 1,
      sleep: async () => {},
      diagnose: () => {},
      serializeError: String,
    });
    const incomingOwners: JSONValue[] = [];
    incomingOwners[2] = 'sparse';
    Object.defineProperty(incomingOwners, 'extra', { value: 'extra', enumerable: true });
    const conversation = new Conversation(createConversationHistory({ id: 'session-merge' }));

    await persistence.saveSession('session-merge', conversation, {
      lastRequestAuthorities: '😀',
      lastRunOwningPrincipals: incomingOwners,
    });

    expect(storedSession?.metadata['lastRequestAuthorities']).toEqual(
      Object.assign({}, { existing: 'keep' }, '😀'),
    );
    expect(storedSession?.metadata['lastRunOwningPrincipals']).toEqual(
      Object.assign({}, { existing: 'keep' }, incomingOwners),
    );
  });

  it('saves only to the expected incarnation, never recreating a deleted session', async () => {
    let storedSession: AgentSession | undefined;
    const sessionStore: Pick<SessionStore, 'load' | 'update'> = {
      load: async () => storedSession,
      update: async (_id, updater) => {
        // `undefined` leaves the session unchanged, as `SessionStore.update` documents.
        storedSession = (await updater(storedSession)) ?? storedSession;
        return storedSession;
      },
    };
    const persistence = createSessionPersistence({
      sessionStore,
      orphanedRunIds: new Set(),
      store: { getRun: () => undefined },
      retryDelayMilliseconds: 1,
      sleep: async () => {},
      diagnose: () => {},
      serializeError: String,
    });
    const conversation = new Conversation(createConversationHistory({ id: 'session-fenced' }));
    const save = (expectedIncarnation: string) =>
      persistence.saveSession(
        'session-fenced',
        conversation,
        { lastRunId: 'run-1', lastRunStatus: 'completed' },
        undefined,
        undefined,
        expectedIncarnation,
      );

    // Deleted in another process: the run's terminal save must not recreate it.
    await save('incarnation-1');
    expect(storedSession).toBeUndefined();

    // Recreated under a new incarnation: the old run's save must not touch it.
    storedSession = {
      ...createAgentSession({
        id: 'session-fenced',
        agentName: 'default',
        conversationHistory: createConversationHistory({ id: 'session-fenced' }),
      }),
      incarnation: 'incarnation-2',
    };
    await save('incarnation-1');
    expect(storedSession.metadata['lastRunStatus']).toBeUndefined();

    await save('incarnation-2');
    expect(storedSession.metadata['lastRunStatus']).toBe('completed');
  });

  it('keeps an ended run’s approvals its steps ask for, and drops one no step does', async () => {
    let storedSession: AgentSession | undefined = createAgentSession({
      id: 'session-asked',
      agentName: 'default',
      conversationHistory: createConversationHistory({ id: 'session-asked' }),
      metadata: {
        lastRunId: 'run-1',
        lastRunStatus: 'running',
        lastRequestAuthorities: { 'run-1': 'authority' },
        pendingApprovalOverrides: {
          'approval:run-1:asked': {},
          'approval:run-1:abandoned': {},
          'approval:run-2:other': {},
        },
      },
    });
    const results = [{ outcome: 'action_required', pendingApproval: { callId: 'asked' } }];
    const persistence = createSessionPersistence({
      sessionStore: {
        load: async () => storedSession,
        update: async (_id, updater) => {
          storedSession = (await updater(storedSession)) ?? storedSession;
          return storedSession;
        },
      },
      orphanedRunIds: new Set(),
      store: { getRun: () => ({ steps: [{ results }] }) as unknown as RunState },
      retryDelayMilliseconds: 1,
      sleep: async () => {},
      diagnose: () => {},
      serializeError: String,
    });

    await persistence.saveSession(
      'session-asked',
      new Conversation(createConversationHistory({ id: 'session-asked' })),
      { lastRunId: 'run-1', lastRunStatus: 'completed' },
    );

    expect(storedSession?.metadata).toMatchObject({
      lastRequestAuthorities: { 'run-1': 'authority' },
    });
    expect(storedSession?.metadata['pendingApprovalOverrides']).toEqual({
      'approval:run-1:asked': {},
      'approval:run-2:other': {},
    });
  });

  for (const [when, lastRunId] of [
    ['this run’s end', 'run-1'],
    ['a newer run', 'run-2'],
  ] as const) {
    it(`keeps the run’s rows in a session that holds ${when}, and saves its edit of an earlier one`, async () => {
      const row = (id: string, position: number, content: string) => ({
        id,
        position,
        content,
        role: 'assistant' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        metadata: {},
        hidden: false,
      });
      const history = (...rows: ReturnType<typeof row>[]) => ({
        ...createConversationHistory({ id: 'session-late' }),
        ids: rows.map(({ id }) => id),
        messages: Object.fromEntries(rows.map((entry) => [entry.id, entry])),
      });
      let storedSession: AgentSession | undefined = createAgentSession({
        id: 'session-late',
        agentName: 'default',
        conversationHistory: history(
          row('opening', 0, 'secret'),
          row('question', 1, 'charged'),
          row('newer', 2, 'later'),
        ),
        metadata: { lastRunId, lastRunStatus: 'completed' },
      });
      const persistence = createSessionPersistence({
        sessionStore: {
          load: async () => storedSession,
          update: async (_id, updater) => {
            storedSession = (await updater(storedSession)) ?? storedSession;
            return storedSession;
          },
        },
        orphanedRunIds: new Set(),
        store: { getRun: () => undefined },
        retryDelayMilliseconds: 1,
        sleep: async () => {},
        diagnose: () => {},
        serializeError: String,
      });

      await persistence.saveSession(
        'session-late',
        new Conversation(
          history(
            row('opening', 0, 'redacted'),
            row('question', 1, 'waits'),
            row('reply', 2, 'said'),
          ),
        ),
        { lastRunId: 'run-1', lastRunStatus: 'completed' },
        undefined,
        history(row('opening', 0, 'secret')),
        undefined,
        'run-1',
      );

      const { ids, messages } = storedSession.conversationHistory;
      expect(ids.map((id) => messages[id]?.content)).toEqual([
        'redacted',
        'charged',
        'later',
        'said',
      ]);
    });
  }
});
