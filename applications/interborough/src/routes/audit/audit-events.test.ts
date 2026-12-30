import { describe, expect, test } from 'bun:test';

import type { AuditRecord } from '~/src/lib/bureau-audit.ts';
import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import {
  actorChoicesOf,
  amountOf,
  callLabelOf,
  dayGroupOf,
  describeRecord,
  describeRecords,
  lookupRequestsFor,
  narrowEvents,
  NO_LOOKUPS,
  pastTense,
  recordKey,
  reviewIdOf,
  summaryOf,
  whenOf,
  type AuditLookups,
} from './audit-events.ts';
import { changedWords, detailOf } from './audit-facts.ts';
import { createAuditPeople } from './audit-people.ts';

const at = (iso: string) => Date.parse(iso);

function record(overrides: Partial<AuditRecord> & { type: string }): AuditRecord {
  return {
    sequence: 1,
    timestamp: '2026-11-02T16:45:00.000Z',
    resource: 'run-1',
    principal: 'anonymous:local',
    detail: null,
    ...overrides,
  };
}

const REVIEW = {
  source: 'bureau',
  kind: 'tool-approval',
  id: 'approval:run-1:c1',
  runId: 'run-1',
  requestedAt: 0,
  ageMilliseconds: 0,
  status: 'pending',
  sessionId: 'chat-1',
  round: 1,
  approval: {
    callId: 'c1',
    toolName: 'issue-refund',
    arguments: { orderId: '4471', cents: 4200 },
    action: {
      type: 'approval',
      message: 'Refund order 4471 for $42.00?',
      risk: 'high',
      operation: { kind: 'tool' },
    },
  },
} as unknown as BureauToolApproval;

const LOOKUPS: AuditLookups = {
  ...NO_LOOKUPS,
  chatTitles: new Map([['chat-1', 'Please refund order 4471, it arrived damaged.']]),
  reviews: new Map([['approval:run-1:c1', REVIEW]]),
  tools: new Map([['issue-refund', { title: 'Issue refund', tier: 'dangerous' }]]),
  scheduleNames: new Map([['s-1', 'Daily summary']]),
  memories: new Map([['m-1', 'prefers long summaries']]),
  agentName: (name) => (name === 'tool-runner' ? 'Tool runner' : name),
};

describe('which records are events', () => {
  test('a run’s steps, a tool that ran without asking, and an unknown type are not', () => {
    for (const type of [
      'step.completed',
      'tool.started',
      'run.cleanup-settled',
      'run.completed',
      'who.knows',
    ]) {
      expect(describeRecord(record({ type }), LOOKUPS), type).toBeUndefined();
    }
    const ungated = record({
      type: 'tool.settled',
      principal: null,
      detail: { status: 'success', toolName: 'lookup-order' },
    });
    expect(describeRecord(ungated, LOOKUPS)).toBeUndefined();
  });
});

describe('who did it', () => {
  test('a person at this host is You, a service is Interborough, and an agent is named', () => {
    expect(
      describeRecord(record({ type: 'run.started', detail: { agentName: 'tool-runner' } }), LOOKUPS)
        ?.actor,
    ).toEqual({ kind: 'you', name: 'You' });
    expect(
      describeRecord(record({ type: 'host.started', principal: 'system:host' }), LOOKUPS)?.actor,
    ).toEqual({ kind: 'host', name: 'Interborough' });
    const asked = record({
      type: 'tool.settled',
      principal: null,
      detail: {
        agentName: 'tool-runner',
        status: 'paused',
        toolName: 'issue-refund',
        toolCallId: 'c1',
      },
    });
    expect(describeRecord(asked, LOOKUPS)?.actor).toEqual({ kind: 'agent', name: 'Tool runner' });
    // The run's own id is the principal of a memory an agent wrote; the agent is who did it.
    const corrected = record({
      type: 'memory.corrected',
      principal: 'run-1',
      detail: { agentName: 'tool-runner', writer: 'agent', memoryId: 'm-1' },
    });
    expect(describeRecord(corrected, LOOKUPS)?.actor.name).toBe('Tool runner');
    // No actor and no agent: the host noticed it.
    expect(
      describeRecord(
        record({
          type: 'schedule.created',
          principal: null,
          resource: 'schedule:s-1',
          detail: { scheduleId: 's-1' },
        }),
        LOOKUPS,
      )?.actor.kind,
    ).toBe('host');
  });
});

describe('what was done, in words', () => {
  test('words a tool call that asked in the tool’s own sentence, without its amount', () => {
    const asked = record({
      type: 'tool.settled',
      principal: null,
      detail: {
        agentName: 'tool-runner',
        status: 'paused',
        toolName: 'issue-refund',
        toolCallId: 'c1',
      },
    });
    const event = describeRecord(asked, LOOKUPS);
    expect(event?.action).toBe('Asked to refund order 4471');
    expect(event?.target).toBe('Issue refund, order 4471');
    expect(event?.title).toBe('Tool runner asked to refund order 4471');
    // Before the review is read, the tool is named instead.
    expect(describeRecord(asked, NO_LOOKUPS)?.action).toBe('Asked to use Issue refund');
  });

  test('words an approval, a run of a call that was approved, and a corrected memory', () => {
    const approved = record({
      type: 'review.tool-approval.approved',
      detail: { toolName: 'issue-refund', callId: 'c1' },
    });
    expect(describeRecord(approved, LOOKUPS)).toMatchObject({
      action: 'Approved a tool call',
      target: 'Issue refund, order 4471',
      title: 'You approved a tool call',
    });
    const ran = record({
      type: 'tool.settled',
      principal: null,
      detail: {
        agentName: 'tool-runner',
        status: 'success',
        toolName: 'issue-refund',
        reviewId: 'approval:run-1:c1',
      },
    });
    expect(describeRecord(ran, LOOKUPS)).toMatchObject({
      action: 'Refunded order 4471',
      target: '$42.00, Issue refund',
    });
    // Without the review to read, the tool is named instead.
    expect(describeRecord(ran, NO_LOOKUPS)?.action).toBe('Ran Issue refund');
    const corrected = record({
      type: 'memory.corrected',
      principal: null,
      detail: { agentName: 'tool-runner', writer: 'agent', memoryId: 'm-1' },
    });
    expect(describeRecord(corrected, LOOKUPS)?.target).toBe('“prefers long summaries”');
  });

  test('words a removed key, missed runs, a server start, an agent edit and a deleted storage key', () => {
    expect(
      describeRecord(
        record({
          type: 'provider.disconnected',
          resource: 'provider:anthropic',
          detail: { provider: 'anthropic' },
        }),
        LOOKUPS,
      ),
    ).toMatchObject({ action: 'Removed the Anthropic key', target: 'Anthropic provider' });
    expect(
      describeRecord(
        record({
          type: 'schedule.missed',
          principal: 'system:scheduler',
          resource: 'schedule:s-1',
          detail: { scheduleId: 's-1', missedCount: 4 },
        }),
        LOOKUPS,
      ),
    ).toMatchObject({ action: 'Noticed 4 missed runs', target: 'Daily summary' });
    expect(
      describeRecord(
        record({
          type: 'schedule.missed',
          principal: 'system:scheduler',
          resource: 'schedule:s-1',
          detail: { scheduleId: 's-1', missedCount: 1 },
        }),
        LOOKUPS,
      )?.action,
    ).toBe('Noticed 1 missed run');
    expect(
      describeRecord(
        record({ type: 'host.started', principal: 'system:host', resource: 'host' }),
        LOOKUPS,
      )?.title,
    ).toBe('Server started');
    expect(
      describeRecord(
        record({ type: 'host.started', principal: 'system:host', resource: 'host' }),
        LOOKUPS,
      )?.target,
    ).toBe('Interborough');
    // A start that recorded its version names it (row 82h).
    expect(
      describeRecord(
        record({
          type: 'host.started',
          principal: 'system:host',
          resource: 'host',
          detail: { version: '2.4.1' },
        }),
        LOOKUPS,
      )?.target,
    ).toBe('Interborough 2.4.1');
    // A deleted chat names itself and its messages when its record kept them (row 82i), and is
    // only "Chat" when it did not.
    expect(
      describeRecord(
        record({
          type: 'session.deleted',
          resource: 'session:s-1',
          detail: { title: 'Scratch test', messageCount: 12 },
        }),
        LOOKUPS,
      ),
    ).toMatchObject({ action: 'Deleted a chat', target: '“Scratch test”, 12 messages' });
    expect(
      describeRecord(
        record({
          type: 'session.deleted',
          resource: 'session:s-1',
          detail: { title: 'Scratch test', messageCount: 1 },
        }),
        LOOKUPS,
      )?.target,
    ).toBe('“Scratch test”, 1 message');
    expect(
      describeRecord(record({ type: 'session.deleted', resource: 'session:s-1' }), LOOKUPS)?.target,
    ).toBe('Chat');
    expect(
      describeRecord(
        record({
          type: 'agent.updated',
          resource: 'agent:tool-runner',
          detail: { revision: 4, previousRevision: 3 },
        }),
        LOOKUPS,
      ),
    ).toMatchObject({ action: 'Edited an agent', target: 'Tool runner, version 3 → 4' });
    expect(
      describeRecord(
        record({
          type: 'storage.key.deleted',
          principal: 'system:host',
          resource: 'storage:workflows/x',
        }),
        LOOKUPS,
      ),
    ).toMatchObject({ action: 'Deleted a storage key', target: 'Storage › workflows/x' });
  });

  test('names the chat only for the newest run of it, because the title is its latest message', () => {
    const older = record({
      type: 'run.started',
      sequence: 1,
      timestamp: '2026-11-02T16:30:00.000Z',
      detail: { agentName: 'tool-runner', sessionId: 'chat-1' },
    });
    const newer = record({
      type: 'run.started',
      sequence: 2,
      timestamp: '2026-11-02T16:42:00.000Z',
      detail: { agentName: 'tool-runner', sessionId: 'chat-1' },
    });
    const events = describeRecords([newer, older], LOOKUPS);
    expect(events.map((event) => event.target)).toEqual([
      'Chat › Please refund order 4471, it arrived damaged.',
      'Tool runner',
    ]);
  });
});

describe('a tool’s sentence in the past', () => {
  test('takes -ed, -d after an e and -ied after a consonant and y, and a few verbs their own form', () => {
    expect(pastTense('Refund order 4472')).toBe('Refunded order 4472');
    expect(pastTense('Delete the draft')).toBe('Deleted the draft');
    expect(pastTense('Notify the customer')).toBe('Notified the customer');
    expect(pastTense('Play a song')).toBe('Played a song');
    expect(pastTense('Send 3 emails')).toBe('Sent 3 emails');
    expect(pastTense('Run the report')).toBe('Ran the report');
  });
});

describe('reading a tool call', () => {
  test('finds the review of a call, the amount it names, and what it was about', () => {
    expect(
      reviewIdOf(record({ type: 'tool.settled', resource: 'run-9', detail: { toolCallId: 'c' } })),
    ).toBe('approval:run-9:c');
    expect(reviewIdOf(record({ type: 'tool.settled', detail: { reviewId: 'r-1' } }))).toBe('r-1');
    expect(amountOf('Refund order 4471 for $42.00')).toBe('$42.00');
    expect(amountOf('Send 3 emails')).toBeUndefined();
    expect(summaryOf(REVIEW)).toBe('Refund order 4471 for $42.00');
    expect(callLabelOf(REVIEW)).toBe('order 4471');
    expect(callLabelOf(undefined)).toBeUndefined();
  });
});

describe('narrowing the events', () => {
  const events = describeRecords(
    [
      record({
        type: 'provider.disconnected',
        resource: 'provider:anthropic',
        detail: { provider: 'anthropic' },
      }),
      record({ type: 'host.started', principal: 'system:host', resource: 'host', sequence: 2 }),
      record({
        type: 'tool.settled',
        principal: null,
        sequence: 3,
        detail: {
          agentName: 'tool-runner',
          status: 'paused',
          toolName: 'issue-refund',
          toolCallId: 'c1',
        },
      }),
    ],
    LOOKUPS,
  );

  test('by who did it', () => {
    expect(narrowEvents(events, 'you', '').map((event) => event.actor.name)).toEqual(['You']);
    expect(narrowEvents(events, 'agents', '').map((event) => event.actor.name)).toEqual([
      'Tool runner',
    ]);
    expect(narrowEvents(events, 'interborough', '').map((event) => event.actor.name)).toEqual([
      'Interborough',
    ]);
    expect(narrowEvents(events, '', '')).toHaveLength(3);
  });

  test('by text anywhere in the actor, the action or the target, whatever its case', () => {
    expect(narrowEvents(events, '', 'ANTHROPIC')).toHaveLength(1);
    expect(narrowEvents(events, '', 'tool runner')).toHaveLength(1);
    expect(narrowEvents(events, '', 'refund order')).toHaveLength(1);
    expect(narrowEvents(events, '', 'zzz')).toHaveLength(0);
  });
});

describe('who did it, on a host with several people (COR-3681)', () => {
  type ActedBy = NonNullable<AuditRecord['actedBy']>;

  /** A removed key by `principal`, answered as `actedBy`. */
  const removed = (sequence: number, principal: string, actedBy?: ActedBy) =>
    record({
      type: 'provider.disconnected',
      sequence,
      resource: 'provider:anthropic',
      principal,
      detail: { provider: 'anthropic' },
      ...(actedBy === undefined ? {} : { actedBy }),
    });

  const RECORDS = [
    removed(1, 'team:ada', { kind: 'self' }),
    removed(2, 'team:grace', { kind: 'person', name: 'Grace Hopper' }),
    removed(3, 'team:gone', { kind: 'former' }),
    removed(4, 'team:broken', { kind: 'unknown' }),
    removed(5, 'team:quiet', { kind: 'person' }),
    removed(6, 'api-key:ci', { kind: 'service', name: 'Release bot' }),
    removed(7, 'api-key:a2a', { kind: 'service' }),
  ];

  test('says You, the name, or the label, and titles the pane with it', () => {
    const events = describeRecords(RECORDS, LOOKUPS);

    expect(events.map((event) => event.actor.name)).toEqual([
      'You',
      'Grace Hopper',
      'A former member',
      'A member',
      'A member',
      'Release bot',
      'An API key',
    ]);
    expect(events[1]?.title).toBe('Grace Hopper removed the Anthropic key');
    // No owner string stands where a person reads.
    for (const event of events) {
      expect(`${event.actor.name} ${event.title} ${event.target}`).not.toMatch(/team:|api-key:/);
    }
  });

  test('a record the Bureau says nothing about is the reader’s own, as on a host with one person', () => {
    expect(describeRecords([removed(1, 'anonymous:local')], LOOKUPS)[0]?.actor.name).toBe('You');
    expect(actorChoicesOf(describeRecords([removed(1, 'anonymous:local')], LOOKUPS), '')).toEqual([
      { value: 'you', label: 'You' },
      { value: 'agents', label: 'Agents' },
      { value: 'interborough', label: 'Interborough' },
    ]);
  });

  test('Who lists You, each named person, one entry per label, Agents and Interborough', () => {
    const events = describeRecords(RECORDS, LOOKUPS);
    const choices = actorChoicesOf(events, '');

    expect(choices.map((choice) => choice.label)).toEqual([
      'You',
      'Grace Hopper',
      'Release bot',
      'A former member',
      'A member',
      'An API key',
      'Agents',
      'Interborough',
    ]);
    const counts = choices.map(({ value }) => narrowEvents(events, value, '').length);
    expect(counts).toEqual([1, 1, 1, 1, 2, 1, 0, 0]);
  });

  test('two people with one name stay two entries, numbered the same in every order', () => {
    const named = { kind: 'person', name: 'Sam Lee' } as const;
    const records = [
      removed(1, 'team:sam-b', named),
      removed(2, 'team:sam-a', named),
      removed(3, 'team:sam-b', named),
    ];
    for (const ordered of [records, records.toReversed()]) {
      const events = describeRecords(ordered, LOOKUPS);
      const choices = actorChoicesOf(events, '').slice(1, 3);
      expect(choices.map((choice) => choice.label)).toEqual(['Sam Lee (1)', 'Sam Lee (2)']);
      // A choice says its person by a token, never by the owner.
      for (const { value } of choices) expect(value).toMatch(/^person:[0-9a-f]{16}$/);
      expect(
        narrowEvents(events, choices[1]!.value, '')
          .map((event) => [event.record.sequence ?? 0, event.title] as const)
          .toSorted(([left], [right]) => left - right),
      ).toEqual([
        [1, 'Sam Lee (2) removed the Anthropic key'],
        [3, 'Sam Lee (2) removed the Anthropic key'],
      ]);
    }
  });

  test('a choice from the address stays listed when no event read so far is by it', () => {
    expect(actorChoicesOf([], 'person:0a')[1]).toEqual({
      value: 'person:0a',
      label: 'Someone not in these events',
    });
    expect(actorChoicesOf([], 'person:0a', createAuditPeople(), true)[1]?.label).toBe('One person');
    expect(actorChoicesOf([], 'former').map((choice) => choice.value)).toContain('former');
  });

  test('a visit keeps everyone it has named, and no number passes to another person', () => {
    const people = createAuditPeople();
    const named = { kind: 'person', name: 'Sam Lee' } as const;
    const labels = (records: AuditRecord[]) =>
      actorChoicesOf(describeRecords(records, LOOKUPS, people), '', people)
        .filter(({ value }) => value.startsWith('person:'))
        .map(({ label }) => label);

    expect(labels([removed(1, 'team:sam-b', named)])).toEqual(['Sam Lee']);
    // The one seen first stays first, though their owner string sorts last.
    expect(labels([removed(2, 'team:sam-a', named)])).toEqual(['Sam Lee (1)', 'Sam Lee (2)']);
    const [event] = describeRecords([removed(3, 'team:sam-b', named)], LOOKUPS, people);
    expect(event?.actor.name).toBe('Sam Lee (1)');
    // Nobody in the events listed now is forgotten.
    expect(labels([])).toEqual(['Sam Lee (1)', 'Sam Lee (2)']);
  });

  // Every kind of actor the Bureau writes into a record, as a host that answers nothing of it
  // leaves it and as the Bureau answers it.
  test.each([
    ['anonymous:local', undefined, 'You'],
    ['agent-run:r1', undefined, 'An agent'],
    ['run:r1', undefined, 'An agent'],
    ['system:host', undefined, 'Interborough'],
    ['plugin:notes', undefined, 'Interborough'],
    ['governance:bureau.memory', undefined, 'Interborough'],
    ['api-key:ci', undefined, 'An API key'],
    ['team:grace', undefined, 'A member'],
    ['something-new', undefined, 'A member'],
    ['agent-run:r1', { kind: 'agent' }, 'An agent'],
    ['run:r1', { kind: 'agent', name: 'tool-runner' }, 'Tool runner'],
    ['system:host', { kind: 'host' }, 'Interborough'],
    ['api-key:a2a', { kind: 'service' }, 'An API key'],
    ['api-key:ci', { kind: 'service', name: 'Release bot' }, 'Release bot'],
    ['team:ada', { kind: 'self' }, 'You'],
    ['team:grace', { kind: 'person', name: 'Grace Hopper' }, 'Grace Hopper'],
    ['team:quiet', { kind: 'person' }, 'A member'],
    ['team:gone', { kind: 'former' }, 'A former member'],
    ['anonymous:local', { kind: 'unknown' }, 'A member'],
    ['team:later', { kind: 'a-kind-added-later' }, 'A member'],
  ] as const)('reads a record by %s, answered as %o, as %s', (principal, actedBy, expected) => {
    const [event] = describeRecords([removed(1, principal, actedBy)], LOOKUPS);

    expect(event?.actor.name).toBe(expected);
    // Where the row stands under Who; a named person or service stands under their own token.
    const under = new Map<string, string>([
      ['You', 'you'],
      ['An agent', 'agents'],
      ['Tool runner', 'agents'],
      ['Interborough', 'interborough'],
      ['An API key', 'api-key'],
      ['A member', 'member'],
      ['A former member', 'former'],
    ]).get(expected);
    if (under === undefined) expect(event?.actorFilter).toStartWith('person:');
    else expect<string | undefined>(event?.actorFilter).toBe(under);
  });
});

describe('what the page looks up', () => {
  test('asks for the chats, reviews, schedules and memories the events name, once each', () => {
    const requests = lookupRequestsFor([
      record({ type: 'run.started', detail: { sessionId: 'chat-1', agentName: 'a' } }),
      record({ type: 'run.started', sequence: 2, detail: { sessionId: 'chat-1', agentName: 'a' } }),
      record({
        type: 'tool.settled',
        sequence: 3,
        principal: null,
        detail: { status: 'paused', toolCallId: 'c1' },
      }),
      record({ type: 'tool.settled', sequence: 4, principal: null, detail: { status: 'success' } }),
      record({
        type: 'schedule.missed',
        sequence: 5,
        resource: 'schedule:s-1',
        detail: { scheduleId: 's-1' },
      }),
      record({
        type: 'memory.corrected',
        sequence: 6,
        detail: { agentName: 'tool-runner', memoryId: 'm-1' },
      }),
      record({ type: 'step.completed', sequence: 7, detail: { sessionId: 'never' } }),
    ]);
    expect(requests).toEqual({
      sessionIds: ['chat-1'],
      reviewIds: ['approval:run-1:c1'],
      scheduleIds: ['s-1'],
      hookIds: [],
      memories: [{ agent: 'tool-runner', id: 'm-1' }],
    });
  });
});

describe('time', () => {
  const now = at('2026-11-02T16:46:00.000Z');

  test('groups a day under Today, Yesterday or its date, with the zone beside it', () => {
    expect(dayGroupOf(at('2026-11-02T16:45:00.000Z'), now).label).toMatch(/^Today, Nov 2$/);
    expect(dayGroupOf(at('2026-11-01T22:12:00.000Z'), now).label).toMatch(
      /^Yesterday, [A-Z][a-z]{2} Nov 1$/,
    );
    expect(dayGroupOf(at('2026-10-29T12:40:00.000Z'), now).label).toMatch(/^[A-Z][a-z]{2} Oct 29$/);
    expect(dayGroupOf(at('2026-11-02T16:45:00.000Z'), now).detail).not.toBe('');
  });

  test('reads a moment with its seconds under a day word or a date', () => {
    expect(whenOf(at('2026-11-02T16:45:12.000Z'), now)).toMatch(
      /^Today at \d{1,2}:45:12\u00a0[AP]M$/,
    );
    expect(whenOf(at('2026-10-29T12:40:12.000Z'), now)).toMatch(
      /^[A-Z][a-z]{2} Oct 29 at \d{1,2}:40:12\u00a0[AP]M$/,
    );
  });

  test('keys a record by its time and its place in the trail', () => {
    expect(recordKey(record({ type: 'x', sequence: 7 }))).toBe('2026-11-02T16:45:00.000Z#7');
    expect(recordKey(record({ type: 'x', sequence: null }))).toBe('2026-11-02T16:45:00.000Z#');
  });
});

describe('the pane’s facts', () => {
  const now = at('2026-11-02T16:46:00.000Z');

  test('words what changed in an agent’s version, listing the tools added or removed by their names', () => {
    const name = (id: string) => (id === 'issue-refund' ? 'Issue refund' : id);
    expect(changedWords('instructions,tools', 'issue-refund', undefined, name)).toBe(
      'Instructions, Tools, added Issue refund',
    );
    expect(changedWords('toolApproval,model', undefined, 'a,b', name)).toBe(
      'Tool approvals, Model, removed a, b',
    );
    // The key a saved version recorded under the name it had after COR-2137.
    expect(changedWords('approvals,model', undefined, 'a,b', name)).toBe(
      'Tool approvals, Model, removed a, b',
    );
    expect(changedWords('effort,children,card', undefined, undefined, name)).toBe(
      'Default effort, Child agents, Skill descriptors',
    );
    expect(changedWords(undefined, undefined, undefined, name)).toBe('');
    expect(changedWords('retryPolicy', undefined, undefined, name)).toBe('Retry policy');
  });

  test('a removed key has its provider and effect, and a link to Providers', () => {
    const event = describeRecord(
      record({
        type: 'provider.disconnected',
        resource: 'provider:anthropic',
        detail: { provider: 'anthropic' },
      }),
      LOOKUPS,
    );
    const model = detailOf(event!, LOOKUPS, now);
    expect(model.facts.map((fact) => fact.term)).toEqual(['Provider', 'Effect']);
    expect(model.links).toEqual([{ label: 'Open Providers', href: '/settings/models' }]);
    expect(model.whenLine).toBe(whenOf(event!.at, now));
  });

  test('a decided call is Done, and a call whose review is gone reads as waiting', () => {
    const approved = describeRecord(
      record({
        type: 'review.tool-approval.approved',
        detail: { toolName: 'issue-refund', callId: 'c1' },
      }),
      LOOKUPS,
    );
    const decided = { ...REVIEW, status: 'approved' } as BureauToolApproval;
    const withDecided: AuditLookups = {
      ...LOOKUPS,
      reviews: new Map([['approval:run-1:c1', decided]]),
    };
    const status = (lookups: AuditLookups) =>
      detailOf(approved!, lookups, now).facts.find((fact) => fact.term === 'Status')?.value;
    expect(status(withDecided)).toEqual({ kind: 'status', word: 'Done' });
    const asked = describeRecord(
      record({
        type: 'tool.settled',
        principal: null,
        detail: {
          agentName: 'tool-runner',
          status: 'paused',
          toolName: 'issue-refund',
          toolCallId: 'c1',
        },
      }),
      NO_LOOKUPS,
    );
    expect(
      detailOf(asked!, NO_LOOKUPS, now).facts.find((fact) => fact.term === 'Status')?.value,
    ).toEqual({ kind: 'status', word: 'Waiting on you' });
  });
});
