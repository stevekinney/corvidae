/**
 * What the page tells Chat's one timeline about a call (COR-2723): the words of a call in the tense
 * it is in, and where the page reads a call differently from its messages.
 */
import { describe, expect, test } from 'bun:test';

import type { ApprovalDecision, ToolCallEntry, ToolInfo } from './tool-activity.ts';
import {
  approvalNaming,
  approvalNeedsSecondPress,
  approvalReason,
  describeToolCall,
  toolCallFacts,
  withoutNamedFacts,
} from './tool-call-host-facts.ts';

const entry = (overrides: Partial<ToolCallEntry> = {}): ToolCallEntry => ({
  callId: 'call-1',
  name: 'lookup-order',
  title: 'Lookup order',
  input: '4471',
  arguments: { orderId: '4471' },
  state: 'done',
  summary: '$42.00',
  result: { total: '$42.00' },
  ...overrides,
});

const NO_TOOLS: ReadonlyMap<string, ToolInfo> = new Map();
const CALL = { id: 'call-1', name: 'lookup-order', arguments: { orderId: '4471' } };

describe('the sentence of a call', () => {
  test('is the tool’s name for a person and its key input, in the present tense while it runs', () => {
    expect(describeToolCall(CALL, undefined, entry({ state: 'running' }), NO_TOOLS)).toEqual({
      verb: 'Using',
      detail: 'Lookup order 4471',
      tense: 'present',
    });
  });

  test('is in the present tense while it waits on a person, and in the past once it ended any other way', () => {
    const answer = { callId: 'call-1', outcome: 'action_required', content: null } as const;
    expect(describeToolCall(CALL, answer, entry({ state: 'needs-you' }), NO_TOOLS).tense).toBe(
      'present',
    );
    for (const state of ['done', 'denied', 'expired', 'interrupted'] as const) {
      expect(describeToolCall(CALL, answer, entry({ state }), NO_TOOLS).tense, state).toBe('past');
    }
  });

  test('is in the past tense once it has its answer, and a failure is worded to follow “Failed to”', () => {
    expect(
      describeToolCall(
        CALL,
        { callId: 'call-1', outcome: 'success', content: 1 },
        entry(),
        NO_TOOLS,
      ),
    ).toMatchObject({ verb: 'Used', tense: 'past' });
    expect(
      describeToolCall(
        CALL,
        { callId: 'call-1', outcome: 'success', content: 1 },
        entry({ state: 'failed' }),
        NO_TOOLS,
      ),
    ).toMatchObject({ verb: 'use', tense: 'failed' });
  });

  test('names a tool the page has no entry for by the catalog’s title, or by its identifier', () => {
    const tools = new Map<string, ToolInfo>([
      ['lookup-order', { title: 'Order lookup', tier: 'read-only' }],
    ]);
    expect(describeToolCall(CALL, undefined, undefined, tools)).toMatchObject({
      detail: 'Order lookup',
      tense: 'present',
    });
    expect(describeToolCall(CALL, undefined, undefined, NO_TOOLS).detail).toBe('Lookup order');
  });
});

describe('the action an approval asks for', () => {
  const refund = entry({
    name: 'issue-refund',
    title: 'Issue refund',
    input: '4471',
    arguments: { orderId: '4471', cents: 4200 },
  });

  test('is named on the primary, with the tool, its target and the amount as facts', () => {
    expect(approvalNaming(refund)).toEqual({
      approveLabel: 'Refund $42.00',
      facts: [
        { label: 'Tool', value: 'Issue refund' },
        { label: 'Target', value: 'order 4471' },
        { label: 'Amount', value: '$42.00' },
      ],
    });
  });

  test('names a refund whose amount is written as dollars, as the cents one is', () => {
    const written = entry({
      name: 'issue-refund',
      title: 'Issue refund',
      input: '4480',
      arguments: { orderId: '4480', amount: '$27.25', reason: 'Arrived damaged' },
    });
    expect(approvalNaming(written)).toEqual({
      approveLabel: 'Refund $27.25',
      facts: [
        { label: 'Tool', value: 'Issue refund' },
        { label: 'Target', value: 'order 4480' },
        { label: 'Amount', value: '$27.25' },
      ],
    });
    expect(withoutNamedFacts(written.arguments, true)).toEqual({});
  });

  test('is not named when its arguments name no amount: plain Approve stays the fallback', () => {
    expect(approvalNaming(entry())).toEqual({ facts: [] });
    expect(approvalNaming(undefined)).toEqual({ facts: [] });
  });
});

describe('what the page says of a call beyond its messages', () => {
  test('opens a failed call, and a finished call with a plugin panel, in the page’s panel', () => {
    expect(toolCallFacts(entry({ state: 'failed' }), { decisions: {} }).inspect).toBe(true);
    expect(toolCallFacts(entry(), { decisions: {}, opensPanel: true }).inspect).toBe(true);
    expect(toolCallFacts(entry(), { decisions: {} }).inspect).toBeUndefined();
  });

  const decisions = { owner: 'anonymous:local', zone: 'America/Chicago' };

  test('is its recorded time and the clock it started on', () => {
    expect(
      toolCallFacts(entry({ durationMilliseconds: 400 }), { decisions, startedAt: 1_000 }),
    ).toMatchObject({ durationMilliseconds: 400, startedAt: 1_000 });
  });

  test('counts a resuming call from the decision, never from the wait before it (COR-2978)', () => {
    const decision: ApprovalDecision = {
      outcome: 'approved',
      decidedBy: 'anonymous:local',
      decidedAt: Date.parse('2026-11-02T16:46:00.000Z'),
      decisionSurface: 'reviews',
    };
    expect(
      toolCallFacts(entry({ state: 'done', decision }), {
        decisions: { ...decisions, continuing: new Set(['call-1']) },
        startedAt: Date.parse('2026-11-02T16:42:00.000Z'),
      }),
    ).toMatchObject({ status: 'approved', startedAt: decision.decidedAt });
  });

  test('reads an interrupted call with the words of what it may have done, and an expired approval as expired', () => {
    expect(
      toolCallFacts(entry({ state: 'interrupted', tier: 'read-only' }), { decisions }),
    ).toEqual({
      status: 'interrupted',
      resultLine: 'Interrupted, didn’t finish',
    });
    expect(toolCallFacts(entry({ state: 'expired' }), { decisions })).toMatchObject({
      status: 'expired',
      resultLine: 'Expired before a decision was made.',
    });
  });

  test('offers Retry this step only for a failed call the page can retry', () => {
    expect(toolCallFacts(entry({ state: 'failed' }), { decisions }).retry).toBe(false);
    expect(toolCallFacts(entry({ state: 'failed' }), { decisions, retryable: true }).retry).toBe(
      true,
    );
    expect(toolCallFacts(entry(), { decisions })).not.toHaveProperty('retry');
  });

  test('reads a refusal the run reported as an error as denied, never failed', () => {
    const decision: ApprovalDecision = {
      outcome: 'denied',
      decidedBy: 'anonymous:local',
      decidedAt: Date.parse('2026-11-02T16:40:00.000Z'),
    };
    expect(
      toolCallFacts(
        entry({
          state: 'denied',
          name: 'issue-refund',
          summary: '',
          decision: { ...decision, asked: 'Refund order 4398?' },
        }),
        { decisions },
      ),
    ).toMatchObject({
      status: 'denied',
      // The reason remains on the receipt; this narrow action can state its recorded effect.
      resultLine: 'nothing refunded',
      statusLabel: 'Denied by you 10:40\u00a0AM',
    });
  });

  test('leaves the neutral denied label to Chat when there is no durable decision', () => {
    const facts = toolCallFacts(entry({ state: 'denied' }), { decisions: {} });
    expect(facts).toMatchObject({ status: 'denied', resultLine: '' });
    expect(facts).not.toHaveProperty('statusLabel');
  });

  test('pins a finished call whose plugin panel the page draws, so its group opens on it', () => {
    expect(toolCallFacts(entry(), { decisions, opensPanel: true }).pinned).toBe(true);
    expect(toolCallFacts(entry(), { decisions }).pinned).toBeUndefined();
    expect(
      toolCallFacts(entry({ state: 'running' }), { decisions, opensPanel: true }).pinned,
    ).toBeUndefined();
  });

  test('links a call whose answer is a page, and keeps what it came to as the line', () => {
    expect(
      toolCallFacts(entry({ resultHref: '/workflows/morning', summary: 'Morning briefing' }), {
        decisions,
      }),
    ).toMatchObject({ resultHref: '/workflows/morning', resultLine: 'Morning briefing' });
  });

  test('reads a question the run parked on as waiting on the person, with no time to say', () => {
    const parked = entry({
      name: 'requestHumanInput',
      title: 'Request human input',
      input: '',
      summary: 'Question asked',
      durationMilliseconds: 0,
      result: { parked: true, signalName: 'signal-1', prompt: 'Which one?' },
    });
    expect(toolCallFacts(parked, { decisions })).toMatchObject({ status: 'waiting-input' });
    // The park's record is no line to read: the row says nothing of it (not even `{ "parked": …`).
    expect(toolCallFacts(parked, { decisions }).resultLine).toBe('');
    expect(
      describeToolCall(
        { id: 'call-1', name: 'requestHumanInput', arguments: {} },
        undefined,
        parked,
        NO_TOOLS,
      ),
    ).toMatchObject({ verb: 'Using', tense: 'present' });
  });
});

describe('the words of a call that never ran, and of one resuming (COR-2723 review)', () => {
  test('a call nobody can answer, a refused one, an expired one and an interrupted one are asked for, never used', () => {
    for (const overrides of [
      { state: 'needs-you', lapsed: true },
      { state: 'denied' },
      { state: 'expired' },
      { state: 'interrupted' },
    ] as const) {
      expect(describeToolCall(CALL, undefined, entry(overrides), NO_TOOLS)).toMatchObject({
        verb: 'Asked to use',
        tense: 'past',
      });
    }
  });

  test('a call approved elsewhere whose run resumes is in the present tense, not used', () => {
    expect(
      describeToolCall(CALL, undefined, entry({ state: 'done' }), NO_TOOLS, true),
    ).toMatchObject({ verb: 'Using', tense: 'present' });
  });

  test('an identifier is never the subject, whole or cut: the order stands in, and with none the tool alone', () => {
    const id = '4a28f00c-d67a-4dd0-b220-77abfa2d88c4';
    expect(
      describeToolCall(CALL, undefined, entry({ input: id, arguments: {} }), NO_TOOLS).detail,
    ).toBe('Lookup order');
    expect(
      describeToolCall(CALL, undefined, entry({ input: '4a28f00c', arguments: {} }), NO_TOOLS)
        .detail,
    ).toBe('Lookup order');
    expect(
      describeToolCall(
        CALL,
        undefined,
        entry({ input: id, arguments: { orderId: 'order-1001' } }),
        NO_TOOLS,
      ).detail,
    ).toBe('Lookup order order-1001');
  });

  test('an input that holds an identifier is one: the tool stands alone (COR-2978)', () => {
    const run = 'run-16-4a28f00c-d67a-4dd0-b220-77abfa2d88c4';
    expect(
      describeToolCall(CALL, undefined, entry({ input: run, arguments: {} }), NO_TOOLS).detail,
    ).toBe('Lookup order');
    // Nor does the order stand in when it is an identifier too.
    expect(
      describeToolCall(
        CALL,
        undefined,
        entry({ input: run, arguments: { orderId: run } }),
        NO_TOOLS,
      ).detail,
    ).toBe('Lookup order');
  });
});

describe('what an approval says of its action', () => {
  test('the Bureau’s word wins; otherwise a dangerous tool takes a second press', () => {
    expect(approvalNeedsSecondPress(false, entry({ tier: 'dangerous' }))).toBe(false);
    expect(approvalNeedsSecondPress(true, undefined)).toBe(true);
    expect(approvalNeedsSecondPress(undefined, entry({ tier: 'dangerous' }))).toBe(true);
    expect(approvalNeedsSecondPress(undefined, entry({ tier: 'mutating' }))).toBe(false);
    expect(approvalNeedsSecondPress(undefined, undefined)).toBe(false);
  });

  test('the cents an amount fact was made from are not read again as raw input', () => {
    const input = { orderId: '4471', cents: 4200, reason: 'Arrived damaged', note: 'x' };
    expect(withoutNamedFacts(input, true)).toEqual({ note: 'x' });
    expect(withoutNamedFacts(input, false)).toBe(input);
    expect(withoutNamedFacts('text', true)).toBe('text');
  });

  test('the refund’s arguments become its Target (the order) and Amount, and its reason is why', () => {
    const refund = entry({
      name: 'issue-refund',
      title: 'Issue refund',
      input: 'Arrived damaged',
      arguments: { reason: 'Arrived damaged', cents: 4200, orderId: '4471' },
    });
    expect(approvalNaming(refund).facts).toEqual([
      { label: 'Tool', value: 'Issue refund' },
      { label: 'Target', value: 'order 4471' },
      { label: 'Amount', value: '$42.00' },
    ]);
    expect(approvalReason(refund)).toBe('Arrived damaged');
    expect(approvalReason(entry())).toBeUndefined();
  });
});
