import { describe, expect, test } from 'bun:test';

import { callIdsOfRun, toolCallsOfRun } from './run-tool-calls.ts';

// An approved call's outcome is written by the continuation run, under its own identifier (56l).
describe('a call answered by another run of the thread', () => {
  const ask = {
    id: 'run-1:step:0',
    role: 'assistant',
    toolCalls: [
      { id: 'c1', type: 'function', function: { name: 'issue-refund', arguments: '{}' } },
    ],
  };
  const waiting = {
    id: 'run-1:step:0:result:c1',
    role: 'tool',
    toolCallId: 'c1',
    metadata: { 'conversationalist:toolResult': { outcome: 'action_required' } },
  };
  const answer = {
    id: 'run-2:step:0:result:c1',
    role: 'tool',
    toolCallId: 'c1',
    metadata: { 'conversationalist:toolResult': { outcome: 'success', content: 'Refunded' } },
  };

  test('belongs to the run that asked, with the later run’s outcome', () => {
    const calls = toolCallsOfRun('run-1', [ask, waiting, answer]);
    expect(calls.map((call) => [call.callId, call.state])).toEqual([['c1', 'done']]);
    expect(toolCallsOfRun('run-2', [ask, waiting, answer])).toEqual([]);
  });

  test('a stale waiting row never takes back the outcome', () => {
    expect(toolCallsOfRun('run-1', [ask, answer, waiting])[0]?.state).toBe('done');
  });

  test('a call another run declared first is not this run’s', () => {
    const again = {
      id: 'run-2:step:0',
      role: 'assistant',
      toolCalls: ask.toolCalls,
    };
    expect([...callIdsOfRun('run-2', [ask, again])]).toEqual([]);
    expect([...callIdsOfRun('run-1', [ask, again])]).toEqual(['c1']);
  });
});

const thread = [
  { id: 'u', role: 'user', content: 'Refund' },
  {
    id: 'run-1:step:0',
    role: 'assistant',
    toolCalls: [
      {
        id: 'c1',
        type: 'function',
        function: { name: 'lookup-order', arguments: '{"orderId":"o1"}' },
      },
    ],
  },
  {
    id: 'run-1:step:0:result:c1',
    role: 'tool',
    toolCallId: 'c1',
    metadata: {
      'conversationalist:toolResult': { outcome: 'success', content: { status: 'delivered' } },
    },
  },
  {
    id: 'run-1:step:1',
    role: 'assistant',
    toolCalls: [
      { id: 'c2', type: 'function', function: { name: 'issue-refund', arguments: '{}' } },
    ],
  },
  {
    id: 'run-1:step:1:result:c2',
    role: 'tool',
    toolCallId: 'c2',
    metadata: { 'conversationalist:toolResult': { outcome: 'action_required' } },
  },
  {
    id: 'run-2:step:0',
    role: 'assistant',
    toolCalls: [{ id: 'c3', type: 'function', function: { name: 'other', arguments: '{}' } }],
  },
];

describe('toolCallsOfRun', () => {
  test('matches plain successful and failed tool messages while unanswered calls stay running', () => {
    const calls = toolCallsOfRun('run-1', [
      thread[1],
      { id: 'run-1:step:0:result:c1', role: 'tool', toolCallId: 'c1', content: 'Found it' },
      thread[3],
    ]);
    expect(calls.map(({ state, summary }) => [state, summary])).toEqual([
      ['done', 'Found it'],
      ['running', ''],
    ]);
    const failed = toolCallsOfRun('run-1', [
      thread[1],
      { id: 'result', role: 'tool', toolCallId: 'c1', content: '', error: 'Not found' },
    ]);
    expect([failed[0]?.state, failed[0]?.summary]).toEqual(['failed', 'Not found']);
    const parts = toolCallsOfRun('run-1', [
      thread[1],
      {
        id: 'result',
        role: 'tool',
        toolCallId: 'c1',
        content: [
          { type: 'text', text: 'First' },
          { type: 'text', text: 'Second' },
        ],
      },
    ]);
    expect(parts[0]?.result).toBe('First\n\nSecond');
    const malformed = toolCallsOfRun('run-1', [
      thread[1],
      { id: 'result', role: 'tool', toolCallId: 'c1', content: [{ type: 'unknown' }] },
    ]);
    expect(malformed[0]?.state).toBe('running');
    const staleMalformed = toolCallsOfRun('run-1', [
      thread[1],
      thread[2],
      {
        id: 'result',
        role: 'tool',
        toolCallId: 'c1',
        content: [{ type: 'unknown' }],
      },
    ]);
    expect(staleMalformed[0]?.state).toBe('done');
  });

  test('lists the calls of the run alone, in order, with where each stands', () => {
    const calls = toolCallsOfRun('run-1', thread);
    expect(calls.map((entry) => [entry.name, entry.state])).toEqual([
      ['lookup-order', 'done'],
      ['issue-refund', 'needs-you'],
    ]);
    expect(calls[0]?.arguments).toEqual({ orderId: 'o1' });
    expect(calls[0]?.summary).toBe('Status delivered');
  });

  test('a call with no result is running, and a failed one says why', () => {
    const calls = toolCallsOfRun('run-2', thread);
    expect(calls[0]?.state).toBe('running');
    const failed = toolCallsOfRun('run-1', [
      thread[1],
      {
        id: 'run-1:step:0:result:c1',
        role: 'tool',
        toolCallId: 'c1',
        metadata: {
          'conversationalist:toolResult': { outcome: 'error', error: { message: 'No such order' } },
        },
      },
    ]);
    expect([failed[0]?.state, failed[0]?.summary]).toEqual(['failed', 'No such order']);
  });
});
