import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';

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
import { Context } from '@temporalio/activity';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { z } from 'zod';

const workflowsPath = process.argv[2];
assert(workflowsPath);
/** Every Worker here, and the replay, runs the race interceptor, so its histories replay. */
const interceptors = {
  workflowModules: [join(dirname(workflowsPath), 'session-goal-race-interceptor.test-support.ts')],
};
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-goals';
const scope = 'corvidae-goals';
const principal = 'operator';
const attemptPattern = /^bureau-[0-9a-f]{64}@[0-9a-f-]{36}$/;
const actor = 'operator:test';
const began = performance.now();
/** A progress line on stderr, which the test prints when the scenario hangs. */
const note = (text: string) => {
  process.stderr.write(`[+${((performance.now() - began) / 1000).toFixed(1)}s] ${text}\n`);
};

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
  racer: ['done'],
  configured: ['all finished'],
  timed: ['done'],
  patient: ['done'],
  chance: ['done'],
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

/** Passes an attempt that says the word its goal configured. */
const worded: Validator = {
  identity: { name: 'worded', version: '1' },
  determinism: 'deterministic',
  configuration: z.object({ word: z.string() }),
  validate: (input) => {
    const { word } = input.configuration as { word: string };
    return input.result.content.includes(word)
      ? { kind: 'pass', evidence: [] }
      : { kind: 'fail', feedback: `say ${word}`, evidence: [], retryable: false };
  },
};

/** Never settles on its own: only the goal's validator timeout ends it. */
const unending: Validator = {
  identity: { name: 'unending', version: '1' },
  determinism: 'deterministic',
  validate: (_input, signal) =>
    new Promise((resolve) => {
      signal.addEventListener(
        'abort',
        () => resolve({ kind: 'fail', feedback: 'stopped', evidence: [], retryable: false }),
        { once: true },
      );
    }),
};

/** A check that may answer differently each time. */
const chancy: Validator = {
  identity: { name: 'chancy', version: '1' },
  determinism: 'stochastic',
  validate: () => ({ kind: 'pass', evidence: [] }),
};

/** The validator each goal the Worker checks pins, by its ID; `checker` otherwise. */
const pinnedValidators: Record<string, Validator> = {
  configured: worded,
  timed: unending,
  chance: chancy,
};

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
          reviewBeforeStart: name === 'held' || name === 'unowned' || name === 'racer',
        },
  resolveFreshAttemptSource,
  // Only `collide` may start an attempt directly, the way a host without goal control does.
  authorizeGoalAttempt: (_scope, _owner, goalId) =>
    goalId === 'collide' ? { name: 'checker', version: '1' } : undefined,
});

/** Attempt histories read before the Worker restart, replayed with the rest at the end. */
const recordedEarlier: {
  workflowId: string;
  history: Parameters<typeof Worker.runReplayHistory>[1];
}[] = [];

/** The Worker's check: `denied` may not run, and `unavailable` pinned the version no Worker has. */
const between = Promise.withResolvers<void>();
const stuckAsked = Promise.withResolvers<void>();
/** Each check of the restarter goal's owner: the Worker that made it, and its Activity attempt. */
const restarterChecks: { worker: 'A' | 'B'; attempt: number }[] = [];
function activities(beforeRestart: boolean) {
  return createTemporalSessionActivities({
    resolveAgent: (request) =>
      scripts[request.agentName] === undefined
        ? undefined
        : { generate: scripted(request.agentName) },
    resolveValidator: ({ attempt }) =>
      attempt.validator.version !== '1'
        ? undefined
        : (Object.values(pinnedValidators).find(
            ({ identity }) => identity.name === attempt.validator.name,
          ) ?? checker('1')),
    authorizeGoalAttempt: async (_scope, owner, goalId) => {
      if (owner === 'denied') return undefined;
      if (goalId === 'stuck') {
        // The owner's authority cannot be read, so the check is retried until it can.
        stuckAsked.resolve();
        throw new Error('The owner directory is unreachable.');
      }
      if (goalId === 'restarter') {
        const worker = beforeRestart ? 'A' : 'B';
        const { attempt } = Context.current().info;
        restarterChecks.push({ worker, attempt });
        note(`restarter: Worker ${worker} checks the owner's authority, attempt ${attempt}`);
        if (beforeRestart && restarterChecks.length > 1) {
          // The goal is between its attempts: this Worker stops here, and the next one goes on.
          // The check lasts until the stop cancels it, so the Activity's one retry is the next
          // Worker's. A check that failed at once would be retried here for as long as this
          // Worker took to stop, each retry after twice the wait of the one before, up to a
          // minute, and the next Worker would wait out the last of those.
          between.resolve();
          await Context.current().cancelled;
        }
      }
      const pinned = Object.hasOwn(pinnedValidators, goalId) ? pinnedValidators[goalId] : undefined;
      if (pinned !== undefined) return pinned.identity;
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
  note(`waiting for goal ${goalRunId} to end`);
  let shown = '';
  await waitUntil(
    async () => {
      goal = await bureau.goals.get(goalRunId, { principal: owner });
      const active = await bureau.goals.active(goalRunId, { principal: owner });
      const state = JSON.stringify({
        status: goal?.status,
        revision: goal?.revision,
        attempts: goal?.attempts.map(({ status }) => status),
        active,
      });
      if (state !== shown) note(`goal ${goalRunId}: ${(shown = state)}`);
      return (
        goal !== undefined && ['succeeded', 'exhausted', 'failed', 'canceled'].includes(goal.status)
      );
    },
    { message: `goal ${goalRunId} to end` },
  );
  assert(goal !== undefined);
  return goal;
}

/** The names of a Workflow's history events, in order, such as `activityTaskScheduled`. */
async function eventNames(handle: ReturnType<typeof environment.client.workflow.getHandle>) {
  const history = await handle.fetchHistory();
  return (history.events ?? []).flatMap((event) =>
    Object.entries(event)
      .filter(
        ([key, value]) => key.endsWith('EventAttributes') && value !== null && value !== undefined,
      )
      .map(([key]) => key.slice(0, -'EventAttributes'.length)),
  );
}

/** A Workflow's history event names, once `ready` holds for them. */
async function eventsOnceSettled(
  handle: ReturnType<typeof environment.client.workflow.getHandle>,
  ready: (names: readonly string[]) => boolean,
): Promise<string[]> {
  let names: string[] = [];
  await waitUntil(
    async () => {
      names = await eventNames(handle);
      return ready(names);
    },
    { message: `${handle.workflowId} to reach the awaited point` },
  );
  return names;
}

/**
 * The `racer` goal's controller, once it holds its attempt's start: its owner's check has
 * answered and its Workflow Task has completed without starting the attempt, which the
 * interceptor holds until the controller takes the goal's cancel.
 */
async function racerController() {
  let found: ReturnType<typeof environment.client.workflow.getHandle> | undefined;
  await waitUntil(
    async () => {
      for await (const info of environment.client.workflow.list({
        query: `WorkflowType = 'bureauGoalController' AND ExecutionStatus = 'Running'`,
      })) {
        const identity = info.memo?.['bureauGoal'] as { goalRunId?: unknown } | undefined;
        if (identity?.goalRunId !== 'racer') continue;
        const handle = environment.client.workflow.getHandle(info.workflowId, info.runId);
        const names = await eventNames(handle);
        if (
          names.includes('activityTaskCompleted') &&
          !names.includes('startChildWorkflowExecutionInitiated') &&
          names.at(-1) === 'workflowTaskCompleted'
        ) {
          found = handle;
        }
      }
      return found !== undefined;
    },
    { message: "the racer goal's controller to hold its attempt's start" },
  );
  assert(found !== undefined);
  return found;
}

const bureauOptions = {
  id: scope,
  execution,
  validators: [checker('1'), checker('2'), worded, unending, chancy],
};

try {
  const workerA = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    interceptors,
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

      // AC7: each budget a goal on Temporal does not keep is refused by name and starts nothing.
      for (const budget of [
        { maximumTotalSteps: 9 },
        { maximumTotalDurationMs: 60_000 },
        { maximumTotalTokens: 1_000 },
        { maximumTotalCostUsd: 1 },
      ]) {
        const [bound] = Object.keys(budget);
        assert(bound !== undefined);
        await assert.rejects(
          () =>
            bureau.goals.create(
              request('budgeted', 'checked', { bounds: { maximumAttempts: 2, ...budget } }),
            ),
          (error: unknown) =>
            error instanceof Error &&
            (error as { code?: string }).code === 'UNSUPPORTED_CAPABILITY' &&
            error.message.includes(bound),
        );
      }
      assert.equal(await bureau.goals.get('budgeted', { principal }), undefined);

      // The validator runs with the configuration the catalog parsed, as on Weft.
      const refusedConfiguration = await bureau.goals.create(
        request('configured', 'configured', {
          validator: { name: 'worded', version: '1', configuration: { word: 7 } },
        }),
      );
      assert.equal(refusedConfiguration.outcome, 'rejected');
      assert(refusedConfiguration.outcome === 'rejected');
      assert.equal(refusedConfiguration.code, 'invalid-configuration');
      await bureau.goals.create(
        request('configured', 'configured', {
          validator: { name: 'worded', version: '1', configuration: { word: 'finished' } },
        }),
      );
      const configured = await ended(bureau, 'configured');
      assert.equal(configured.status, 'succeeded');
      assert.deepEqual(configured.validatorConfiguration, { word: 'finished' });
      // A validator that does not settle ends at the goal's validator timeout, as on Weft.
      await bureau.goals.create(
        request('timed', 'timed', {
          validator: { name: 'unending', version: '1' },
          validatorTimeoutMs: 50,
        }),
      );
      const timed = await ended(bureau, 'timed');
      assert.equal(timed.status, 'failed');
      const timedOut = timed.attempts[0]?.validation?.outcome;
      assert.equal(timedOut?.kind, 'error');
      assert(timedOut?.kind === 'error');
      assert.equal(timedOut.error.kind, 'timeout');
      // A validator timeout longer than the five minutes a session Activity may run is the one that
      // ends the validator, as on Weft: its validation Activity may run that long and a minute more,
      // so the verdict is recorded rather than lost to the Activity's own timeout.
      await bureau.goals.create(
        request('patient', 'patient', { validatorTimeoutMs: 10 * 60 * 1000 }),
      );
      const patient = await ended(bureau, 'patient');
      assert.equal(patient.status, 'succeeded');
      assert.equal(patient.attempts[0]?.validation?.outcome.kind, 'pass');
      const [patientWorkflow, patientRun] = patient.attempts[0]?.runId.split('@') ?? [];
      assert(patientWorkflow !== undefined);
      const patientHistory = await environment.client.workflow
        .getHandle(patientWorkflow, patientRun)
        .fetchHistory();
      const validation = patientHistory.events?.find(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          'bureauValidateGoalAttempt',
      )?.activityTaskScheduledEventAttributes;
      assert.equal(validation?.startToCloseTimeout?.seconds?.toString(), String(11 * 60));
      recordedEarlier.push({ workflowId: patientWorkflow, history: patientHistory });
      // A goal that set no validator timeout waits on its validator as Weft does, beyond the five
      // minutes a session Activity may run, while its heartbeat still catches a Worker that stopped.
      const [configuredWorkflow, configuredRun] = configured.attempts[0]?.runId.split('@') ?? [];
      assert(configuredWorkflow !== undefined);
      const configuredHistory = await environment.client.workflow
        .getHandle(configuredWorkflow, configuredRun)
        .fetchHistory();
      const unbounded = configuredHistory.events?.find(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          'bureauValidateGoalAttempt',
      )?.activityTaskScheduledEventAttributes;
      // Longer than the patient goal's validator, which may run for ten minutes and one more.
      assert(
        Number(unbounded?.startToCloseTimeout?.seconds) >
          Number(validation?.startToCloseTimeout?.seconds),
      );
      assert(Number(unbounded?.heartbeatTimeout?.seconds) > 0);
      recordedEarlier.push({ workflowId: configuredWorkflow, history: configuredHistory });
      // A goal that requires deterministic validation of a validator that is not ends before any
      // attempt, as on Weft.
      const chance = await bureau.goals.create(
        request('chance', 'chance', {
          validator: { name: 'chancy', version: '1' },
          requireDeterministicValidation: true,
        }),
      );
      assert.equal(chance.outcome, 'created');
      assert(chance.outcome === 'created');
      assert.equal(chance.goal.status, 'failed');
      assert.equal(chance.goal.terminalReason, 'unsupported-validation');
      assert.deepEqual(chance.controller, { status: 'not-needed' });
      const chanceEnded = await ended(bureau, 'chance');
      assert.equal(chanceEnded.terminalReason, 'unsupported-validation');
      assert.deepEqual(chanceEnded.attempts, []);
      assert.equal(seen['chance'], undefined);

      // A goal ID names one goal whoever owns it: another owner's create of it is a conflict
      // that shows them nothing, and a read with no principal finds the one goal.
      assert.deepEqual(
        await bureau.goals.create(request('continuer', 'continuer', { principal: 'other' })),
        { outcome: 'conflict' },
      );
      const unscoped = await bureau.goals.get('continuer');
      assert.equal(unscoped?.principal, principal);
      assert.equal(await bureau.goals.get('continuer', { principal: 'other' }), undefined);
      // An ended goal answers a stale revision as stale, before saying it is over, as on Weft.
      const staleCancel = await bureau.goals.cancel('continuer', {
        principal,
        expectedRevision: 0,
      });
      assert.equal(staleCancel.outcome, 'stale-revision');
      // The Bureau names a goal's owner from the engine that runs it.
      assert.equal(await bureau.ownerOf({ kind: 'goal', id: 'continuer' }), principal);
      // A resource that is not one rejects, never throws where it is asked.
      const noResource = bureau.ownerOf(null as never);
      await assert.rejects(noResource);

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
      note('unowned: waiting for its cancel');
      const unownedCancel = await bureau.goals.cancel('unowned');
      assert.equal(unownedCancel.outcome, 'canceled');
      // A trusted cancel records no caller, as on Weft.
      assert(unownedCancel.outcome === 'canceled');
      assert(unownedCancel.goal.cancellation !== undefined);
      assert.equal(unownedCancel.goal.cancellation.principal, undefined);
      assert.equal(await bureau.goals.active('unowned'), undefined);

      // A cancel that lands after the attempt's start command and before the attempt has started
      // still stops the attempt (COR-3187 correction 1). Temporal's own cancel of that start asks
      // to cancel an attempt that does not exist yet, which fails, and the start then succeeds:
      // the interceptor makes that interleaving, which load produced, certain.
      await bureau.goals.create(request('racer', 'racer'));
      note('racer: waiting for its attempt start to be held');
      const racer = await racerController();
      const racerCancel = bureau.goals.cancel('racer', { principal });
      try {
        const events = await eventsOnceSettled(racer, (names) => {
          const started = names.indexOf('childWorkflowExecutionStarted');
          return started >= 0 && names.indexOf('activityTaskScheduled', started) > started;
        });
        const started = events.indexOf('childWorkflowExecutionStarted');
        assert(
          events
            .slice(started, events.indexOf('activityTaskScheduled', started))
            .includes('requestCancelExternalWorkflowExecutionInitiated'),
          `The controller never asked its started attempt to stop: ${events.join(', ')}`,
        );
      } catch (error) {
        // Without the fix the cancel never returns: end the goal so the case reports its failure.
        await racer.terminate('The race case failed.');
        await racerCancel.catch(() => undefined);
        throw error;
      }
      const raced = await racerCancel;
      assert.equal(raced.outcome, 'canceled');
      assert(raced.outcome === 'canceled');
      assert.deepEqual(
        raced.goal.attempts.map(({ status }) => status),
        ['aborted'],
      );

      // A cancel interrupts a goal waiting for a Worker to read its owner's authority.
      await bureau.goals.create(request('stuck', 'checked'));
      note('stuck: waiting for a Worker to ask for its owner');
      await stuckAsked.promise;
      note('stuck: waiting for its cancel');
      const stuckCancel = await bureau.goals.cancel('stuck', { principal });
      assert.equal(stuckCancel.outcome, 'canceled');
      assert(stuckCancel.outcome === 'canceled');
      assert.deepEqual(stuckCancel.goal.attempts, []);

      // AC3: a canceled goal stops its running attempt and starts no other.
      await bureau.goals.create(request('held', 'held'));
      note('held: waiting for its attempt to run');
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
      note('held: waiting for its cancel');
      const canceled = await bureau.goals.cancel('held', { principal, reason: 'enough' });
      assert.equal(canceled.outcome, 'canceled');
      assert(canceled.outcome === 'canceled');
      assert.equal(canceled.goal.terminalReason, 'goal-canceled');
      // The cancellation records the caller who asked for it.
      assert.equal(canceled.goal.cancellation?.principal, principal);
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
      note('held: waiting for visibility to list it');
      await waitUntil(
        async () => {
          const listed = await bureau.goals.list({ principal });
          return listed.some(({ goalRunId }) => goalRunId === 'held');
        },
        { message: 'the owner to list the held goal' },
      );

      // AC6: a goal whose host and Worker stop between its attempts.
      await bureau.goals.create(request('restarter', 'restarter'));
      note('restarter: waiting for its second check on Worker A');
      await between.promise;
      note('restarter: Worker A stops between its attempts');
    } finally {
      await bureau.dispose();
    }
    note('Worker A: waiting for it to stop');
  });

  note('Worker A stopped');
  const workerB = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    interceptors,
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
      // Worker A checked each attempt once and was asked nothing while it stopped, so Worker B
      // took the check's first retry, however long Worker A took to stop.
      assert.deepEqual(restarterChecks, [
        { worker: 'A', attempt: 1 },
        { worker: 'A', attempt: 1 },
        { worker: 'B', attempt: 2 },
      ]);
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
  note('Worker B stopped');
  // AC8: the controllers and the attempts replay on the current Workflow code.
  assert(histories.length >= 9);
  const recorded = [...recordedEarlier, ...histories];
  note(`replaying ${recorded.length} histories`);
  // One replay Worker for them all, as building one for each history costs seconds under load.
  const replayed = [];
  for await (const result of Worker.runReplayHistories({ workflowsPath, interceptors }, recorded)) {
    replayed.push(result);
  }
  assert.equal(replayed.length, recorded.length);
  assert.deepEqual(
    replayed.filter((result) => result.error !== undefined),
    [],
  );
  process.stdout.write('Bureau Temporal goals verified.\n');
} finally {
  note('stopping the Temporal server');
  await environment.teardown();
}
