import { isDeepStrictEqual } from 'node:util';

const scope = 'agent-scenario-fixture';

function run(id: string) {
  return { kind: 'agent-run', scope, id } as const;
}

const approvalRun = run('approval-run');
const waitRun = run('waiting-run');
const interruptedRun = run('interrupted-run');
const parentRun = run('parent-run');
const canceledChild = run('canceled-child');
const survivingChild = run('surviving-child');
const artifactRun = run('artifact-run');
const canceledRun = run('canceled-run');
const completedRun = run('already-completed-run');
const firstScheduledRun = run('first-scheduled-run');
const secondScheduledRun = run('second-scheduled-run');
const artifactId = 'fixture-artifact';
const scheduleId = 'fixture-schedule';
const firstOccurrence = 1_700_000_000_000;
const intervalMilliseconds = 60_000;

/** Public observations for shared adapter tests. The fixture does not start an engine or dispatch a command. */
export const agentScenarioFixtures = {
  'human-approval': {
    input: {
      run: approvalRun,
      approvalId: 'fixture-approval',
      staleRevision: 1,
      currentRevision: 2,
      decisionId: 'fixture-decision',
    },
    expected: {
      run: approvalRun,
      approvalId: 'fixture-approval',
      afterStaleDecision: { outcome: 'conflict', pendingRevision: 2, effects: 0 },
      afterDecisionRetry: {
        outcome: 'approved',
        revision: 2,
        decisionId: 'fixture-decision',
        effects: 1,
      },
    },
  },
  'long-wait': {
    input: {
      run: waitRun,
      deadline: firstOccurrence + 86_400_000,
      response: 'resume this run',
    },
    expected: {
      run: waitRun,
      recoveredRun: waitRun,
      beforeDeadline: { state: 'waiting', completions: 0 },
      responseCase: { state: 'completed', result: 'resume this run', completions: 1 },
      expiryCase: { state: 'expired', completions: 0 },
    },
  },
  'interrupted-tool': {
    input: {
      run: interruptedRun,
      operationId: 'fixture-invocation',
      knownReceiptId: 'fixture-receipt',
    },
    expected: {
      recoveredReceipt: {
        run: interruptedRun,
        operationId: 'fixture-invocation',
        receiptId: 'fixture-receipt',
        effectCount: 1,
      },
      unresolvedReceipt: {
        run: interruptedRun,
        operationId: 'fixture-invocation',
        outcome: 'interrupted',
        furtherDispatches: 0,
      },
    },
  },
  'child-agents': {
    input: { parent: parentRun, children: [canceledChild, survivingChild] },
    expected: {
      parent: parentRun,
      canceled: { run: canceledChild, parent: parentRun, outcome: 'canceled', terminalEvents: 1 },
      sibling: { run: survivingChild, parent: parentRun, outcome: 'completed', terminalEvents: 1 },
    },
  },
  'generated-artifact': {
    input: { run: artifactRun, artifactId, content: 'hello', mediaType: 'text/plain' },
    expected: {
      run: artifactRun,
      returnedReference: { scope, id: artifactId },
      resolvedReference: { scope, id: artifactId },
      resolvedMediaType: 'text/plain',
      resolvedByteLength: 5,
      resolvedSha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
      referenceAfterRejectedPublication: null,
    },
  },
  cancellation: {
    input: { pending: canceledRun, completed: completedRun, committedResult: 'already committed' },
    expected: {
      pendingCase: { run: canceledRun, outcome: 'canceled', terminalEvents: 1 },
      terminalCase: {
        run: completedRun,
        outcome: 'completed',
        result: 'already committed',
        terminalEvents: 1,
      },
    },
  },
  'scheduled-execution': {
    input: { scheduleId, firstOccurrence, intervalMilliseconds, firstRun: firstScheduledRun },
    expected: {
      scheduleId,
      recoveredFire: { run: firstScheduledRun, occurrence: firstOccurrence, starts: 1 },
      nextFire: {
        run: secondScheduledRun,
        occurrence: firstOccurrence + intervalMilliseconds,
        starts: 1,
      },
    },
  },
} as const;

export type AgentScenario = keyof typeof agentScenarioFixtures;

/** Compare a driver's normalized projection. Missing facts and extra reported outcomes fail the fixture. */
export function matchesAgentScenario(scenario: AgentScenario, observed: unknown): boolean {
  return (
    Object.hasOwn(agentScenarioFixtures, scenario) &&
    isDeepStrictEqual(observed, agentScenarioFixtures[scenario].expected)
  );
}
