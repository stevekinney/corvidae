/**
 * COR-3029 (LOOP-3): a tool-call id the conversation cannot hold (empty, repeated in one response,
 * or repeated from an earlier step) is the model's fault. The run resolves `error` with its usage
 * and the normal error events, and no tool from the response runs.
 */
import { HookRegistry } from '@lostgradient/lifecycle';
import { createTool } from 'armorer';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from '../src/conditions/predicates';
import { createActiveRun } from '../src/create-run';
import type { OperativeHookMap } from '../src/hooks';
import { createRunRecorder } from '../src/test/index';
import type { GenerateResponse, TokenUsage } from '../src/types';

const usage: TokenUsage = { prompt: 1, completion: 1, total: 2 };

const calls = (...ids: Array<string | undefined>): GenerateResponse => ({
  content: '',
  toolCalls: ids.map((id, index) => ({
    ...(id === undefined ? {} : { id }),
    name: 'probe',
    arguments: { x: index },
  })),
  usage,
});
const done: GenerateResponse = { content: 'done', toolCalls: [], usage };

async function run(responses: GenerateResponse[]) {
  const executed: number[] = [];
  const probe = createTool({
    name: 'probe',
    description: 'Records its argument',
    input: z.object({ x: z.number() }),
    execute: async ({ x }) => {
      executed.push(x);
      return 'ok';
    },
  });
  const queue = [...responses];
  const hooks = new HookRegistry<OperativeHookMap>();
  const seen: string[] = [];
  hooks.on('onRunError', async () => {
    seen.push('onRunError');
  });
  const activeRun = createActiveRun({
    conversation: new Conversation(),
    stopWhen: noToolCalls(),
    toolbox: createTestToolbox([probe]),
    hooks,
    generate: async () => {
      const next = queue.shift();
      if (next === undefined) throw new Error('the mock ran out of responses');
      return next;
    },
  });
  const recorder = createRunRecorder(activeRun);
  const result = await activeRun.result;
  return { result, executed, events: recorder.events.map((event) => event.type), seen };
}

describe('a tool-call id the conversation cannot hold fails the run, it does not reject it', () => {
  const cases: Array<[string, GenerateResponse[], number[]]> = [
    ['the same id twice in one response', [calls('a', 'a'), done], []],
    ['two empty ids in one response', [calls('', ''), done], []],
    ['one empty id', [calls(''), done], []],
    ['the same id in two steps', [calls('a'), calls('a'), done], [0]],
  ];

  for (const [label, responses, expectedExecuted] of cases) {
    it(`resolves with an error for ${label}`, async () => {
      const { result, executed, events, seen } = await run(responses);

      expect(result.finishReason).toBe('error');
      expect(result.error).toBeDefined();
      expect(result.usage.total).toBeGreaterThanOrEqual(responses.length === 3 ? 4 : 2);
      expect(executed).toEqual(expectedExecuted);
      expect(events).toContain('run.error');
      expect(events).toContain('run.completed');
      expect(seen).toEqual(['onRunError']);
    });
  }

  it('still runs two calls that carry no id, which the toolbox names itself', async () => {
    const { result, executed } = await run([calls(undefined, undefined), done]);

    expect(result.finishReason).toBe('stop-condition');
    expect(executed).toEqual([0, 1]);
  });
});
