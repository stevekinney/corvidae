/**
 * Task and review rows as the Bureau answers them, for the tests of the Tasks area and of
 * `/reviews`. Each is the whole wire shape, so a test changes only what it is about.
 */
import type { CheckRow } from './bureau-checks.ts';
import type { ChatContext, ContextDetail } from './bureau-client.ts';
import type { Goal } from './bureau-goals.ts';
import type { BureauHumanWait, BureauToolApproval } from './bureau-reviews.ts';
import type { RunFailureExplanation, TaskView } from './bureau-tasks.ts';

export function taskFixture(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: 'run-1',
    contextId: 'session-1',
    agentName: 'assistant',
    owner: 'anonymous:local',
    actor: null,
    kind: 'chat',
    status: 'working',
    finishReason: null,
    statusMessage: null,
    createdAt: '2026-10-19T08:00:00.000Z',
    updatedAt: '2026-10-19T08:00:01.000Z',
    cleanup: null,
    openWaits: [],
    ...overrides,
  };
}

export function toolApprovalFixture(
  overrides: Partial<BureauToolApproval> = {},
): BureauToolApproval {
  return {
    source: 'bureau',
    id: 'approval:run-1:call-1',
    runId: 'run-1',
    agentName: 'tool-runner',
    requestedAt: 1_792_436_554_182,
    ageMilliseconds: 10,
    status: 'pending',
    sessionId: 'session-1',
    kind: 'tool-approval',
    round: 0,
    approval: {
      callId: 'call-1',
      toolName: 'issue-refund',
      arguments: { orderId: 'order-1001', cents: 4200 },
      reason: 'Tool "issue-refund" requires approval.',
      action: {
        type: 'approval',
        message: 'Refund order-1001?',
        risk: 'high',
        irreversible: true,
        operation: { kind: 'other' },
      },
      policyPauseTier: 'capability',
      mayRemember: true,
    },
    ...overrides,
  };
}

export function humanWaitFixture(overrides: Partial<BureauHumanWait> = {}): BureauHumanWait {
  return {
    source: 'bureau',
    id: 'human-wait:run-2:environment:0',
    runId: 'run-2',
    agentName: 'request-human-input',
    requestedAt: 1_792_436_540_952,
    ageMilliseconds: 12,
    status: 'pending',
    kind: 'human-wait',
    signalName: 'environment',
    prompt: 'Which environment should the release go to?',
    ...overrides,
  };
}

/** A chat session as `bureau.contexts.list` shows it. */
export function contextFixture(id: string, overrides: Partial<ChatContext> = {}): ChatContext {
  return {
    id,
    owner: 'anonymous:local',
    agentName: 'assistant',
    title: null,
    lastMessagePreview: null,
    parentContextId: null,
    forkedFromMessageId: null,
    origin: 'chat',
    messageCount: 2,
    createdAt: '2026-10-19T08:00:00.000Z',
    updatedAt: '2026-10-19T08:00:01.000Z',
    activity: 'idle',
    ...overrides,
  };
}

/** A chat session as `bureau.contexts.get` shows it: the summary, and the model it was switched to. */
export function contextDetailFixture(
  id: string,
  overrides: Partial<ContextDetail> = {},
): ContextDetail {
  return {
    ...contextFixture(id),
    model: null,
    effort: null,
    permissionMode: 'on-changes',
    configVersion: 0,
    ...overrides,
  };
}

/** A goal as `bureau.goals.list` shows it, with no attempts unless a test gives some. */
export function goalFixture(id: string, overrides: Partial<Goal> = {}): Goal {
  return {
    goalRunId: id,
    owner: 'anonymous:local',
    agentName: 'assistant',
    identity: { name: `Goal ${id}`, version: '1' },
    validator: { name: 'contains-phrase', version: '1' },
    validatorConfiguration: { phrase: 'hello' },
    status: 'running',
    terminalReason: null,
    revision: 2,
    createdAt: '2026-10-19T08:00:00.000Z',
    updatedAt: '2026-10-19T08:05:00.000Z',
    closedAt: null,
    cancellation: null,
    bounds: {
      maximumAttempts: 3,
      maximumTotalDurationMs: null,
      maximumTotalSteps: null,
      maximumTotalTokens: null,
      maximumTotalCostUsd: null,
    },
    usage: { attempts: 1, steps: 2, tokens: 10, costUsd: null, durationMs: 100 },
    attempts: [],
    ...overrides,
  };
}

/** One attempt of a goal, as it shows in the goal's `attempts`. */
export function goalAttemptFixture(
  runId: string,
  overrides: Partial<Goal['attempts'][number]> = {},
): Goal['attempts'][number] {
  return {
    attemptId: `attempt-${runId}`,
    attemptIndex: 0,
    runId,
    sessionId: `goal-session-${runId}`,
    status: 'passed',
    startedAt: '2026-10-19T08:00:00.000Z',
    completedAt: '2026-10-19T08:00:01.000Z',
    finishReason: null,
    usage: { steps: 1, tokens: 0, costUsd: null },
    ...overrides,
  };
}

/**
 * A failed run's explanation as `bureau.tasks.explain` answers it (COR-2533), with every part
 * stored: a sentence, a cause, a step, tries, a guardrail and a remediation. For the tests that read
 * the Run page's failure section and Chat's link to it.
 */
export const FAILED_RUN_EXPLANATION: RunFailureExplanation = {
  summary:
    'The step "charge-card" failed because the code it ran raised an error while running a tool.',
  cause: { category: 'application', code: 'UNKNOWN', kind: 'tool' },
  step: { index: 1, label: 'charge-card', name: 'charge-card' },
  tries: 3,
  verdicts: [{ name: 'sentinel-card', kind: 'tripwire', outcome: 'tripwire', step: 1 }],
  remediation:
    'Read the run’s failure message, fix the input or the code the step ran, and start the run again. A guardrail halted this run. Review the guardrail listed above before starting it again.',
  nextCommands: ['interborough runs get --kind task run-1'],
};

/** The answer for `bureau.tasks.explain`, for a stub of the Bureau. */
export function explainAnswers(
  explanation: RunFailureExplanation = FAILED_RUN_EXPLANATION,
): Record<string, () => unknown> {
  return { 'bureau.tasks.explain': () => explanation };
}

/** One check result as `bureau.checks.list` shows it: a goal's verdict, unless a test says otherwise. */
export function checkFixture(id: string, overrides: Partial<CheckRow> = {}): CheckRow {
  return {
    kind: 'goal.attempt.validated',
    checkId: 'contains-phrase@1',
    agentName: 'assistant',
    outcome: 'pass',
    timestamp: '2026-10-19T08:00:00.000Z',
    runId: `run-${id}`,
    goalRunId: `goal-${id}`,
    attemptId: `attempt-${id}`,
    score: null,
    ...overrides,
  };
}
