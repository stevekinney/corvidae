/**
 * What happened in a run, in order (`run-happened.ts`): the start with what set it going, each tool
 * call with its offset and how long it ran, the question or approval the run waits on, and what is
 * still to come (rows 55s, 06b and 06f).
 */
import { describe, expect, test } from 'bun:test';

import { happenedOfRun } from './run-happened.ts';

const ZONE = 'America/Chicago';
const STARTED = Date.parse('2026-11-02T10:42:11-06:00');

/** The thread of the sample world's refund run: a message, then a lookup that ran 0.4 s. */
const THREAD_WITH_LOOKUP: readonly unknown[] = [
  {
    id: 'user-1',
    role: 'user',
    content: 'Please refund order 4471.',
    createdAt: '2026-11-02T10:41:00-06:00',
  },
  {
    id: 'run-1:step:0',
    role: 'assistant',
    createdAt: '2026-11-02T10:42:14-06:00',
    toolCalls: [
      { id: 'call-1', function: { name: 'lookup-order', arguments: '{"order":"4471"}' } },
    ],
  },
  {
    id: 'run-1:step:0:result:call-1',
    role: 'tool',
    toolCallId: 'call-1',
    createdAt: '2026-11-02T10:42:15-06:00',
    metadata: {
      'conversationalist:toolResult': { outcome: 'success', content: 'Order 4471' },
      toolTiming: {
        startedAt: '2026-11-02T10:42:14.000-06:00',
        endedAt: '2026-11-02T10:42:14.400-06:00',
      },
    },
  },
];

const APPROVAL_CALL: readonly unknown[] = [
  {
    id: 'run-1:step:1',
    role: 'assistant',
    createdAt: '2026-11-02T10:42:20-06:00',
    toolCalls: [{ id: 'call-2', function: { name: 'issue-refund', arguments: '{}' } }],
  },
  {
    id: 'run-1:step:1:result:call-2',
    role: 'tool',
    toolCallId: 'call-2',
    metadata: { 'conversationalist:toolResult': { outcome: 'action_required' } },
  },
];

describe('happenedOfRun', () => {
  test('draws recorded generator phases between a schedule start and a successful completion', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [
        {
          id: 'run-1:step:0',
          role: 'assistant',
          metadata: {
            'interborough:runPhases': [
              {
                id: 'gathered',
                title: 'Gathered yesterday’s chats',
                detail: 'Read 0 chats',
                offsetMilliseconds: 4_000,
              },
              {
                id: 'wrote',
                title: 'Wrote the summary',
                detail: 'Summary saved',
                offsetMilliseconds: 11_000,
              },
            ],
          },
        },
      ],
      startedAt: STARTED,
      startedDetail: 'The Daily summary schedule started this run at 4:00 AM (9:00 AM UTC)',
      waiting: null,
      over: true,
      ended: { outcome: 'done', at: STARTED + 14_000 },
      zone: ZONE,
    });
    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Gathered yesterday’s chats',
      'Wrote the summary',
      'Done 10:42\u00a0AM',
    ]);
    expect(entries[0]).toMatchObject({
      detail: 'The Daily summary schedule started this run at 4:00 AM (9:00 AM UTC)',
    });
    expect(entries[1]).toMatchObject({ offsetMilliseconds: 4_000, detail: 'Read 0 chats' });
    expect(entries.at(-1)).toMatchObject({
      offsetMilliseconds: 14_000,
      detail: 'Finished without errors',
    });
  });

  test('does not draw malformed generator phases as completed work', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [
        {
          id: 'run-1:step:0',
          role: 'assistant',
          metadata: {
            'interborough:runPhases': [
              { id: 'gathered', title: 'Gathered yesterday’s chats', offsetMilliseconds: 4_000 },
            ],
          },
        },
      ],
      startedAt: STARTED,
      waiting: null,
      over: true,
      ended: { outcome: 'done', at: STARTED + 12_000 },
      zone: ZONE,
    });
    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Done 10:42\u00a0AM',
    ]);
  });

  test('merges recorded phases and calls by their offsets', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [
        {
          id: 'run-1:step:0',
          role: 'assistant',
          createdAt: '2026-11-02T10:42:14-06:00',
          toolCalls: [
            { id: 'call-1', function: { name: 'lookup-order', arguments: '{"order":"4471"}' } },
          ],
          metadata: {
            'interborough:runPhases': [
              {
                id: 'gathered',
                title: 'Gathered yesterday’s chats',
                detail: 'Read 0 chats',
                offsetMilliseconds: 4_000,
              },
            ],
          },
        },
        THREAD_WITH_LOOKUP[0],
        THREAD_WITH_LOOKUP[2],
      ],
      startedAt: STARTED,
      waiting: null,
      over: true,
      ended: { outcome: 'done', at: STARTED + 12_000 },
      zone: ZONE,
    });
    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Lookup order 4471',
      'Gathered yesterday’s chats',
      'Done 10:42\u00a0AM',
    ]);
  });

  test('gives same-named phases from repeated assistant rows distinct keys', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [
        {
          id: 'run-1:step:0',
          role: 'assistant',
          metadata: {
            'interborough:runPhases': [
              { id: 'progress', title: 'First', detail: 'One', offsetMilliseconds: 1_000 },
              { id: 'progress', title: 'Second', detail: 'Two', offsetMilliseconds: 2_000 },
            ],
          },
        },
        {
          id: 'run-1:step:1',
          role: 'assistant',
          metadata: {
            'interborough:runPhases': [
              { id: 'progress', title: 'Third', detail: 'Three', offsetMilliseconds: 3_000 },
            ],
          },
        },
      ],
      startedAt: STARTED,
      waiting: null,
      over: true,
      ended: { outcome: 'done', at: STARTED + 12_000 },
      zone: ZONE,
    });
    const phaseKeys = entries
      .filter((entry) => entry.key.startsWith('phase:'))
      .map((entry) => entry.key);
    expect(phaseKeys).toEqual([
      'phase:run-1:step:0:progress:0',
      'phase:run-1:step:0:progress:1',
      'phase:run-1:step:1:progress:0',
    ]);
  });

  test('does not place a phase after the terminal event before that event', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [
        {
          id: 'run-1:step:0',
          role: 'assistant',
          metadata: {
            'interborough:runPhases': [
              { id: 'late', title: 'Late phase', detail: 'Too late', offsetMilliseconds: 13_000 },
            ],
          },
        },
      ],
      startedAt: STARTED,
      waiting: null,
      over: true,
      ended: { outcome: 'done', at: STARTED + 12_000 },
      zone: ZONE,
    });
    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Done 10:42\u00a0AM',
    ]);
  });

  test('a run waiting on an approval: the start, the lookup, the ask, and what comes next (55s)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [...THREAD_WITH_LOOKUP, ...APPROVAL_CALL],
      startedAt: STARTED,
      waiting: 'approval',
      over: false,
      zone: ZONE,
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Lookup order 4471',
      'Asked for approval',
      'Next steps',
    ]);
    expect(entries[0]?.detail).toBe('You sent a message in the chat at 10:41\u00a0AM');
    expect(entries[1]).toMatchObject({
      offsetMilliseconds: 3_000,
      detail: 'Lookup order, ran in 400ms',
      state: 'done',
    });
    expect(entries[2]).toMatchObject({
      offsetMilliseconds: 9_000,
      detail: 'Waiting for your approval',
      state: 'current',
    });
    expect(entries[3]).toMatchObject({
      detail: 'Continue once you’ve approved or denied',
      state: 'pending',
    });
  });

  test('a run live with no reply yet ends on a Replied entry that is not run yet (06b)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: THREAD_WITH_LOOKUP,
      startedAt: STARTED,
      waiting: null,
      over: false,
      zone: ZONE,
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Lookup order 4471',
      'Replied',
    ]);
    expect(entries.at(-1)).toMatchObject({ detail: 'Not run yet', state: 'pending' });
  });

  test('a run that is over has nothing still to come', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: THREAD_WITH_LOOKUP,
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Lookup order 4471',
    ]);
  });

  test('a question the thread does not hold is asked all the same, and says what answering does', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [],
      startedAt: STARTED,
      waiting: 'answer',
      over: false,
      zone: ZONE,
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Asked a question',
      'Next steps',
    ]);
    expect(entries[0]?.detail).toBeUndefined();
    expect(entries[1]?.detail).toBe('Waiting for your answer');
    expect(entries[2]?.detail).toBe('Continue once you’ve answered');
  });

  test('an approval whose call is not in the thread is still asked, once', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [],
      startedAt: STARTED,
      waiting: 'approval',
      over: false,
      zone: ZONE,
    });

    expect(entries.filter((entry) => entry.title === 'Asked for approval')).toHaveLength(1);
  });

  test('rows of another run are not this run’s calls, and a time before the start has no offset', () => {
    const entries = happenedOfRun({
      runId: 'run-2',
      messages: THREAD_WITH_LOOKUP,
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
    });
    expect(entries.map((entry) => entry.title)).toEqual(['Started 10:42:11\u00a0AM']);

    const early = happenedOfRun({
      runId: 'run-1',
      messages: THREAD_WITH_LOOKUP,
      startedAt: Date.parse('2026-11-02T10:43:00-06:00'),
      waiting: null,
      over: true,
      zone: ZONE,
    });
    expect(early[1]?.offsetMilliseconds).toBeUndefined();
  });

  test('a run that is over ends on how it ended and when, so a canceled run does not stop at Started', () => {
    const base = {
      runId: 'run-1',
      messages: [],
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
    } as const;
    const canceled = happenedOfRun({
      ...base,
      ended: { outcome: 'canceled', at: STARTED + 72_000 },
    });
    expect(canceled.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Canceled 10:43\u00a0AM',
    ]);
    expect(canceled.at(-1)).toMatchObject({ offsetMilliseconds: 72_000, state: 'done' });
    expect(
      happenedOfRun({ ...base, ended: { outcome: 'done', at: STARTED + 1_000 } }).at(-1)?.title,
    ).toBe('Done 10:42\u00a0AM');
    expect(
      happenedOfRun({ ...base, ended: { outcome: 'failed', at: STARTED + 1_000 } }).at(-1)?.title,
    ).toBe('Failed 10:42\u00a0AM');
    // A run still going has no end to show.
    expect(
      happenedOfRun({ ...base, over: false, ended: { outcome: 'done', at: STARTED } }).map(
        (entry) => entry.key,
      ),
    ).not.toContain('ended');
  });

  test('a canceled run keeps recorded calls in order and does not invent activity when its thread is empty', () => {
    const canceledAt = STARTED + 72_000;
    const recorded = happenedOfRun({
      runId: 'run-1',
      messages: THREAD_WITH_LOOKUP,
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'canceled', at: canceledAt },
    });
    expect(recorded.map((entry) => entry.key)).toEqual(['started', 'call:call-1', 'ended']);
    expect(recorded[1]).toMatchObject({ title: 'Lookup order 4471', offsetMilliseconds: 3_000 });

    const empty = happenedOfRun({
      runId: 'run-1',
      messages: [],
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'canceled', at: canceledAt },
    });
    expect(empty.map((entry) => entry.key)).toEqual(['started', 'ended']);
  });

  const REPLY_ROW = {
    id: 'run-1:step:9',
    role: 'assistant',
    content: 'Order 4471 is shipped.',
    createdAt: '2026-11-02T10:42:19-06:00',
  };

  test('a finished run that replied says so before Done, and one that did not has no Replied (54h, 56o)', () => {
    const base = {
      runId: 'run-1',
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'done', at: STARTED + 23_000 },
    } as const;
    const replied = happenedOfRun({ ...base, messages: [...THREAD_WITH_LOOKUP, REPLY_ROW] });

    expect(replied.map((entry) => entry.key)).toEqual([
      'started',
      'call:call-1',
      'replied',
      'ended',
    ]);
    expect(replied[2]).toMatchObject({
      title: 'Replied',
      offsetMilliseconds: 8_000,
      detail: 'Reply delivered to the chat',
      state: 'done',
    });
    expect(replied.at(-1)).toMatchObject({ detail: 'Finished without errors' });

    // A chat that ends on the tool outcome has no closing reply.
    const silent = happenedOfRun({ ...base, messages: THREAD_WITH_LOOKUP });
    expect(silent.map((entry) => entry.key)).not.toContain('replied');
  });

  test('Done says one tool call failed when a call of the run failed (56o)', () => {
    const failedThread: readonly unknown[] = [
      THREAD_WITH_LOOKUP[0],
      THREAD_WITH_LOOKUP[1],
      {
        id: 'run-1:step:0:result:call-1',
        role: 'tool',
        toolCallId: 'call-1',
        metadata: {
          'conversationalist:toolResult': { outcome: 'error', error: { message: 'No such order' } },
        },
      },
      REPLY_ROW,
    ];
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: failedThread,
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'done', at: STARTED + 9_000 },
    });

    expect(entries.at(-1)).toMatchObject({
      title: 'Done 10:42\u00a0AM',
      detail: 'Finished; one tool call failed',
    });
  });

  const DECISION_THREAD = (decision: Record<string, unknown>, outcome: string): unknown[] => [
    {
      id: 'run-1:step:1',
      role: 'assistant',
      createdAt: '2026-11-02T10:42:20-06:00',
      toolCalls: [{ id: 'call-2', function: { name: 'issue-refund', arguments: '{}' } }],
    },
    {
      id: 'run-1:step:1:result:call-2',
      role: 'tool',
      toolCallId: 'call-2',
      metadata: {
        'conversationalist:toolResult': { outcome, content: 'Refunded' },
        approvalDecision: {
          decidedBy: 'anonymous:local',
          decidedAt: '2026-11-02T10:44:00-06:00',
          asked: 'Refund order 4473 for $12.00?',
          ...decision,
        },
      },
    },
  ];

  test('a denied refund shows the ask, who denied it and the note, and ends on Done, refund not issued (56q, 54k)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: DECISION_THREAD(
        { decision: 'deny', reason: 'The customer already got a replacement.' },
        'error',
      ),
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'done', at: STARTED + 62_000 },
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Asked for approval',
      'Denied',
      'Done, refund not issued',
    ]);
    expect(entries[1]).toMatchObject({ detail: 'Refund order 4473 for $12.00?' });
    expect(entries[2]).toMatchObject({
      offsetMilliseconds: 109_000,
      detail: 'Denied by you at 10:44\u00a0AM. Your note: The customer already got a replacement.',
    });
    // The run ended before the decision was recorded, and Done never comes before it.
    expect(entries.at(-1)).toMatchObject({
      offsetMilliseconds: 109_000,
      detail: 'The run finished without issuing the refund',
    });
  });

  test('an approval decided in Reviews adds who approved it, where and when, beside the call (56f)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: DECISION_THREAD({ decision: 'approve', decisionSurface: 'reviews' }, 'success'),
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'done', at: STARTED + 120_000 },
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Asked for approval',
      'Issue refund',
      'Approved',
      'Done 10:44\u00a0AM',
    ]);
    expect(entries[3]?.detail).toBe('Approved by you in Reviews at 10:44\u00a0AM');
  });

  // Approving a call starts a continuation run, which records the call's outcome under its own
  // identifier (row 56l). The run that asked shows Asked, Approved and the call before Done, in
  // time order; the continuation's own page does not show the call again.
  const CONTINUED_THREAD: unknown[] = [
    { id: 'u', role: 'user', createdAt: '2026-11-02T10:30:00-06:00' },
    {
      id: 'run-1:step:0',
      role: 'assistant',
      createdAt: '2026-11-02T10:30:03-06:00',
      toolCalls: [{ id: 'call-1', function: { name: 'lookup-order', arguments: '{}' } }],
    },
    {
      id: 'run-1:step:0:result:call-1',
      role: 'tool',
      toolCallId: 'call-1',
      metadata: { 'conversationalist:toolResult': { outcome: 'success', content: 'Found it' } },
    },
    {
      id: 'run-1:step:1',
      role: 'assistant',
      createdAt: '2026-11-02T10:30:09-06:00',
      toolCalls: [{ id: 'call-2', function: { name: 'issue-refund', arguments: '{}' } }],
    },
    {
      id: 'run-2:step:0:result:call-2',
      role: 'tool',
      toolCallId: 'call-2',
      metadata: {
        'conversationalist:toolResult': { outcome: 'success', content: 'Refunded $18.50' },
        toolTiming: {
          startedAt: '2026-11-02T10:33:03-06:00',
          endedAt: '2026-11-02T10:33:04-06:00',
        },
        approvalDecision: {
          decision: 'approve',
          decidedBy: 'anonymous:local',
          decidedAt: '2026-11-02T10:33:00-06:00',
          asked: 'Issue refund for $18.50 asked first',
        },
      },
    },
  ];

  test('a continuation run’s Approved and called tool join the asking run before Done (56l)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: CONTINUED_THREAD,
      startedAt: Date.parse('2026-11-02T10:30:00-06:00'),
      waiting: null,
      over: true,
      zone: ZONE,
      // The run's own last update came before the approval was recorded.
      ended: { outcome: 'done', at: Date.parse('2026-11-02T10:30:12-06:00') },
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:30:00\u00a0AM',
      'Lookup order',
      'Asked for approval',
      'Approved',
      'Issue refund',
      'Done 10:33\u00a0AM',
    ]);
    expect(entries.map((entry) => entry.offsetMilliseconds)).toEqual([
      undefined,
      3_000,
      9_000,
      180_000,
      183_000,
      183_000,
    ]);
    expect(entries[2]?.detail).toBe('Issue refund for $18.50 asked first');
    expect(entries[3]?.detail).toBe('Approved by you at 10:33\u00a0AM');
    expect(entries[4]?.detail).toContain('Refunded $18.50');
  });

  test('the continuation run’s own page does not show the call again (56l)', () => {
    const entries = happenedOfRun({
      runId: 'run-2',
      messages: CONTINUED_THREAD,
      startedAt: Date.parse('2026-11-02T10:33:00-06:00'),
      waiting: null,
      over: false,
      zone: ZONE,
    });

    expect(entries.map((entry) => entry.title)).toEqual(['Started 10:33:00\u00a0AM', 'Replied']);
  });

  test('an attempt whose result is being checked ends on the check, not on Done (56j)', () => {
    const entries = happenedOfRun({
      runId: 'run-1',
      messages: [],
      startedAt: STARTED,
      waiting: null,
      over: true,
      zone: ZONE,
      ended: { outcome: 'done', at: STARTED + 72_000 },
      checking: { goal: 'Summarize open refunds', attempt: 2 },
    });

    expect(entries.map((entry) => entry.title)).toEqual([
      'Started 10:42:11\u00a0AM',
      'Checking the result now',
    ]);
    expect(entries[0]?.detail).toBe('Goal Summarize open refunds began attempt 2');
    expect(entries[1]).toMatchObject({ state: 'current' });
  });
});
