import assert from 'node:assert/strict';

import { createBureau, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import {
  finalizeFreshAttemptHandoffArtifact,
  type FreshAttemptSourceResolver,
  type GenerateFunction,
  type Validator,
} from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-goals';
const scope = 'corvidae-goals';
const principal = 'operator';
const attemptPattern = /^bureau-[0-9a-f]{64}@[0-9a-f-]{36}$/;
const actor = 'operator:test';

/** Each agent's scripted replies, one per attempt, and what each attempt was asked. */
const scripts: Record<string, string[]> = {
  continuer: ['nope', 'done'],
  refuser: ['nope', 'nope'],
  forker: ['nope', 'nope', 'done'],
  fresher: ['nope', 'done'],
  restarter: ['nope', 'done'],
  checked: ['done'],
  held: ['done'],
  unowned: ['done'],
};
const seen: Record<string, string[][]> = {};

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: { type?: string; text?: string }) => (part.type === 'text' ? part.text : ''))
      .join('');
  }
  return '';
}

function scripted(agentName: string): GenerateFunction {
  return async ({ conversation, step }) => {
    const asked = conversation
      .getMessages()
      .map((message) => `${message.role}: ${text(message.content)}`);
    if (step === 0) (seen[agentName] ??= []).push(asked);
    const replies = scripts[agentName] ?? [];
    const attempt = (seen[agentName]?.length ?? 1) - 1;
    return { content: replies[attempt] ?? 'nope', toolCalls: [] };
  };
}

/** Passes an attempt that said `done`; asks for `done` otherwise. */
function checker(version: string): Validator {
  return {
    identity: { name: 'checker', version },
    determinism: 'deterministic',
    validate: (input) =>
      input.result.content.includes('done')
        ? { kind: 'pass', evidence: [] }
        : { kind: 'fail', feedback: 'say done', evidence: [], retryable: true },
  };
}

const at = new Date();
const artifact = await finalizeFreshAttemptHandoffArtifact({
  artifactId: 'handoff-1',
  revision: 1,
  objective: 'Make the check pass.',
  successRevision: 'check#1',
  constraints: ['Say done.'],
  completedWork: ['Tried once.'],
  validatedFacts: [],
  evidenceReferences: [],
  knownFailures: [],
  unresolvedQuestions: [],
  nextRequestedAction: 'Say the word done.',
  allowedCarryForwardContext: [],
  producer: { agentName: 'fresher', runId: 'source:0', sessionId: 'source' },
  sourceRunOrAttempt: { sessionId: 'source', runId: 'source:0', sequence: 0 },
  timestamp: at.toISOString(),
  lineage: { sourceRevision: 1 },
  provenance: { producedAt: at.toISOString(), producingActor: actor },
});
const resolveFreshAttemptSource: FreshAttemptSourceResolver = () => ({
  epoch: {
    epochId: 'epoch-1',
    sources: [],
    baselineDigest: '0'.repeat(16),
    firstConsumedBy: { runId: 'source:0', step: 0, attempt: 0 },
  },
  permittedActors: [actor],
});

const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) =>
    scripts[name] === undefined
      ? undefined
      : {
          revision: `${name}-r1`,
          maximumSteps: 2,
          reviewBeforeStart: name === 'held' || name === 'unowned',
        },
  resolveFreshAttemptSource,
  // Only `collide` may start an attempt directly, the way a host without goal control does.
  authorizeGoalAttempt: (_scope, _owner, goalId) =>
    goalId === 'collide' ? { name: 'checker', version: '1' } : undefined,
});

/** The Worker's check: `denied` may not run, and `unavailable` pinned the version no Worker has. */
const between = Promise.withResolvers<void>();
const stuckAsked = Promise.withResolvers<void>();
let restarterChecks = 0;
function activities(beforeRestart: boolean) {
  return createTemporalSessionActivities({
    resolveAgent: (request) =>
      scripts[request.agentName] === undefined
        ? undefined
        : { generate: scripted(request.agentName) },
    resolveValidator: ({ attempt }) =>
      attempt.validator.version === '1' ? checker('1') : undefined,
    authorizeGoalAttempt: (_scope, owner, goalId) => {
      if (owner === 'denied') return undefined;
      if (goalId === 'stuck') {
        // The owner's authority cannot be read, so the check is retried until it can.
        stuckAsked.resolve();
        throw new Error('The owner directory is unreachable.');
      }
      if (goalId === 'restarter' && beforeRestart && (restarterChecks += 1) > 1) {
        // The goal is between its attempts: this Worker stops here, and the next one goes on.
        between.resolve();
        throw new Error('This Worker is shutting down.');
      }
      return { name: 'checker', version: goalId === 'unavailable' ? '2' : '1' };
    },
  });
}

/** The Bureau's catalog holds no agents, so a goal names the Worker's agents untyped. */
const request = (goalRunId: string, agentName: string, extra: object = {}) =>
  ({
    goalRunId,
    agentName,
    prompt: 'work',
    identity: { name: goalRunId, version: '1' },
    validator: { name: 'checker', version: '1' },
    bounds: { maximumAttempts: 3 },
    retryPolicy: { retryOn: ['validator-fail-retryable'] },
    principal,
    ...extra,
  }) as never;

async function ended(bureau: Bureau, goalRunId: string, owner = principal) {
  let goal = await bureau.goals.get(goalRunId, { principal: owner });
  await waitUntil(
    async () => {
      goal = await bureau.goals.get(goalRunId, { principal: owner });
      return (
        goal !== undefined && ['succeeded', 'exhausted', 'failed', 'canceled'].includes(goal.status)
      );
    },
    { message: `goal ${goalRunId} to end` },
  );
  assert(goal !== undefined);
  return goal;
}

const bureauOptions = { id: scope, execution, validators: [checker('1'), checker('2')] };

try {
  const workerA = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: activities(true),
  });
  await workerA.runUntil(async () => {
    const bureau = await createBureau(bureauOptions);
    try {
      assert.equal(bureau.execution.capabilities.goal, 'supported');

      // AC1, AC3, AC7 (continue): a rejected attempt is followed by one the validator accepts.
      const created = await bureau.goals.create(request('continuer', 'continuer'));
      assert.equal(created.outcome, 'created');
      const continued = await ended(bureau, 'continuer');
      assert.equal(continued.status, 'succeeded');
      assert.equal(continued.terminalReason, 'validator-passed');
      assert.deepEqual(
        continued.attempts.map(({ status, validation }) => [status, validation?.outcome.kind]),
        [
          ['failed', 'fail'],
          ['passed', 'pass'],
        ],
      );
      for (const attempt of continued.attempts) assert.match(attempt.runId, attemptPattern);
      assert.deepEqual(seen['continuer'], [
        ['user: work'],
        ['user: work', 'assistant: nope', 'user: say done'],
      ]);
      // A repeated create is the same goal; another request under the same ID conflicts.
      assert.deepEqual(await bureau.goals.create(request('continuer', 'continuer')), {
        outcome: 'existing',
        goal: continued,
        controller: { status: 'not-needed' },
      });
      const conflicting = await bureau.goals.create(
        request('continuer', 'continuer', { prompt: 'other' }),
      );
      assert.equal(conflicting.outcome, 'conflict');

      // AC2: a goal its validator never accepts stops at its attempt limit, as on Weft.
      await bureau.goals.create(request('refuser', 'refuser', { bounds: { maximumAttempts: 2 } }));
      const exhausted = await ended(bureau, 'refuser');
      assert.equal(exhausted.status, 'exhausted');
      assert.equal(exhausted.terminalReason, 'attempt-limit-reached');
      assert.equal(exhausted.attempts.length, 2);

      // AC7: fork-from-baseline retries see attempt 0 and never a later attempt.
      await bureau.goals.create(
        request('forker', 'forker', {
          conversationPolicy: { kind: 'fork-from-baseline', throughRun: 0 },
        }),
      );
      const forked = await ended(bureau, 'forker');
      assert.equal(forked.status, 'succeeded');
      const retry = ['user: work', 'assistant: nope', 'user: work\n\nsay done'];
      assert.deepEqual(seen['forker'], [['user: work'], retry, retry]);

      // AC7: fresh-from-artifact retries start from the instructions and the artifact alone.
      await bureau.goals.create(
        request('fresher', 'fresher', {
          conversationPolicy: { kind: 'fresh-from-artifact', artifact },
          instructions: 'Be careful.',
        }),
      );
      const freshened = await ended(bureau, 'fresher');
      assert.equal(freshened.status, 'succeeded');
      const fresh = seen['fresher']?.[1];
      assert(fresh !== undefined);
      assert.equal(fresh.length, 3);
      assert.equal(fresh[0], 'system: Be careful.');
      assert(fresh[1]?.includes('Make the check pass.'));
      assert.equal(fresh[2], 'user: work');
      assert(!fresh.join('\n').includes('nope'));

      // AC7: a budget a goal on Temporal does not keep is refused by name and starts nothing.
      await assert.rejects(
        () =>
          bureau.goals.create(
            request('budgeted', 'checked', {
              bounds: { maximumAttempts: 2, maximumTotalSteps: 9 },
            }),
          ),
        { code: 'UNSUPPORTED_CAPABILITY' },
      );
      assert.equal(await bureau.goals.get('budgeted', { principal }), undefined);

      // AC4: an owner the Worker's check refuses starts no attempt.
      await bureau.goals.create(request('denied', 'checked', { principal: 'denied' }));
      const denied = await ended(bureau, 'denied', 'denied');
      assert.equal(denied.status, 'failed');
      assert.equal(denied.terminalReason, 'attempt-run-failed');
      assert.deepEqual(denied.attempts, []);
      assert.equal(seen['checked'], undefined);
      // AC4: a pinned validator no Worker has ends the goal by name after its one attempt.
      await bureau.goals.create(
        request('unavailable', 'checked', { validator: { name: 'checker', version: '2' } }),
      );
      const unavailable = await ended(bureau, 'unavailable');
      assert.equal(unavailable.status, 'failed');
      assert.equal(unavailable.terminalReason, 'validator-infrastructure-error');
      assert.equal(unavailable.attempts.length, 1);

      // An attempt started directly holds the Workflow ID of the goal's first attempt, so the goal
      // ends by name instead of adopting a Run it did not start.
      const driver = execution(scope);
      assert(driver.startGoalAttempt);
      const direct = await driver.startGoalAttempt({
        agentName: 'checked',
        principal,
        goalId: 'collide',
        attemptIndex: 0,
        input: 'work',
      });
      assert.equal(direct.status, 'admitted');
      await bureau.goals.create(request('collide', 'checked'));
      const collided = await ended(bureau, 'collide');
      assert.equal(collided.status, 'failed');
      assert.equal(collided.terminalReason, 'attempt-run-failed');
      assert.deepEqual(collided.attempts, []);

      // A goal created with no owner is read, and canceled, with none as soon as it exists.
      await bureau.goals.create(request('unowned', 'unowned', { principal: undefined }));
      const unowned = await bureau.goals.get('unowned');
      assert.equal(unowned?.principal, 'anonymous:local');
      const unownedCancel = await bureau.goals.cancel('unowned');
      assert.equal(unownedCancel.outcome, 'canceled');
      assert.equal(await bureau.goals.active('unowned'), undefined);

      // A cancel interrupts a goal waiting for a Worker to read its owner's authority.
      await bureau.goals.create(request('stuck', 'checked'));
      await stuckAsked.promise;
      const stuckCancel = await bureau.goals.cancel('stuck', { principal });
      assert.equal(stuckCancel.outcome, 'canceled');
      assert(stuckCancel.outcome === 'canceled');
      assert.deepEqual(stuckCancel.goal.attempts, []);

      // AC3: a canceled goal stops its running attempt and starts no other.
      await bureau.goals.create(request('held', 'held'));
      await waitUntil(
        async () => {
          const active = await bureau.goals.active('held', { principal });
          return active?.kind === 'attempt' && active.runStatus === 'RUNNING';
        },
        { message: 'the held attempt to run' },
      );
      // AC5: another principal cannot read, list or cancel the goal.
      assert.equal(await bureau.goals.get('held', { principal: 'intruder' }), undefined);
      assert.deepEqual(await bureau.goals.list({ principal: 'intruder' }), []);
      assert.deepEqual(await bureau.goals.cancel('held', { principal: 'intruder' }), {
        outcome: 'not-found',
      });
      const canceled = await bureau.goals.cancel('held', { principal, reason: 'enough' });
      assert.equal(canceled.outcome, 'canceled');
      assert(canceled.outcome === 'canceled');
      assert.equal(canceled.goal.terminalReason, 'goal-canceled');
      assert.deepEqual(
        canceled.goal.attempts.map(({ status }) => status),
        ['aborted'],
      );
      const [attemptWorkflow, attemptRun] = canceled.goal.attempts[0]?.runId.split('@') ?? [];
      assert(attemptWorkflow !== undefined);
      const attemptState = await environment.client.workflow
        .getHandle(attemptWorkflow, attemptRun)
        .describe();
      assert.equal(attemptState.status.name, 'CANCELLED');
      // `list` reads visibility, which can trail the goal's start.
      await waitUntil(
        async () => {
          const listed = await bureau.goals.list({ principal });
          return listed.some(({ goalRunId }) => goalRunId === 'held');
        },
        { message: 'the owner to list the held goal' },
      );

      // AC6: a goal whose host and Worker stop between its attempts.
      await bureau.goals.create(request('restarter', 'restarter'));
      await between.promise;
    } finally {
      await bureau.dispose();
    }
  });

  const workerB = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: activities(false),
  });
  const histories = await workerB.runUntil(async () => {
    const bureau = await createBureau(bureauOptions);
    try {
      const restarted = await ended(bureau, 'restarter');
      assert.equal(restarted.status, 'succeeded');
      assert.equal(restarted.attempts.length, 2);
      // The finished attempt was not run again: each attempt asked the model once.
      assert.equal(seen['restarter']?.length, 2);
      const again = await bureau.goals.create(request('restarter', 'restarter'));
      assert.equal(again.outcome, 'existing');
      const goal = await bureau.goals.get('continuer', { principal });
      assert(goal !== undefined);
      const controllers = environment.client.workflow.list({
        query: `WorkflowType = 'bureauGoalController'`,
      });
      const recorded = [];
      for await (const info of controllers) {
        const handle = environment.client.workflow.getHandle(info.workflowId, info.runId);
        recorded.push({ workflowId: info.workflowId, history: await handle.fetchHistory() });
      }
      for (const attempt of goal.attempts) {
        const [workflowId, runId] = attempt.runId.split('@');
        assert(workflowId !== undefined);
        const handle = environment.client.workflow.getHandle(workflowId, runId);
        recorded.push({ workflowId, history: await handle.fetchHistory() });
      }
      return recorded;
    } finally {
      await bureau.dispose();
    }
  });
  // AC8: the controllers and the attempts replay on the current Workflow code.
  assert(histories.length >= 9);
  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
  }
  process.stdout.write('Bureau Temporal goals verified.\n');
} finally {
  await environment.teardown();
}
