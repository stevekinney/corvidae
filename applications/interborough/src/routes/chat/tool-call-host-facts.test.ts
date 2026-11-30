/**
 * What the page tells Chat's one timeline about a call (COR-2723): the words of a call in the tense
 * it is in, and where the page reads a call differently from its messages.
 */
import { describe, expect, test } from 'bun:test';

import type { ToolCallEntry, ToolInfo } from './tool-activity.ts';
import { approvalNaming, describeToolCall, toolCallFacts } from './tool-call-host-facts.ts';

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
        { label: 'Target', value: '4471' },
        { label: 'Amount', value: '$42.00' },
      ],
    });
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

  const decisions = {};

  test('is its recorded time and the clock it started on', () => {
    expect(
      toolCallFacts(entry({ durationMilliseconds: 400 }), { decisions, startedAt: 1_000 }),
    ).toMatchObject({ durationMilliseconds: 400, startedAt: 1_000 });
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
    expect(toolCallFacts(entry({ state: 'denied', summary: '' }), { decisions })).toMatchObject({
      status: 'denied',
      resultLine: 'Denied',
    });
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
});
