import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { createBureau, type AgentExecutionReference, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import { Context } from '@temporalio/activity';
import { ActivityFailure, ApplicationFailure, WorkflowFailedError } from '@temporalio/client';
import { MockActivityEnvironment, TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import { RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS, type SessionActivities } from './contract';
import { createStepTaintRecord, savedResultTenant, STEP_FAILURES } from './step-calls';
import {
  CRASH_AFTER_SAVE,
  isRetryAgent,
  readEffects,
  retryActivities,
  retryDefinition,
  retryMemory,
  RESOLVED_CHARGE,
  savedResultStore,
  seedFlaggedRecall,
  STORELESS_CRASH_AGENT,
  TAINT_CHARGE,
  TAINT_CRASH_AGENT,
  UNRESOLVED_ONCE_AGENT,
} from './step-retry-fixtures.test-support';
import { CRASH_WORKER_KILLED, CRASH_WORKER_REQUEST } from './step-retry-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
const parentInput = createInterface({ input: process.stdin });
const parentLineIterator = parentInput[Symbol.asyncIterator]();
/** The lines the test writes to this scenario, read one at a time. */
const parentLines = {
  next: () => parentLineIterator.next(),
  close: () => {
    parentInput.close();
    process.stdin.destroy();
  },
};
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
// The journal and the saved-result store live outside every Worker process.
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-step-retry-'));
const journalPath = join(directory, 'effects.json');
const storePath = join(directory, 'saved-results.json');
const scope = 'corvidae-retry';
const crashQueue = 'corvidae-bureau-step-crash';
const localQueue = 'corvidae-bureau-step-retry';
const connection = environment.nativeConnection;
/** Closes each governed memory the scenario opened over the shared files. */
const memoryClosers: (() => void)[] = [];

function execution(taskQueue: string) {
  return createTemporalBureauExecution({
    client: environment.client,
    taskQueue,
    resolveAgent: (name) => (isRetryAgent(name) ? retryDefinition : undefined),
    authorizeGoalAttempt: (_bureau, owner, goal) =>
      owner === 'operator' && goal === 'retry-goal'
        ? { name: 'retry-validator', version: 'v1' }
        : undefined,
  });
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

const effectsOf = (id: string) => readEffects(journalPath).filter((effect) => effect.id === id);

/** The Run fails because its step failed by `type`, which Temporal did not retry. */
async function failsWith(reference: AgentExecutionReference, type: string) {
  await assert.rejects(handle(reference).result(), (error: unknown) => {
    assert(error instanceof WorkflowFailedError);
    assert(error.cause instanceof ActivityFailure);
    const failure = error.cause.cause;
    assert(failure instanceof ApplicationFailure);
    assert.equal(failure.type, type);
    assert.equal(failure.nonRetryable, true);
    return true;
  });
}

/** The attempt each started step Activity of the Run reached. */
async function stepAttempts(reference: AgentExecutionReference) {
  const history = await handle(reference).fetchHistory();
  return (history.events ?? []).flatMap((event) => {
    const started = event.activityTaskStartedEventAttributes;
    return started === null || started === undefined ? [] : [started.attempt];
  });
}

try {
  const crashBureau = await createBureau({ id: scope, execution: execution(crashQueue) });
  const localBureau = await createBureau({ id: scope, execution: execution(localQueue) });
  const start = async (bureau: Bureau, agentName: string, principal = 'operator') => {
    const started = await bureau.execution.start({
      principal,
      agentName,
      commandId: `${agentName}/${principal}`,
      input: `Run ${agentName}.`,
    });
    assert.equal(started.status, 'admitted');
    return started.reference;
  };
  try {
    // The first Worker serves the step Activities in its own process and dies at its crash points.
    const crashWorkflows = await Worker.create({
      connection,
      taskQueue: crashQueue,
      workflowsPath,
    });
    // The record the recall-taint agent's first step recalls, and the detector flags.
    const seeding = retryMemory(directory);
    memoryClosers.push(seeding.close);
    await seedFlaggedRecall(seeding.memory, scope, 'operator');
    // The test starts that Worker with these arguments and reports once it died by SIGKILL.
    const crashWorkerArguments = [
      environment.address,
      environment.namespace ?? 'default',
      crashQueue,
      journalPath,
      storePath,
      directory,
    ];
    process.stdout.write(`${CRASH_WORKER_REQUEST}${JSON.stringify(crashWorkerArguments)}\n`);
    const crashed = await crashWorkflows.runUntil(async () => {
      const runs = {
        saved: await start(crashBureau, 'saved-crash'),
        unsafe: await start(crashBureau, 'unsafe-crash'),
        midTool: await start(crashBureau, 'mid-tool-crash'),
        storeless: await start(crashBureau, STORELESS_CRASH_AGENT),
        taint: await start(crashBureau, TAINT_CRASH_AGENT),
      };
      const report = await parentLines.next();
      assert.equal(report.value, CRASH_WORKER_KILLED);
      return runs;
    });
    parentLines.close();
    assert.equal(effectsOf(CRASH_AFTER_SAVE).length, 1);
    assert.equal(effectsOf('crash-after-notify').length, 1);
    assert.equal(effectsOf('crash-mid-tool').length, 1);
    assert.equal(effectsOf('crash-storeless').length, 1);
    assert.equal(effectsOf(TAINT_CHARGE).length, 1);

    // A Worker given no saved-result store runs no later attempt of a step, and calls no model.
    let storelessGenerations = 0;
    const storeless = createTemporalSessionActivities({
      resolveAgent: () => ({
        generate: async () => {
          storelessGenerations += 1;
          return { content: 'Never generated.', toolCalls: [] };
        },
      }),
    });
    await assert.rejects(
      new MockActivityEnvironment({ attempt: 2 }).run(storeless.bureauRetryingAgentStep, {
        scope,
        principal: 'operator',
        agentName: 'steady',
        revision: retryDefinition.revision,
        executionId: 'bureau-storeless@00000000-0000-4000-8000-000000000000',
        step: 1,
        seed: 'Run storeless.',
        pending: [],
      }),
      (error: unknown) => {
        assert(error instanceof ApplicationFailure);
        assert.equal(error.type, STEP_FAILURES.notRepeatable);
        assert.equal(error.nonRetryable, true);
        return true;
      },
    );
    assert.equal(storelessGenerations, 0);

    // The replacement Worker, and the in-process rows, share the same store and journal.
    const store = savedResultStore(storePath);
    let flakyAttempts = 0;
    let validatorCalls = 0;
    const local = retryActivities({
      journalPath,
      store,
      // Refuses the owner's call list, after its attempt record was written.
      refuseClaim: (key) =>
        key.includes('unrecordable-owner') && key.includes('bureau-temporal/step-calls'),
      resolveValidator: () => {
        validatorCalls += 1;
        throw new Error('The validator is unavailable.');
      },
    });
    // Loses a step's result after it ran, the way a Worker that stops reporting does.
    // A Run started since child agents runs its steps as `bureauDelegatingAgentStep` (COR-3187).
    const step: SessionActivities['bureauDelegatingAgentStep'] = async (request) => {
      const outcome = await local.bureauDelegatingAgentStep(request);
      // Every attempt of the flaky step runs, through its admission, and then loses its result.
      if (request.agentName === 'flaky') {
        flakyAttempts += 1;
        throw new Error('The flaky step lost its result.');
      }
      if (request.agentName === 'drifting' && Context.current().info.attempt === 1) {
        throw new Error('The drifting step lost its result.');
      }
      return outcome;
    };
    const activities: SessionActivities = {
      bureauValidateGoalAttempt: (request) => local.bureauValidateGoalAttempt(request),
      bureauAgentStep: step,
      bureauRetryingAgentStep: step,
      bureauContextAgentStep: (request) => local.bureauContextAgentStep(request),
      bureauApprovalAgentStep: step,
      bureauDelegatingAgentStep: step,
      bureauSettleToolApproval: (request) => local.bureauSettleToolApproval(request),
      bureauSettleDelegatingToolApproval: (request) =>
        local.bureauSettleDelegatingToolApproval(request),
      bureauPrepareChildAgent: (request) => local.bureauPrepareChildAgent(request),
      bureauReleaseChildAgent: (request) => local.bureauReleaseChildAgent(request),
      bureauRecordChildAudit: (request) => local.bureauRecordChildAudit(request),
      bureauSettleChildCalls: (request) => local.bureauSettleChildCalls(request),
      bureauAdvanceGoal: (request) => local.bureauAdvanceGoal(request),
    };
    // The replacement's memory reads the same files after the crashed Worker's recall quarantined
    // the flagged record, and counts each record its detector flags.
    let replacementFlags = 0;
    const replacementMemory = retryMemory(directory, () => {
      replacementFlags += 1;
    });
    memoryClosers.push(replacementMemory.close);
    const replacement = await Worker.create({
      connection,
      taskQueue: crashQueue,
      activities: retryActivities({ journalPath, store, memory: replacementMemory.memory }),
    });
    const recoveredWorkflows = await Worker.create({
      connection,
      taskQueue: crashQueue,
      workflowsPath,
    });
    const localWorker = await Worker.create({
      connection,
      taskQueue: localQueue,
      workflowsPath,
      activities,
    });
    const recovered = await replacement.runUntil(() =>
      recoveredWorkflows.runUntil(() =>
        localWorker.runUntil(async () => {
          const steady = await start(localBureau, 'steady');
          const drifting = await start(localBureau, 'drifting');
          const alice = await start(localBureau, 'shared', 'alice');
          const bob = await start(localBureau, 'shared', 'bob');
          const flaky = await start(localBureau, 'flaky');
          const unresolved = await start(localBureau, UNRESOLVED_ONCE_AGENT);
          const unrecordable = await start(localBureau, 'unrecordable', 'unrecordable-owner');
          assert(localBureau.execution.startGoalAttempt);
          const goal = await localBureau.execution.startGoalAttempt({
            agentName: 'goal',
            principal: 'operator',
            goalId: 'retry-goal',
            attemptIndex: 0,
            input: 'Attempt the goal.',
          });
          assert.equal(goal.status, 'admitted');

          // AC1: the replacement returns the saved result, and the effect happened once.
          await handle(crashed.saved).result();
          const saved = await crashBureau.execution.result(crashed.saved, 'operator');
          assert.equal(saved.status, 'completed');
          const [answer] = saved.result.steps[0]?.results ?? [];
          assert.equal(answer?.idempotency?.outcome, 'deduped');
          // The content is the first attempt's: its effect's position in the journal.
          const position = readEffects(journalPath).findIndex(({ id }) => id === CRASH_AFTER_SAVE);
          assert.equal(answer.content, `charge:${CRASH_AFTER_SAVE}:${position + 1}`);
          assert.equal(effectsOf(CRASH_AFTER_SAVE).length, 1);
          // AC2: a tool that is not repeat-safe keeps one attempt; AC5: a tool that started and
          // saved nothing fails closed. Neither runs its effect again.
          await failsWith(crashed.unsafe, STEP_FAILURES.notRepeatable);
          assert.equal(effectsOf('crash-after-notify').length, 1);
          await failsWith(crashed.midTool, STEP_FAILURES.outcomeUnknown);
          assert.equal(effectsOf('crash-mid-tool').length, 1);
          // An attempt that ran on a Worker given no store left no record of its calls, so the
          // later attempt on a Worker with one runs nothing.
          await failsWith(crashed.storeless, STEP_FAILURES.notRepeatable);
          assert.equal(effectsOf('crash-storeless').length, 1);
          // COR-3181: the first attempt's recall was flagged, which tainted the session and
          // quarantined the record, and its Worker died after the step's charge was saved. The
          // second attempt's recall no longer sees the record, yet the step keeps the taint the
          // first recorded, so the next step's call, which that taint's validator refuses, never
          // runs. The step that recalled keeps the guardrails it started with: its charge returns
          // the first attempt's saved result.
          await handle(crashed.taint).result();
          const tainted = await crashBureau.execution.result(crashed.taint, 'operator');
          assert.equal(tainted.status, 'completed');
          assert.deepEqual(
            tainted.result.steps.map((settled) =>
              settled.results.map(({ outcome, error, idempotency }) => [
                outcome,
                error?.code,
                idempotency?.outcome,
              ]),
            ),
            [[['success', undefined, 'deduped']], [['error', 'GUARDRAIL_BLOCKED', undefined]]],
          );
          assert.equal(replacementFlags, 0);
          assert.equal(effectsOf(TAINT_CHARGE).length, 1);
          assert.equal(effectsOf('taint-later').length, 0);
          // Each crashed step reached its second attempt on the replacement Worker.
          for (const run of Object.values(crashed)) {
            const attempts = await stepAttempts(run);
            assert(attempts.includes(2));
          }

          // Row 1: a step that succeeds on its first attempt runs each effect once.
          await handle(steady).result();
          assert.equal(effectsOf('steady-charge').length, 1);
          assert.equal(effectsOf('steady-note').length, 1);
          // AC3: a later attempt that asks for other calls runs none of them.
          await failsWith(drifting, STEP_FAILURES.callsChanged);
          assert.equal(effectsOf('drift-first').length, 1);
          assert.equal(effectsOf('drift-later').length, 0);
          // AC4: two principals' identical calls each run, and neither sees the other's result.
          await Promise.all([handle(alice).result(), handle(bob).result()]);
          const answers = await Promise.all(
            [
              [alice, 'alice'],
              [bob, 'bob'],
            ].map(async ([reference, owner]) => {
              const reading = await localBureau.execution.result(
                reference as AgentExecutionReference,
                owner as string,
              );
              assert.equal(reading.status, 'completed');
              const [settled] = reading.result.steps[0]?.results ?? [];
              assert.equal(settled?.idempotency?.outcome, 'fresh');
              return settled.content;
            }),
          );
          assert.equal(effectsOf('shared-charge').length, 2);
          assert.notEqual(answers[0], answers[1]);
          // AC6: a step fails after its third attempt, and the goal validator makes one.
          await assert.rejects(handle(flaky).result(), WorkflowFailedError);
          assert.equal(flakyAttempts, 3);
          assert.deepEqual(await stepAttempts(flaky), [3]);
          // A step whose first attempt failed to resolve its agent, before anything ran, runs again
          // and completes: its first attempt was admitted before it resolved the agent. Each of
          // the Run's two steps fails so once.
          await handle(unresolved).result();
          assert.deepEqual(await stepAttempts(unresolved), [2, 2]);
          assert.equal(effectsOf(RESOLVED_CHARGE).length, 1);
          await assert.rejects(handle(goal.reference).result(), WorkflowFailedError);
          assert.equal(validatorCalls, 1);
          // The step is scheduled as the Activity type no Worker from before step retries
          // registers, and its attempts all end well within the lifetime of the records they read.
          const goalHistory = await handle(goal.reference).fetchHistory();
          const scheduled = (goalHistory.events ?? []).flatMap((event) => {
            const attributes = event.activityTaskScheduledEventAttributes;
            return attributes === null || attributes === undefined ? [] : [attributes];
          });
          assert.deepEqual(
            scheduled.map((attributes) => [
              attributes.activityType?.name,
              attributes.retryPolicy?.maximumAttempts,
            ]),
            [
              ['bureauDelegatingAgentStep', 3],
              ['bureauValidateGoalAttempt', 1],
            ],
          );
          assert.equal(
            Number(scheduled[0]?.scheduleToCloseTimeout?.seconds) * 1000,
            RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
          );
          // Row 11: a call list that cannot be recorded runs no tool.
          await failsWith(unrecordable, STEP_FAILURES.callsUnrecorded);
          assert.equal(effectsOf('never-charged').length, 0);
          return { history: await handle(crashed.saved).fetchHistory(), run: crashed.saved };
        }),
      ),
    );

    // COR-3181: an earlier attempt Temporal gave up on, still running, records the step's taint
    // after this attempt first read it: the step still reports the taint.
    const lateExecution = 'bureau-late-taint@00000000-0000-4000-8000-000000000000';
    const lateTaint = {
      category: 'probe',
      detector: 'recall-probe',
      provenance: 'recalled-memory' as const,
      confidence: 0.95,
      at: 1,
      runId: lateExecution,
    };
    let taintRead = false;
    const lateStore: typeof store = {
      ...store,
      // The earlier attempt records the taint just after this attempt's first read of it.
      async getState(key) {
        if (key.includes('bureau-temporal/step-taint') && !taintRead) {
          taintRead = true;
          await createStepTaintRecord({
            store,
            tenant: savedResultTenant(scope, 'late-taint-owner'),
            executionId: lateExecution,
            step: 1,
          }).write(lateTaint);
          return undefined;
        }
        return store.getState(key);
      },
    };
    const lateOutcome = await new MockActivityEnvironment().run(
      retryActivities({ journalPath, store: lateStore }).bureauRetryingAgentStep,
      {
        scope,
        principal: 'late-taint-owner',
        agentName: 'goal',
        revision: retryDefinition.revision,
        executionId: lateExecution,
        step: 1,
        seed: 'Run goal.',
        pending: [],
      },
    );
    assert.deepEqual(lateOutcome.taint, lateTaint);

    // COR-3181: a step whose flagged recall's taint cannot be recorded fails without another
    // attempt, and runs no tool.
    await seedFlaggedRecall(replacementMemory.memory, scope, 'unrecorded-taint-owner');
    const unrecordedTaint = retryActivities({
      journalPath,
      store,
      memory: replacementMemory.memory,
      refuseClaim: (key) => key.includes('bureau-temporal/step-taint'),
    });
    await assert.rejects(
      new MockActivityEnvironment().run(unrecordedTaint.bureauRetryingAgentStep, {
        scope,
        principal: 'unrecorded-taint-owner',
        agentName: TAINT_CRASH_AGENT,
        revision: retryDefinition.revision,
        executionId: 'bureau-unrecorded-taint@00000000-0000-4000-8000-000000000000',
        step: 1,
        seed: `Run ${TAINT_CRASH_AGENT}.`,
        pending: [],
      }),
      (error: unknown) => {
        assert(error instanceof ApplicationFailure);
        assert.equal(error.type, STEP_FAILURES.taintUnrecorded);
        assert.equal(error.nonRetryable, true);
        return true;
      },
    );
    assert.equal(replacementFlags, 1);
    assert.equal(effectsOf(TAINT_CHARGE).length, 1);

    // AC7: replaying the recovered Run offline repeats no effect.
    const effects = readEffects(journalPath);
    await Worker.runReplayHistory(
      { workflowsPath },
      recovered.history,
      handle(recovered.run).workflowId,
    );
    assert.deepEqual(readEffects(journalPath), effects);
  } finally {
    await Promise.all([crashBureau.dispose(), localBureau.dispose()]);
  }
  process.stdout.write('Bureau Temporal step retries verified.\n');
} finally {
  for (const close of memoryClosers) close();
  await rm(directory, { recursive: true, force: true });
  await environment.teardown();
}
