import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import { stepContents, stepErrorSentence } from './step-contents.ts';

function step(
  input: unknown,
  output?: unknown,
  overrides: Partial<WorkflowTimelineEntry> = {},
): WorkflowTimelineEntry {
  return {
    step: 1,
    operationType: 'activity',
    operationLabel: 'agent',
    inputSummary: JSON.stringify({
      input,
      trigger: { kind: 'schedule' },
      previous: null,
      workflowId: 'run-1',
      step: 0,
      iteration: [],
      stepAddress: '0',
    }),
    ...(output === undefined ? {} : { outputSummary: JSON.stringify(output) }),
    timestamp: 1_000,
    status: 'completed',
    ...overrides,
  };
}

const ASKED = { agent: 'assistant', message: 'Find the release.' };

describe('stepContents', () => {
  test('reads what a step asked an agent, and its written answer', () => {
    const contents = stepContents(
      step(ASKED, { content: 'It was 1.2.', output: null, finishReason: 'stop-condition' }),
      'run-1',
    );
    expect(contents.prompt).toEqual(ASKED);
    expect(contents.answer).toEqual({ kind: 'text', text: 'It was 1.2.' });
    expect(contents.input.stored).not.toContain('run-1');
  });

  test('gives the data an agent was asked for, rather than the words around it', () => {
    const answered = step(ASKED, { content: '{"tag":"1.2"}', output: { tag: '1.2' } });
    expect(stepContents(answered, 'run-1').answer).toEqual({ kind: 'data', data: { tag: '1.2' } });
  });

  test('has no answer for a result that is not an agent’s', () => {
    expect(stepContents(step(ASKED, 'done'), 'run-1').answer).toBeUndefined();
    expect(stepContents(step(ASKED), 'run-1').answer).toBeUndefined();
  });

  test('unwraps the input of a step that asks no agent, and leaves the envelope to JSON', () => {
    const publish = { operationLabel: 'publish' };
    const contents = stepContents(step({ branch: 'main', step: 'last' }, 1, publish), 'run-1');
    expect(contents.prompt).toBeUndefined();
    // The input's own `step` is shown, and the envelope's is not laid over it.
    expect(contents.input.fields).toMatchObject({ branch: 'main', step: 'last' });
    expect(contents.input.jsonOnly).toEqual(['trigger', 'previous', 'iteration', 'stepAddress']);
    expect(stepContents(step('main', 1, publish), 'run-1').input.fields).toMatchObject({
      input: 'main',
    });
    expect(stepContents(step(null, 1, publish), 'run-1').input.fields).not.toHaveProperty('input');
  });

  test('leaves the input of a code workflow as it was kept', () => {
    const entry = step(ASKED, { content: 'x', output: null });
    const contents = stepContents(entry, undefined);
    expect(contents).toEqual({
      input: { stored: entry.inputSummary, fields: undefined, jsonOnly: [] },
      prompt: undefined,
      answer: undefined,
    });
  });
});

describe('stepErrorSentence', () => {
  test('says why in words, whether the error is text, a JSON string or an error in JSON', () => {
    const cause = JSON.stringify({ name: 'AgentRunError', message: 'GitHub didn’t answer' });
    expect(stepErrorSentence(`Agent "a" failed (finish reason "error"): ${cause}`)).toBe(
      'GitHub didn’t answer',
    );
    expect(stepErrorSentence('"card declined"')).toBe('card declined');
    expect(stepErrorSentence('card declined')).toBe('card declined');
    expect(stepErrorSentence('{"message":"card declined"}')).toBe('card declined');
  });
});
