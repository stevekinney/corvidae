import type { RunState } from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';

import { serializeActionDetail, serializeRunDetail, serializeRunState } from './serialization';
import {
  makeNonJsonToolCall,
  makeStep,
  stubActiveRunWithSnapshot,
} from './serialization-test-helpers';

describe('serializeRunState', () => {
  it('maps RunState to a JSON-safe RunSummary', () => {
    const runState: RunState = {
      id: 'run-1',
      status: 'completed',
      steps: [makeStep(1), makeStep(2)],
      usage: { prompt: 100, completion: 50, total: 150 },
      finishReason: 'stop-condition',
      error: undefined,
      snapshots: [],
      actions: [
        { sequence: 0, runId: 'run-1', type: 'run.started', detail: {}, timestamp: 1 },
        { sequence: 1, runId: 'run-1', type: 'run.completed', detail: {}, timestamp: 2 },
      ],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const summary = serializeRunState(runState, '');

    expect(summary.id).toBe('run-1');
    expect(summary.status).toBe('completed');
    expect(summary.steps).toBe(2);
    expect(summary.usage).toEqual({ prompt: 100, completion: 50, total: 150 });
    expect(summary.finishReason).toBe('stop-condition');
    expect(summary.error).toBeUndefined();
    expect(summary.actionCount).toBe(2);
  });

  it('serializes errors to strings', () => {
    const runState: RunState = {
      id: 'run-2',
      status: 'error',
      steps: [],
      usage: { prompt: 0, completion: 0, total: 0 },
      finishReason: 'error',
      error: new Error('Something broke'),
      snapshots: [],
      actions: [],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const summary = serializeRunState(runState, '');
    expect(summary.error).toBe('Something broke');
  });

  it('produces JSON-serializable output', () => {
    const runState: RunState = {
      id: 'run-3',
      status: 'running',
      steps: [],
      usage: { prompt: 10, completion: 5, total: 15 },
      finishReason: undefined,
      error: undefined,
      snapshots: [],
      actions: [],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const summary = serializeRunState(runState, '');
    const json = JSON.stringify(summary);
    const parsed = JSON.parse(json);
    expect(parsed.id).toBe('run-3');
  });

  it('does not double-quote string errors', () => {
    const runState: RunState = {
      id: 'run-4',
      status: 'error',
      steps: [],
      usage: { prompt: 0, completion: 0, total: 0 },
      finishReason: 'error',
      error: 'Connection timeout',
      snapshots: [],
      actions: [],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const summary = serializeRunState(runState, '');
    expect(summary.error).toBe('Connection timeout');
  });
});

describe('serializeRunDetail', () => {
  it('keeps non-plain tool result values JSON-safe without dropping their contents', () => {
    const runState: RunState = {
      id: 'run-5',
      status: 'completed',
      steps: [
        {
          ...makeStep(1),
          step: 1,
          content: 'done',
          final: true,
          usage: { prompt: 1, completion: 1, total: 2 },
          toolCalls: [makeNonJsonToolCall()],
          results: [
            {
              callId: 'tool-call-1',
              toolCallId: 'tool-call-1',
              outcome: 'success',
              content: null,
              toolName: 'inspect',
              result: {
                tags: new Set(['one', 'two']),
                values: new Map([['count', 2]]),
              },
            },
          ],
        },
      ],
      usage: { prompt: 1, completion: 1, total: 2 },
      finishReason: 'stop-condition',
      error: undefined,
      snapshots: [],
      actions: [],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const detail = serializeRunDetail(runState, 'session-1');
    expect(detail.stepDetails[0]?.toolCalls[0]?.arguments).toEqual({
      createdAt: '2026-03-31T21:15:48.000Z',
    });
    expect(detail.stepDetails[0]?.results[0]?.result).toEqual({
      tags: ['one', 'two'],
      values: [['count', 2]],
    });
  });

  it('projects each step parts and committed row id into the step detail (COR-713)', () => {
    const thinking = { type: 'thinking' as const, thinking: 'Plan.', signature: 'sig-1' };
    const runState: RunState = {
      id: 'run-parts',
      status: 'completed',
      steps: [{ ...makeStep(0), content: '', parts: [thinking], messageId: 'row-7' }],
      usage: { prompt: 1, completion: 1, total: 2 },
      finishReason: 'stop-condition',
      error: undefined,
      snapshots: [],
      actions: [],
      activeRun: stubActiveRunWithSnapshot(),
    };

    const detail = serializeRunDetail(runState, 'session-1');

    expect(detail.stepDetails[0]?.parts).toEqual([thinking]);
    expect(detail.stepDetails[0]?.messageId).toBe('row-7');
  });
});

describe('serializeActionDetail', () => {
  const usage = { prompt: 1, completion: 1, total: 2, billing: 'plan' };
  const accounting = { billing: ['plan'], costIncomplete: true };

  it('says who no call bills, wherever the loop writes it (COR-3643)', () => {
    const step = { step: 0, usage };
    for (const [type, detail] of [
      ['usage.accumulated', { stepUsage: usage, totalUsage: usage, accounting }],
      ['generate.completed', { response: { content: 'Done.', usage } }],
      ['step.generated', { usage }],
      ['step.completed', { usage }],
      ['run.aborted', { usage, accounting }],
      [
        'run.completed',
        { usage, steps: [step], accounting, result: { usage, accounting, steps: [step] } },
      ],
    ] as const) {
      const served = serializeActionDetail(type, detail);
      expect(JSON.stringify(served)).not.toContain('billing');
      // Nothing else of the counts goes with it.
      expect(JSON.stringify(served)).toContain('"total":2');
    }
  });

  it('keeps a field of the same name in what a tool returned', () => {
    const detail = { result: { usage: { billing: 'invoice 7' } }, response: { usage } };
    expect(serializeActionDetail('tool.settled', detail)).toEqual(detail);
  });
});
