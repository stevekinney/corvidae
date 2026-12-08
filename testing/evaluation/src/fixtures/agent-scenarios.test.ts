import { createAgent, RunAbortedEvent, RunCompletedEvent } from '@lostgradient/operative';
import { createScriptedGenerate } from '@lostgradient/operative/testing';
import { expect, test } from 'bun:test';

import { agentScenarioFixtures as fixtures, matchesAgentScenario } from '../index';

test('a stale approval keeps its pending revision and has no effect', () => {
  const { expected } = fixtures['human-approval'];
  expect(
    matchesAgentScenario('human-approval', {
      ...expected,
      afterStaleDecision: { ...expected.afterStaleDecision, effects: 1 },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('human-approval', {
      ...expected,
      afterDecisionRetry: { ...expected.afterDecisionRetry, effects: 2 },
    }),
  ).toBe(false);
});

test('a long wait restores the same run and keeps expiry separate from a response', () => {
  const { expected } = fixtures['long-wait'];
  expect(
    matchesAgentScenario('long-wait', {
      ...expected,
      recoveredRun: { ...expected.run, id: 'new-run' },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('long-wait', { ...expected, expiryCase: expected.responseCase }),
  ).toBe(false);
});

test('an interrupted operation distinguishes a recovered receipt from an unknown effect', () => {
  const { expected } = fixtures['interrupted-tool'];
  expect(
    matchesAgentScenario('interrupted-tool', {
      ...expected,
      recoveredReceipt: { ...expected.recoveredReceipt, effectCount: 2 },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('interrupted-tool', {
      ...expected,
      unresolvedReceipt: { ...expected.unresolvedReceipt, furtherDispatches: 1 },
    }),
  ).toBe(false);
});

test('canceling one child preserves the other child and its exact parent', () => {
  const { expected } = fixtures['child-agents'];
  expect(
    matchesAgentScenario('child-agents', {
      ...expected,
      sibling: { ...expected.sibling, outcome: 'canceled' },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('child-agents', {
      ...expected,
      sibling: { ...expected.sibling, parent: expected.sibling.run },
    }),
  ).toBe(false);
});

test('a generated artifact resolves to the bytes and identity it declared', () => {
  const { input, expected } = fixtures['generated-artifact'];
  const bytes = new TextEncoder().encode(input.content);
  const observed = {
    ...expected,
    resolvedByteLength: bytes.byteLength,
    resolvedSha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
  };
  expect(matchesAgentScenario('generated-artifact', observed)).toBe(true);
  expect(
    matchesAgentScenario('generated-artifact', {
      ...observed,
      resolvedReference: { ...observed.resolvedReference, id: 'wrong-object' },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('generated-artifact', {
      ...observed,
      referenceAfterRejectedPublication: observed.returnedReference,
    }),
  ).toBe(false);
});

async function countTerminalEvents(events: AsyncIterable<{ type: string }>): Promise<number> {
  let count = 0;
  for await (const event of events) {
    if (event.type === RunCompletedEvent.type || event.type === RunAbortedEvent.type) count += 1;
  }
  return count;
}

test('the cancellation fixture matches a real Operative cancellation and preserves a committed result', async () => {
  const { input } = fixtures.cancellation;
  const awaiting = createScriptedGenerate([
    { kind: 'block', barrier: 'pending' },
    { kind: 'respond', response: { content: 'late response', toolCalls: [] } },
  ]);
  const pending = createAgent({ generate: awaiting }).run('pending operation', {
    runId: input.pending.id,
  });
  const pendingEvents = countTerminalEvents(pending);
  await awaiting.reached('pending');
  pending.abort('cancel fixture');
  awaiting.release('pending');
  const pendingResult = await pending.result();

  const completed = createAgent({
    generate: createScriptedGenerate([
      { kind: 'respond', response: { content: input.committedResult, toolCalls: [] } },
    ]),
  }).run('complete first', { runId: input.completed.id });
  const completedEvents = countTerminalEvents(completed);
  const committed = await completed.result();
  completed.abort('cancel after completion');
  const final = await completed.result();
  const observed = {
    pendingCase: {
      run: { ...input.pending, id: pending.id },
      outcome: pendingResult.finishReason === 'aborted' ? 'canceled' : pendingResult.finishReason,
      terminalEvents: await pendingEvents,
    },
    terminalCase: {
      run: { ...input.completed, id: completed.id },
      outcome: final.finishReason === 'stop-condition' ? 'completed' : final.finishReason,
      result: final.content,
      terminalEvents: await completedEvents,
    },
  };
  expect(final).toBe(committed);
  expect(observed).toStrictEqual(fixtures.cancellation.expected);
  expect(matchesAgentScenario('cancellation', observed)).toBe(true);
  expect(
    matchesAgentScenario('cancellation', {
      ...observed,
      terminalCase: { ...observed.terminalCase, terminalEvents: 2 },
    }),
  ).toBe(false);
});

test('a recovered schedule counts its occurrence once and can fire the next one', () => {
  const { expected } = fixtures['scheduled-execution'];
  expect(
    matchesAgentScenario('scheduled-execution', {
      ...expected,
      recoveredFire: { ...expected.recoveredFire, starts: 2 },
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('scheduled-execution', {
      scheduleId: expected.scheduleId,
      recoveredFire: expected.recoveredFire,
    }),
  ).toBe(false);
  expect(
    matchesAgentScenario('scheduled-execution', { ...expected, nextFire: expected.recoveredFire }),
  ).toBe(false);
});
