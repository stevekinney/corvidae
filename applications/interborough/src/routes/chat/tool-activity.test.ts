import type { ConversationHistory } from '@lostgradient/chat';
import { describe, expect, test } from 'bun:test';

import {
  createdWorkflow,
  DEFAULT_DENIAL,
  DENIED_CODE,
  interruptedWords,
  keyInput,
  railCall,
  toolDisplayName,
  toolGroups,
  toolInfoByName,
  type ToolInfo,
} from './tool-activity.ts';

type Row = ConversationHistory['messages'][string];

const row = (value: Record<string, unknown>): Row =>
  ({ role: 'assistant', content: '', createdAt: '2026-10-23T00:00:00.000Z', ...value }) as Row;

function conversation(...rows: Row[]): ConversationHistory {
  return {
    schemaVersion: 4,
    id: 't',
    status: 'active',
    metadata: {},
    ids: rows.map((entry) => entry.id),
    messages: Object.fromEntries(rows.map((entry) => [entry.id, entry])),
    createdAt: '2026-10-23T00:00:00.000Z',
    updatedAt: '2026-10-23T00:00:00.000Z',
  };
}

const call = (id: string, callId: string, name: string, args: unknown = {}) =>
  row({ id, role: 'tool-call', toolCall: { id: callId, name, arguments: args } });
const result = (id: string, callId: string, outcome: string, content: unknown = null) =>
  row({ id, role: 'tool-result', toolResult: { callId, outcome, content } });

describe('toolGroups', () => {
  const history = conversation(
    row({ id: 'u1', role: 'user', content: 'Refund it' }),
    call('s0', 'c1', 'lookup-order', { orderId: 'o1' }),
    result('s0:r', 'c1', 'success', { status: 'delivered' }),
    call('s1', 'c2', 'issue-refund', { orderId: 'o1' }),
    result('s1:r', 'c2', 'action_required'),
    row({ id: 'a1', content: 'Done.' }),
  );

  test('folds back-to-back tool rows into the group of the first, which renders it alone', () => {
    const { groups, absorbed } = toolGroups(history);
    expect([...groups.keys()]).toEqual(['s0']);
    expect(groups.get('s0')?.messageIds).toEqual(['s0', 's1']);
    expect([...absorbed]).toEqual(['s1']);
  });

  test('reads where each call stands from its result', () => {
    const entries = toolGroups(history).groups.get('s0')?.entries ?? [];
    expect(entries.map((entry) => [entry.name, entry.state])).toEqual([
      ['lookup-order', 'done'],
      ['issue-refund', 'needs-you'],
    ]);
    expect(entries[0]?.summary).toBe('Status delivered');
  });

  test('marks an approval expired at its observed deadline without changing its identity', () => {
    const history = conversation(
      call('run-1:step:0:call:c-expired', 'c-expired', 'issue-refund', { orderId: 'o1' }),
      row({
        id: 'run-1:step:0:result:c-expired',
        role: 'tool-result',
        toolResult: {
          callId: 'c-expired',
          outcome: 'action_required',
          action: {
            type: 'approval',
            message: 'Refund order o1?',
            expiresAt: '2026-10-23T00:00:10.000Z',
            operation: { kind: 'refund' },
          },
        },
      }),
    );

    const entry = toolGroups(history, {
      timing: { now: Date.parse('2026-10-23T00:00:11.000Z') },
    }).groups.get('run-1:step:0:call:c-expired')?.entries[0];
    expect(entry?.state).toBe('expired');
    expect(entry?.approvalKey).toBe(
      'approval:run-1:c-expired:run-1:step:0:result:c-expired:round:unknown',
    );
    expect(entry?.railId).toBe('approval:run-1:c-expired:call:c-expired');
  });

  test('projects a durable expired review over a stale pending action without expiring a fresh round', () => {
    const oldKey = 'approval:run-1:old-call:run-1:step:0:result:old-call:round:unknown';
    const freshKey = 'approval:run-2:fresh-call:run-2:step:0:result:fresh-call:round:unknown';
    const history = conversation(
      call('run-1:step:0:call:old-call', 'old-call', 'issue-refund'),
      row({
        id: 'run-1:step:0:result:old-call',
        role: 'tool-result',
        toolResult: {
          callId: 'old-call',
          outcome: 'action_required',
          action: { type: 'approval', message: 'Old round', operation: { kind: 'refund' } },
        },
      }),
      call('run-2:step:0:call:fresh-call', 'fresh-call', 'issue-refund'),
      row({
        id: 'run-2:step:0:result:fresh-call',
        role: 'tool-result',
        toolResult: {
          callId: 'fresh-call',
          outcome: 'action_required',
          action: {
            type: 'approval',
            message: 'Fresh round',
            expiresAt: '2999-01-01T00:00:00.000Z',
            operation: { kind: 'refund' },
          },
        },
      }),
    );
    const entries = [
      ...toolGroups(history, {
        timing: { now: Date.parse('2026-10-23T00:00:11.000Z') },
        expiredApprovalAt: new Map([[oldKey, Date.parse('2026-10-23T00:00:10.000Z')]]),
      }).groups.values(),
    ].flatMap((group) => group.entries);
    expect(entries.map((entry) => [entry.callId, entry.state])).toEqual([
      ['old-call', 'expired'],
      ['fresh-call', 'needs-you'],
    ]);
    expect(railCall(entries[0]!, false).status).toBe('expired');
    expect(railCall(entries[1]!, false).status).toBe('waiting');
    expect(entries[1]?.approvalKey).toBe(freshKey);
  });

  test('does not let a raw call identifier expire a newer canonical approval key', () => {
    const approvalKey =
      'approval:run-new:shared-call:run-new:step:0:result:shared-call:round:unknown';
    const history = conversation(
      call('run-new:step:0:call:shared-call', 'shared-call', 'issue-refund'),
      row({
        id: 'run-new:step:0:result:shared-call',
        role: 'tool-result',
        toolResult: {
          callId: 'shared-call',
          outcome: 'action_required',
          action: {
            type: 'approval',
            message: 'Fresh round',
            expiresAt: '2999-01-01T00:00:00.000Z',
            operation: { kind: 'refund' },
          },
        },
      }),
    );
    const entry = toolGroups(history, {
      timing: { now: Date.parse('2026-10-23T00:00:11.000Z') },
      expiredApprovalAt: new Map([
        ['shared-call', Date.parse('2026-10-23T00:00:10.000Z')],
        [approvalKey, Date.parse('2999-01-01T00:00:00.000Z')],
      ]),
    })
      .groups.values()
      .next().value?.entries[0];
    expect(entry?.approvalKey).toBe(approvalKey);
    expect(entry?.state).toBe('needs-you');
  });

  test('a failed call says what failed: the error it carries, or else what its result holds', () => {
    const failedWith = row({
      id: 's1:r',
      role: 'tool-result',
      toolResult: {
        callId: 'c2',
        outcome: 'error',
        content: { status: 'ignored' },
        error: { message: 'The card was declined.' },
      },
    });
    const { groups } = toolGroups(
      conversation(
        call('s0', 'c1', 'lookup-order'),
        result('s0:r', 'c1', 'error', { status: 'unreachable' }),
        call('s1', 'c2', 'issue-refund'),
        failedWith,
        call('s2', 'c3', 'close-ticket'),
      ),
    );
    const entries = groups.get('s0')?.entries ?? [];
    expect(entries.map((entry) => [entry.name, entry.state, entry.summary])).toEqual([
      ['lookup-order', 'failed', 'Status unreachable'],
      ['issue-refund', 'failed', 'The card was declined.'],
      ['close-ticket', 'running', ''],
    ]);
  });

  test('a failed call keeps the tool’s own error for its panel: the message, the code and whether trying again can work', () => {
    const { groups } = toolGroups(
      conversation(
        call('s0', 'c1', 'send-email'),
        row({
          id: 's0:r',
          role: 'tool-result',
          toolResult: {
            callId: 'c1',
            outcome: 'error',
            content: 'No reply from mail.example.com after 10s',
            error: {
              message: 'No reply from mail.example.com after 10s',
              code: 'smtp-timeout',
              category: 'timeout',
              retryable: true,
            },
          },
        }),
        call('s1', 'c2', 'lookup-order'),
        result('s1:r', 'c2', 'success', { status: 'delivered' }),
      ),
    );
    const [failed, fine] = groups.get('s0')?.entries ?? [];
    expect(failed?.failure).toEqual({
      message: 'No reply from mail.example.com after 10s',
      code: 'smtp-timeout',
      retryable: true,
    });
    expect(fine?.failure).toBeUndefined();
  });

  test('a message between two tool rows ends the group', () => {
    const { groups } = toolGroups(
      conversation(call('s0', 'c1', 'a'), row({ id: 'a1', content: 'Hm.' }), call('s1', 'c2', 'b')),
    );
    expect([...groups.keys()]).toEqual(['s0', 's1']);
  });
});

describe('a call of a failed attempt that Retry kept (B06, row 20b)', () => {
  test('reads as interrupted while the new turn’s run is going, and the new turn’s call as running', () => {
    const { groups } = toolGroups(
      conversation(
        row({ id: 'u1', role: 'user', content: 'Refund it' }),
        call('s0', 'c1', 'issue-refund'),
        row({ id: 'u2', role: 'user', content: 'Refund it' }),
        call('s1', 'c2', 'issue-refund'),
      ),
      { runActive: true },
    );
    expect(groups.get('s0')?.entries.map((entry) => entry.state)).toEqual(['interrupted']);
    expect(groups.get('s1')?.entries.map((entry) => entry.state)).toEqual(['running']);
  });
});

describe('a call the person refused', () => {
  const refused = (outcome: string, content: unknown, error?: Record<string, unknown>) =>
    toolGroups(
      conversation(
        call('s0', 'c1', 'issue-refund'),
        row({
          id: 's0:r',
          role: 'tool-result',
          toolResult: { callId: 'c1', outcome, content, ...(error === undefined ? {} : { error }) },
        }),
      ),
    ).groups.get('s0')?.entries[0];

  test('is Denied, not failed, when this page wrote the denial, with the reason beside it', () => {
    expect(
      refused('error', { decision: 'denied' }, { code: DENIED_CODE, message: 'Not today' }),
    ).toMatchObject({ state: 'denied', summary: 'Not today' });
    // A denial with no reason carries the page's own wording, which is not a reason.
    expect(
      refused('error', { decision: 'denied' }, { code: DENIED_CODE, message: DEFAULT_DENIAL }),
    ).toMatchObject({ state: 'denied', summary: '' });
  });

  test('is Denied when the Bureau wrote the denial or the rejection into the conversation', () => {
    expect(refused('error', 'Tool call denied')).toMatchObject({ state: 'denied', summary: '' });
    expect(refused('error', 'Tool call denied: too much')).toMatchObject({
      state: 'denied',
      summary: 'too much',
    });
    expect(refused('error', 'Tool call rejected: wrong order')).toMatchObject({
      state: 'denied',
      summary: 'wrong order',
    });
  });

  test('is still failed when the tool failed, even if its message talks of a denial', () => {
    expect(refused('error', 'Order service down')).toMatchObject({ state: 'failed' });
    expect(refused('error', 'The Tool call denied by the firewall')).toMatchObject({
      state: 'failed',
    });
    expect(refused('error', null, { code: 'timeout', message: 'Timed out' })).toMatchObject({
      state: 'failed',
      summary: 'Timed out',
    });
  });
});

describe('a call the run ended on', () => {
  const ended = conversation(
    row({ id: 'u1', role: 'user', content: 'Refund it' }),
    call('s0', 'c1', 'issue-refund', { orderId: 4471, reason: 'Arrived damaged' }),
  );
  const tools = new Map<string, ToolInfo>([
    ['issue-refund', { title: 'Issue refund', tier: 'dangerous' }],
  ]);

  test('is running while the run goes, and interrupted once nothing is working on it', () => {
    const live = toolGroups(ended, { runActive: true, tools }).groups.get('s0')?.entries[0];
    const over = toolGroups(ended, { runActive: false, tools }).groups.get('s0')?.entries[0];
    expect(live?.state).toBe('running');
    expect(over?.state).toBe('interrupted');
  });

  test('keeps the key input, the tool’s name for a person and what it may do', () => {
    const entry = toolGroups(ended, { runActive: false, tools }).groups.get('s0')?.entries[0];
    expect(entry).toMatchObject({ title: 'Issue refund', tier: 'dangerous', input: '4471' });
  });

  test('says it may have run for a tool that changes things or that nothing classifies, and did not finish for one that only reads', () => {
    expect(interruptedWords({ tier: 'mutating' })).toBe('Interrupted, may have run');
    expect(interruptedWords({ tier: 'dangerous' })).toBe('Interrupted, may have run');
    expect(interruptedWords({ tier: null })).toBe('Interrupted, may have run');
    expect(interruptedWords({ tier: undefined })).toBe('Interrupted, may have run');
    expect(interruptedWords({ tier: 'read-only' })).toBe('Interrupted, didn’t finish');
  });

  test('is a rail row that never carries an arrow, a result or a green dot', () => {
    const entry = toolGroups(ended, { runActive: false, tools }).groups.get('s0')!.entries[0]!;
    expect(railCall(entry, false)).toMatchObject({
      status: 'interrupted',
      name: 'Issue refund',
      input: '4471',
      result: 'Interrupted, may have run',
    });
  });

  // COR-2438: a parked call no run waits on any more kept its Waiting on you badge.
  test('renders an approval no run waits on without the Waiting badge, and keeps it in view', () => {
    const entry = {
      ...toolGroups(ended, { runActive: false, tools }).groups.get('s0')!.entries[0]!,
      state: 'needs-you' as const,
    };
    expect(railCall(entry, false).status).toBe('waiting');
    expect(railCall({ ...entry, lapsed: true }, false)).toMatchObject({
      status: 'expired',
      result: 'No longer waiting',
      pinned: true,
    });
  });

  test('renders an expired approval as terminal neutral status, never as failed or waiting', () => {
    const entry = {
      ...toolGroups(ended, { runActive: false, tools }).groups.get('s0')!.entries[0]!,
      state: 'expired' as const,
    };
    expect(railCall(entry, false)).toMatchObject({
      status: 'expired',
      result: 'Expired before a decision was made.',
      pinned: true,
    });
  });

  test('a call that has its answer is never interrupted, whether or not the run still goes', () => {
    const answered = conversation(
      call('s0', 'c1', 'lookup-order', { orderId: 'o1' }),
      result('s0:r', 'c1', 'success', { status: 'delivered' }),
    );
    expect(toolGroups(answered, { runActive: false }).groups.get('s0')?.entries[0]?.state).toBe(
      'done',
    );
  });
});

describe('how a call is named', () => {
  test('the first scalar it was given is its key input', () => {
    expect(keyInput({ orderId: 4471, reason: 'x' })).toBe('4471');
    expect(keyInput({ nested: { a: 1 }, name: 'Parcelly' })).toBe('Parcelly');
    expect(keyInput('  multi\nline  ')).toBe('multi line');
    expect(keyInput({})).toBe('');
    expect(keyInput(undefined)).toBe('');
  });

  test('a tool with no title reads as its identifier in words', () => {
    expect(toolDisplayName('lookup-order')).toBe('Lookup order');
    expect(toolDisplayName('issue_refund', null)).toBe('Issue refund');
    expect(toolDisplayName('lookup-order', 'Find an order')).toBe('Find an order');
    expect(toolDisplayName('RequestHumanInput')).toBe('Request human input');
    expect(toolDisplayName('bureau__discover-agents')).toBe('Discover agents');
    expect(toolDisplayName('', null)).toBe('');
  });
});

describe('the workflow a Create workflow call made', () => {
  const created = { status: 'ok', id: 'morning-briefing', hash: 'abc' };
  const args = { name: 'Morning briefing', trigger: { kind: 'schedule' } };

  test('is named as the call named it, and its page is the row’s link', () => {
    expect(createdWorkflow('bureau__workflows-create', args, created)).toEqual({
      title: 'Morning briefing',
      href: '/workflows/morning-briefing',
    });
    // With no name given, the identifier is what came back.
    expect(createdWorkflow('bureau__workflows-create', {}, created)?.title).toBe(
      'morning-briefing',
    );
  });

  test('is nothing for another tool, or a call that created nothing', () => {
    expect(createdWorkflow('lookup-order', args, created)).toBeUndefined();
    expect(
      createdWorkflow('bureau__workflows-create', args, {
        status: 'conflict',
        id: 'morning-briefing',
      }),
    ).toBeUndefined();
    expect(createdWorkflow('bureau__workflows-create', args, null)).toBeUndefined();
    expect(createdWorkflow('bureau__workflows-create', args, 'ok')).toBeUndefined();
  });

  test('makes the call’s rail row say its name and link to the page, whether or not it was approved', () => {
    const history = conversation(
      call('s0', 'c1', 'bureau__workflows-create', args),
      result('s0:r', 'c1', 'success', created),
    );
    const entry = toolGroups(history).groups.get('s0')!.entries[0]!;
    expect(entry.resultHref).toBe('/workflows/morning-briefing');
    expect(entry.summary).toBe('Morning briefing');
    expect(railCall(entry, false)).toMatchObject({
      status: 'done',
      result: 'Morning briefing',
      resultHref: '/workflows/morning-briefing',
    });
    // An approved call keeps its answer on the row, with its approval nested under it.
    const approved = {
      ...entry,
      decision: {
        outcome: 'approved',
        decidedBy: 'owner',
        decidedAt: Date.parse('2026-10-23T00:00:00.000Z'),
      },
    } as const;
    expect(railCall(approved, true)).toMatchObject({
      status: 'approved',
      result: 'Morning briefing',
      resultHref: '/workflows/morning-briefing',
      nested: true,
    });
    expect(railCall(approved, true)).not.toHaveProperty('decision');
  });
});

describe('what the catalog says of a tool a call names', () => {
  test('is found under the catalog’s name and under the form a model calls a namespaced tool by', () => {
    const info = toolInfoByName([
      { name: 'bureau:workflows-create', title: 'Create workflow', tier: 'mutating' },
      { name: 'lookup-order', title: 'Lookup order', tier: 'read-only' },
    ]);
    expect(info.get('bureau:workflows-create')?.title).toBe('Create workflow');
    expect(info.get('bureau__workflows-create')?.title).toBe('Create workflow');
    expect(info.get('bureau__workflows-create')?.tier).toBe('mutating');
    expect(info.get('lookup-order')?.title).toBe('Lookup order');
    expect(info.size).toBe(3);
  });
});
