import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  AssetNotFoundError,
  createAssetService,
  createBureau,
  createMemoryAssetStorage,
  type AgentExecutionReference,
} from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { CancelledFailure, WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

const workflowsPath = process.argv[2];
assert(workflowsPath);
const recordedHistoryPath = process.argv[3];
assert(recordedHistoryPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-sessions';
const config = {
  client: environment.client,
  taskQueue,
  authorizeGoalAttempt: (bureau: string, owner: string, goal: string) =>
    bureau === 'corvidae-main' && owner === 'operator' && goal === 'fixture-goal'
      ? { name: 'fixture', version: 'v1' }
      : undefined,
  resolveAgent: (name: string) =>
    name === 'fixture'
      ? { revision: 'fixture-r1', maximumSteps: 3, reviewBeforeStart: true }
      : name === 'artifact'
        ? { revision: 'artifact-r1', maximumSteps: 2 }
        : undefined,
};
// COR-3190: the host's `bureau.assets` and the Worker's asset service share one storage.
const assetStorage = createMemoryAssetStorage();
const workerAssets = await createAssetService({ storage: assetStorage });
/** The bytes the artifact agent publishes, which only the asset storage may hold. */
const artifactText = 'Artifact bytes published from a Temporal step.';
const execution = createTemporalBureauExecution(config);
const scope = 'corvidae-main';
const host = () => createBureau({ id: scope, execution });
const principal = 'operator';
const effects: string[] = [];
const cleanup = Promise.withResolvers<void>();
const workStarted = Promise.withResolvers<void>();
/**
 * Releases the tool the `cancel` Run's second step runs, once the Run has taken its cancel. The
 * tool waits on this rather than on its abort signal, so how the Run ends never depends on the
 * cancel reaching the Activity, through a heartbeat, before the heartbeat times out.
 */
const cancelRelease = Promise.withResolvers<void>();

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

/** Every payload a value holds, decoded as text, so a history can be searched as it is stored. */
function payloadTexts(value: unknown): string[] {
  if (value instanceof Uint8Array) return [new TextDecoder().decode(value)];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(payloadTexts);
}

/**
 * Every tool result row a value holds: a conversation's `tool-result` messages and each step's
 * tool execution results, which name their tool and outcome.
 */
function toolResultRows(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [];
  const record = value as Record<string, unknown>;
  const row =
    record['role'] === 'tool-result' ||
    (typeof record['toolName'] === 'string' && typeof record['outcome'] === 'string');
  return [...(row ? [value] : []), ...Object.values(record).flatMap(toolResultRows)];
}

/** The tool result rows of every JSON payload a Workflow history holds. */
function historyToolResultRows(texts: readonly string[]): unknown[] {
  return texts.flatMap((text) => {
    try {
      return toolResultRows(JSON.parse(text));
    } catch {
      return [];
    }
  });
}

/**
 * COR-3190: a step's tool publishes an artifact through the Worker's asset service, and the owner
 * reads the same bytes and digest through the host's `bureau.assets`; another principal cannot,
 * and neither the committed result nor the Workflow history holds the bytes, only the reference.
 */
async function publishesArtifact() {
  const assetHost = await createBureau({
    id: scope,
    execution,
    assets: { storage: assetStorage },
  });
  try {
    const started = await assetHost.execution.start({
      principal,
      agentName: 'artifact',
      commandId: 'artifact',
      input: 'Publish the artifact.',
    });
    assert.equal(started.status, 'admitted');
    await handle(started.reference).result();
    const reading = await assetHost.execution.result(started.reference, principal);
    assert.equal(reading.status, 'completed');
    const [published] = reading.result.steps.flatMap((step) => step.results);
    assert.equal(published?.toolName, 'bureau:assets-publish');
    assert.equal(published.outcome, 'success');
    const answer = published.result as { status: string; assetId: string };
    // The tool's result is exactly the reference.
    assert.deepEqual(published.result, { status: 'ok', assetId: answer.assetId });
    const { assets } = assetHost;
    assert(assets);
    const digest = `sha256:${createHash('sha256').update(artifactText).digest('hex')}`;
    const resolved = await assets.resolve({ assetId: answer.assetId }, { id: principal });
    assert(resolved.content.kind === 'bytes');
    assert.equal(new TextDecoder().decode(resolved.content.bytes), artifactText);
    assert.equal(resolved.descriptor.digest, digest);
    const inspected = await assets.inspect(answer.assetId, { id: principal });
    assert.equal(inspected.digest, digest);
    await assert.rejects(
      assets.inspect(answer.assetId, { id: 'another-owner' }),
      AssetNotFoundError,
    );
    await assert.rejects(
      assets.resolve({ assetId: answer.assetId }, { id: 'another-owner' }),
      AssetNotFoundError,
    );
    // The model's call arguments keep the body in the encoding it sent, base64, as they do on
    // Weft, so the history holds it; no tool result row of the committed conversation, the
    // step results or the history holds it, in that encoding or decoded.
    const body = Buffer.from(artifactText).toString('base64');
    const texts = payloadTexts(await handle(started.reference).fetchHistory());
    assert(texts.some((text) => text.includes(body)));
    const committedRows = toolResultRows(reading.result);
    const historyRows = historyToolResultRows(texts);
    for (const rows of [committedRows, historyRows]) {
      const stored = JSON.stringify(rows);
      assert(stored.includes(answer.assetId));
      assert(!stored.includes(body));
      assert(!stored.includes(artifactText));
    }
  } finally {
    await assetHost.dispose();
  }
}

try {
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: createTemporalSessionActivities({
      resolveValidator: ({ attempt, principal: owner, scope: bureau }) => {
        assert.equal(bureau, scope);
        assert.equal(owner, principal);
        assert.deepEqual(attempt.validator, { name: 'fixture', version: 'v1' });
        return {
          identity: attempt.validator,
          validate(input) {
            assert.equal(input.goalRunId, 'fixture-goal');
            assert.equal(input.principal, principal);
            assert.equal(input.result.finishReason, 'stop-condition');
            assert.equal(input.result.content, 'Resumed with stored:goal');
            assert.equal(input.result.steps.length, 2);
            return { kind: 'pass', evidence: [{ source: 'fixture', detail: input.attemptId }] };
          },
        };
      },
      assets: workerAssets,
      resolveAgent(request) {
        if (request.agentName === 'artifact' && request.revision === 'artifact-r1') {
          return {
            generate: async ({ step }) =>
              step === 0
                ? {
                    content: '',
                    toolCalls: [
                      {
                        name: 'bureau__assets-publish',
                        arguments: {
                          base64: Buffer.from(artifactText).toString('base64'),
                          mediaType: 'text/plain',
                        },
                      },
                    ],
                  }
                : { content: 'Published.', toolCalls: [] },
          };
        }
        if (request.agentName !== 'fixture' || request.revision !== 'fixture-r1') return undefined;
        assert.equal(request.scope, scope);
        assert.equal(request.principal, principal);
        const store = createTool({
          name: 'store_fixture',
          description: 'Record the fixture value in the test effect log.',
          input: z.object({ value: z.string() }),
          execute: async ({ value }) => {
            if (value === 'cancel') {
              workStarted.resolve();
              try {
                await cancelRelease.promise;
              } finally {
                cleanup.resolve();
              }
            }
            effects.push(value);
            if (value === 'scheduled') return 1n;
            return `stored:${value}`;
          },
        });
        return {
          toolbox: createToolbox([store]),
          generate: async ({ conversation, step }) => {
            const messages = conversation.getMessages();
            const observed = messages.findLast((message) => message.role === 'tool-result');
            const value = observed?.toolResult?.content;
            const latest = messages.findLast((message) => message.role === 'user')?.content;
            if (latest === 'cancel') {
              const operation = step === 0 ? 'checkpoint-before-cancel' : 'cancel';
              return {
                content: '',
                toolCalls: [{ name: store.name, arguments: { value: operation } }],
              };
            }
            if (step > 0 && typeof value === 'string')
              return { content: `Resumed with ${value}`, toolCalls: [] };
            assert.equal(typeof latest, 'string');
            return { content: '', toolCalls: [{ name: store.name, arguments: { value: latest } }] };
          },
        };
      },
    }),
  });
  const replayable = await worker.runUntil(async () => {
    const bureau = await host();
    const other = await createBureau({ id: 'corvidae-other', execution });
    const resumed = await host();
    try {
      assert.deepEqual(resumed.execution.capabilities, {
        start: 'supported',
        input: 'supported',
        wait: 'supported',
        cancel: 'supported',
        result: 'supported',
        review: 'supported',
        schedule: 'supported',
        goalAttempt: 'supported',
        goal: 'supported',
        memory: 'supported',
        guardrails: 'supported',
        toolApproval: 'supported',
        expiringWait: 'unsupported',
        recurringSchedule: 'unsupported',
        childAgents: 'unsupported',
        tasks: 'unsupported',
        existingContext: 'supported',
      });
      const request = { principal, agentName: 'fixture', commandId: 'start', input: 'start' };
      const [started, retry] = await Promise.all([
        bureau.execution.start(request),
        resumed.execution.start(request),
      ]);
      assert.equal(started.status, 'admitted');
      assert.deepEqual(retry, started);
      const { reference } = started;
      assert.equal(started.receipt?.runId, reference.run.id);
      await assert.rejects(() => resumed.execution.start({ ...request, input: 'changed' }), {
        code: 'CONFLICT',
      });
      assert.deepEqual(await resumed.execution.result(reference, 'another-owner'), {
        status: 'not-found',
      });
      assert.deepEqual(await other.execution.cancel(reference, principal), { status: 'not-found' });
      assert.deepEqual(
        await resumed.execution.result(
          {
            ...reference,
            session: { ...reference.session, id: 'other' },
          },
          principal,
        ),
        { status: 'not-found' },
      );
      assert.deepEqual(await resumed.execution.result(reference, principal), {
        status: 'not-terminal',
      });

      const mailbox = { id: 'input', payload: 'queued', deliveryMode: 'queue', principal } as const;
      const input = await bureau.execution.input(reference, mailbox);
      assert.deepEqual(input, {
        status: 'recorded',
        admission: {
          outcome: 'admitted',
          receipt: {
            id: 'input',
            sessionId: reference.session.id,
            deliveryMode: 'queue',
            admissionSequence: 1,
            revision: 1,
            state: 'queued',
            admittedAt:
              input.status === 'recorded' && input.admission.outcome === 'admitted'
                ? input.admission.receipt.admittedAt
                : undefined,
          },
        },
      });
      const replay = await resumed.execution.input(reference, mailbox);
      assert.equal(replay.status, 'recorded');
      assert.equal(replay.admission.outcome, 'replayed');
      const changed = await resumed.execution.input(reference, { ...mailbox, payload: 'changed' });
      assert.equal(changed.status, 'recorded');
      assert.equal(changed.admission.outcome, 'conflict');
      const wait = await resumed.execution.wait(reference, principal);
      assert.equal(wait.status, 'waiting');
      assert(wait.review);
      assert.equal(wait.review.revision, 1);
      assert.equal(wait.waits[0]?.reviewId, wait.review.reviewId);
      const driver = resumed.execution;
      assert(driver.review);
      assert.deepEqual(
        await driver.review(reference, principal, {
          ...wait.review,
          id: 'approve',
          revision: 2,
          decision: 'approve',
        }),
        { status: 'review-mismatch' },
      );
      const decision = { ...wait.review, id: 'approve', decision: 'approve' } as const;
      assert.deepEqual(await driver.review(reference, 'another-owner', decision), {
        status: 'not-found',
      });
      assert.deepEqual(await driver.review(reference, principal, decision), {
        status: 'admitted',
        decision: 'approve',
      });
      const native = handle(reference);
      await native.result();
      assert.deepEqual(await driver.review(reference, principal, decision), {
        status: 'replayed',
        decision: 'approve',
      });
      assert.deepEqual(
        await driver.review(reference, principal, { ...decision, decision: 'deny' }),
        {
          status: 'conflict',
        },
      );
      const promoted = await resumed.execution.inputReceipt(reference, principal, mailbox.id);
      assert.equal(promoted.status, 'recorded');
      assert.equal(promoted.receipt.state, 'promoted');
      assert.equal(promoted.receipt.revision, 2);
      const after = await resumed.execution.input(reference, mailbox);
      assert.deepEqual(after, {
        status: 'recorded',
        admission: { outcome: 'replayed', receipt: promoted.receipt },
      });
      const reading = await resumed.execution.result(reference, principal);
      assert.equal(reading.status, 'completed');
      assert.equal(reading.result.content, 'Resumed with stored:queued');
      assert.equal(
        reading.result.conversation.getMessages().filter(({ content }) => content === 'queued')
          .length,
        1,
      );
      assert.deepEqual(
        reading.result.steps.map(({ step, runId }) => [step, runId]),
        [
          [1, reference.run.id],
          [2, reference.run.id],
        ],
      );
      assert.deepEqual(effects, ['queued']);

      const cancel = await bureau.execution.start({
        ...request,
        commandId: 'cancel',
        input: 'cancel',
      });
      assert.equal(cancel.status, 'admitted');
      const cancelWait = await resumed.execution.wait(cancel.reference, principal);
      assert(cancelWait.status === 'waiting' && cancelWait.review !== undefined);
      const cancelWaitApproval = await driver.review(cancel.reference, principal, {
        ...cancelWait.review,
        id: 'approve',
        decision: 'approve',
      });
      assert.equal(cancelWaitApproval.status, 'admitted');
      await workStarted.promise;
      assert.deepEqual(await resumed.execution.cancel(cancel.reference, 'another-owner'), {
        status: 'not-found',
      });
      assert.deepEqual(await resumed.execution.cancel(cancel.reference, principal), {
        status: 'recorded',
        receipt: { receipt: 'cancel-requested' },
      });
      const canceled = handle(cancel.reference);
      // Once the Run has taken the cancel, a Workflow Task completed after its request, the
      // step's tool is released, so the Run ends canceled whether or not the cancel reached the
      // step's Activity first.
      await waitUntil(
        async () => {
          const history = await canceled.fetchHistory();
          const events = history.events ?? [];
          const requested = events.findIndex(
            (event) => event.workflowExecutionCancelRequestedEventAttributes != null,
          );
          return (
            requested !== -1 &&
            events
              .slice(requested)
              .some((event) => event.workflowTaskCompletedEventAttributes != null)
          );
        },
        { message: 'the canceled Run to take its cancel' },
      );
      cancelRelease.resolve();
      await assert.rejects(
        canceled.result(),
        (error: unknown) =>
          error instanceof WorkflowFailedError && error.cause instanceof CancelledFailure,
      );
      await cleanup.promise;
      assert.deepEqual(await resumed.execution.cancel(cancel.reference, principal), {
        status: 'recorded',
        receipt: { receipt: 'canceled' },
      });
      const canceledReading = await resumed.execution.result(cancel.reference, principal);
      assert.equal(canceledReading.status, 'ended');
      assert.equal(canceledReading.workflowStatus, 'cancelled');
      // The step the cancel interrupted commits only when its Activity finished before the
      // cancel reached it; either way the step before it is committed as it was.
      const canceledSteps = canceledReading.result.steps;
      assert(
        canceledSteps.length === 1 || canceledSteps.length === 2,
        String(canceledSteps.length),
      );
      assert(canceledSteps.every((committed) => !committed.final));
      const committedTools = canceledReading.result.conversation
        .getMessages()
        .filter((message) => message.role === 'tool-result')
        .map((message) => message.toolResult?.content);
      assert.deepEqual(
        committedTools,
        ['stored:checkpoint-before-cancel', 'stored:cancel'].slice(0, canceledSteps.length),
      );
      assert.deepEqual(effects, ['queued', 'checkpoint-before-cancel', 'cancel']);
      const schedule = driver.schedule;
      assert(schedule && driver.scheduleOccurrence);
      const scheduleRequest = {
        ...request,
        commandId: 'schedule',
        input: 'scheduled',
        at: '2026-01-01T00:00:01Z',
      };
      const scheduled = await schedule(scheduleRequest);
      assert.equal(scheduled.status, 'scheduled');
      assert.deepEqual(await schedule(scheduleRequest), scheduled);
      await assert.rejects(() => schedule({ ...scheduleRequest, input: 'changed schedule' }), {
        code: 'CONFLICT',
      });
      assert.deepEqual(await driver.scheduleOccurrence(scheduled.scheduleId, principal), {
        status: 'pending',
      });
      assert.deepEqual(await driver.scheduleOccurrence(scheduled.scheduleId, 'another-owner'), {
        status: 'not-found',
      });
      assert.deepEqual(
        await other.execution.scheduleOccurrence?.(scheduled.scheduleId, principal),
        { status: 'not-found' },
      );
      const nativeSchedule = environment.client.schedule.getHandle(scheduled.scheduleId);
      await nativeSchedule.backfill({
        start: new Date('2026-01-01T00:00:00Z'),
        end: new Date('2026-01-01T00:00:02Z'),
      });
      await waitUntil(
        async () => {
          const observed = await driver.scheduleOccurrence?.(scheduled.scheduleId, principal);
          return observed?.status === 'started';
        },
        {
          message: 'the native schedule to record its exact Workflow Run',
        },
      );
      const fired = await driver.scheduleOccurrence(scheduled.scheduleId, principal);
      assert.equal(fired.status, 'started');
      const scheduledRun = handle(fired.reference);
      const describedSchedule = await nativeSchedule.describe();
      const scheduledAction = describedSchedule.info.recentActions.at(-1)?.action.workflow;
      assert.equal(scheduledRun.workflowId, scheduledAction?.workflowId);
      const describedRun = await scheduledRun.describe();
      assert.equal(describedRun.runId, scheduledAction?.firstExecutionRunId);
      const scheduledWait = await resumed.execution.wait(fired.reference, principal);
      assert(scheduledWait.status === 'waiting' && scheduledWait.review !== undefined);
      const scheduledWaitApproval = await driver.review(fired.reference, principal, {
        ...scheduledWait.review,
        id: 'approve',
        decision: 'approve',
      });
      assert.equal(scheduledWaitApproval.status, 'admitted');
      await scheduledRun.result();
      const scheduleReading = await resumed.execution.result(fired.reference, principal);
      assert.equal(scheduleReading.status, 'completed');
      assert.equal(scheduleReading.result.content, 'Resumed with 1');
      const storedTool = scheduleReading.result.steps[0]?.results[0];
      assert.equal(storedTool?.result, '1');
      assert.equal(storedTool?.content, '1');
      await nativeSchedule.delete();
      assert.deepEqual(await driver.scheduleOccurrence(scheduled.scheduleId, principal), {
        status: 'not-found',
      });
      assert(driver.startGoalAttempt && driver.goalAttemptVerdict);
      const goal = {
        agentName: 'fixture',
        principal,
        goalId: 'fixture-goal',
        attemptIndex: 0,
        input: 'goal',
      };
      assert.deepEqual(await driver.startGoalAttempt({ ...goal, principal: 'another-owner' }), {
        status: 'not-found',
      });
      assert.deepEqual(await driver.startGoalAttempt({ ...goal, attemptIndex: 1 }), {
        status: 'unsupported',
      });
      const attempt = await driver.startGoalAttempt(goal);
      assert.equal(attempt.status, 'admitted');
      assert.deepEqual(await driver.startGoalAttempt(goal), attempt);
      assert.deepEqual(await driver.goalAttemptVerdict(attempt.reference, principal), {
        status: 'not-terminal',
      });
      assert.deepEqual(await driver.goalAttemptVerdict(attempt.reference, 'another-owner'), {
        status: 'not-found',
      });
      const attemptWait = await resumed.execution.wait(attempt.reference, principal);
      assert(attemptWait.status === 'waiting' && attemptWait.review !== undefined);
      const attemptWaitApproval = await driver.review(attempt.reference, principal, {
        ...attemptWait.review,
        id: 'approve',
        decision: 'approve',
      });
      assert.equal(attemptWaitApproval.status, 'admitted');
      await handle(attempt.reference).result();
      const validation = await driver.goalAttemptVerdict(attempt.reference, principal);
      assert.equal(validation.status, 'recorded');
      assert.deepEqual(validation.verdict.identity, { name: 'fixture', version: 'v1' });
      assert.equal(validation.verdict.outcome.kind, 'pass');
      const recorded = await native.fetchHistory();
      assert.equal(
        recorded.events?.filter((event) => event.activityTaskCompletedEventAttributes).length,
        2,
      );
      await publishesArtifact();
      return { history: recorded, workflowId: native.workflowId };
    } finally {
      await Promise.all([bureau.dispose(), other.dispose(), resumed.dispose()]);
    }
  });
  await Worker.runReplayHistory({ workflowsPath }, replayable.history, replayable.workflowId);
  // A history recorded by the released Bureau Temporal 0.1.0 must still replay on this Workflow.
  const released: unknown = JSON.parse(await readFile(recordedHistoryPath, 'utf8'));
  assert(typeof released === 'object' && released !== null);
  assert('workflowId' in released && typeof released.workflowId === 'string');
  assert('history' in released);
  await Worker.runReplayHistory({ workflowsPath }, released.history, released.workflowId);
  assert.deepEqual(effects, ['queued', 'checkpoint-before-cancel', 'cancel', 'scheduled', 'goal']);
  process.stdout.write('Bureau Temporal session verified.\n');
} finally {
  await workerAssets.shutdown();
  await environment.teardown();
}
