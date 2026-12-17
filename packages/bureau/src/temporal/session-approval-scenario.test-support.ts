/**
 * A Temporal session that holds a tool call for its owner's approval (COR-3182), against a real
 * Temporal server: the step that asks ends as a wait, the owner's decision is settled once as Weft
 * settles it, and neither a lost Activity result nor a killed Worker runs the call twice. The test
 * starts and kills the Activity Worker processes this scenario asks for.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  createAssetService,
  createBureau,
  createMemoryAssetStorage,
  type AgentExecutionReference,
  type Bureau,
} from '@lostgradient/bureau';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Context } from '@temporalio/activity';
import { ActivityFailure, ApplicationFailure, WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import type { ApprovalBindingPayload } from 'armorer';

import type { ReviewCommand, SessionActivities, StepRequest } from './contract';
import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  countOf,
  readJournal,
  savedResultFile,
} from './session-approval-fixtures.test-support';
import {
  APPROVAL_VERIFIED,
  APPROVAL_WORKER_DONE,
  APPROVAL_WORKER_KILL,
  APPROVAL_WORKER_START,
} from './session-approval-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
const parentInput = createInterface({ input: process.stdin });
const parentLines = parentInput[Symbol.asyncIterator]();
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
// The journal and both stores live outside every Worker process.
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-approval-'));
const journalPath = join(directory, 'journal.json');
const approvalPath = join(directory, 'approvals.json');
const savedPath = join(directory, 'saved-results.json');
const scope = 'corvidae-approval';
const principal = 'operator';
const connection = environment.nativeConnection;
const approvals = approvalStore(approvalPath, journalPath);
const savedResults = savedResultFile(savedPath);
const assets = await createAssetService({ storage: createMemoryAssetStorage() });

/** Asks the test for a Worker process, or to kill the last one, and waits until it is done. */
async function askTest(line: string): Promise<void> {
  process.stdout.write(`${line}\n`);
  const answer = await parentLines.next();
  assert.equal(answer.value, APPROVAL_WORKER_DONE);
}

function bureauOn(taskQueue: string): Promise<Bureau> {
  return createBureau({
    id: scope,
    execution: createTemporalBureauExecution({
      client: environment.client,
      taskQueue,
      resolveAgent: (name) =>
        (APPROVAL_AGENTS as readonly string[]).includes(name) ? approvalDefinition : undefined,
    }),
  });
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

const count = (event: string) => countOf(journalPath, event);
/** What the generation of session `id`'s second step saw as its last tool result. */
const seenBy = (id: string) =>
  readJournal(journalPath)
    .filter((event) => event.startsWith(`seen:${id}:`))
    .map((event) => event.slice(`seen:${id}:`.length));

/** Whether a request is for the session whose input, and so whose calls' `id`, is `id`. */
const forSession = (request: StepRequest, id: string) =>
  JSON.stringify(request.seed).includes(`"${id}"`);

/** The scenario's Activities, losing the result of the first attempt of the named sessions. */
function lossyActivities(): SessionActivities {
  const real = approvalActivities({ journalPath, approvals, savedResults });
  const lose = <Request extends StepRequest, Result>(
    run: (request: Request) => Promise<Result>,
    ids: readonly string[],
  ) => {
    return async (request: Request): Promise<Result> => {
      const result = await run(request);
      if (Context.current().info.attempt === 1 && ids.some((id) => forSession(request, id))) {
        throw new Error('The Worker lost the Activity’s result.');
      }
      return result;
    };
  };
  return {
    ...real,
    bureauApprovalAgentStep: lose(real.bureauApprovalAgentStep, ['lost-ask']),
    bureauSettleToolApproval: lose(real.bureauSettleToolApproval, ['lost-safe', 'lost-unsafe']),
  };
}

try {
  const local = await bureauOn('corvidae-approval-local');
  const lossy = await bureauOn('corvidae-approval-lossy');
  const crash = await bureauOn('corvidae-approval-crash');
  const workers = await Promise.all([
    Worker.create({
      connection,
      taskQueue: 'corvidae-approval-local',
      workflowsPath,
      // With an asset service too, so its tools join a toolbox that still signs its approvals.
      activities: approvalActivities({ journalPath, approvals, savedResults, assets }),
    }),
    Worker.create({
      connection,
      taskQueue: 'corvidae-approval-lossy',
      workflowsPath,
      activities: lossyActivities(),
    }),
    // Its Activities run in the processes the test starts and kills, and then in this one.
    Worker.create({ connection, taskQueue: 'corvidae-approval-crash', workflowsPath }),
  ]);
  const [localWorker, lossyWorker, crashWorkflows] = workers;
  const start = async (bureau: Bureau, agentName: string, id: string) => {
    const started = await bureau.execution.start({
      principal,
      agentName,
      commandId: id,
      input: id,
    });
    assert.equal(started.status, 'admitted');
    return started.reference;
  };
  /** The Run's wait, once it holds a tool call for approval. */
  const held = async (bureau: Bureau, reference: AgentExecutionReference) => {
    let wait: Awaited<ReturnType<Bureau['execution']['wait']>> | undefined;
    await waitUntil(
      async () => {
        wait = await bureau.execution.wait(reference, principal);
        return wait.status === 'waiting' && wait.waits[0]?.kind === 'tool-approval';
      },
      { message: `${reference.run.id} to hold a call for approval` },
    );
    assert(wait?.status === 'waiting' && wait.review !== undefined);
    return { waits: wait.waits, review: wait.review };
  };
  const decide = (
    bureau: Bureau,
    reference: AgentExecutionReference,
    command: ReviewCommand,
    by = principal,
  ) => {
    assert(bureau.execution.review);
    return bureau.execution.review(reference, by, command);
  };
  const approve = async (bureau: Bureau, reference: AgentExecutionReference, id: string) => {
    const { review } = await held(bureau, reference);
    assert.deepEqual(
      await decide(bureau, reference, {
        id: `${id}/approve`,
        reviewId: review.reviewId,
        revision: review.revision,
        decision: 'approve',
        ...(review.arguments === undefined ? {} : { arguments: review.arguments }),
      }),
      { status: 'admitted', decision: 'approve' },
    );
  };
  const verified = (name: string) => process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);

  await localWorker.runUntil(() =>
    lossyWorker.runUntil(() =>
      crashWorkflows.runUntil(async () => {
        // AC1, AC2: the step that asks ends as a wait, and the approved call runs once, with no
        // generation of its own, and its result is what the next step's generation sees.
        const approved = await start(local, 'approval', 'approved');
        const { waits, review } = await held(local, approved);
        assert.deepEqual(waits, [
          { kind: 'tool-approval', reviewId: review.reviewId, callId: review.callId },
        ]);
        assert.equal(review.revision, 1);
        assert.equal(review.toolName, 'transfer');
        assert.deepEqual(review.arguments, { id: 'approved' });
        assert.equal(count('effect:transfer:approved'), 0);
        assert.equal(count('generate:approved:0'), 1);
        assert.equal(count('generate:approved:1'), 0);
        await approve(local, approved, 'approved');
        await handle(approved).result();
        assert.equal(count('effect:transfer:approved'), 1);
        assert.equal(count('generate:approved:0'), 1);
        assert.equal(count('generate:approved:1'), 1);
        const [seenApproved] = seenBy('approved');
        assert(seenApproved?.includes('transfer:approved'), seenApproved);
        const approvedHistory = await handle(approved).fetchHistory();
        await Worker.runReplayHistory(
          { workflowsPath },
          approvedHistory,
          handle(approved).workflowId,
        );
        verified(
          'holds a Temporal tool call for approval and runs it once after the owner approves',
        );

        // AC3: a deny, or a reject with its reason, runs nothing, and the next step sees why.
        const denied = await start(local, 'approval', 'denied');
        const deniedWait = await held(local, denied);
        assert.deepEqual(
          await decide(local, denied, {
            id: 'denied/deny',
            reviewId: deniedWait.review.reviewId,
            revision: 1,
            decision: 'deny',
            reason: 'Not today.',
          }),
          { status: 'admitted', decision: 'deny' },
        );
        const rejected = await start(local, 'approval', 'rejected');
        const rejectedWait = await held(local, rejected);
        const reject = {
          id: 'rejected/reject',
          reviewId: rejectedWait.review.reviewId,
          revision: 1,
          decision: 'reject',
        } as const;
        await assert.rejects(decide(local, rejected, reject), /reject requires a reason/);
        assert.deepEqual(await decide(local, rejected, { ...reject, reason: 'Wrong account.' }), {
          status: 'admitted',
          decision: 'reject',
        });
        await Promise.all([handle(denied).result(), handle(rejected).result()]);
        assert.equal(count('effect:transfer:denied'), 0);
        assert.equal(count('effect:transfer:rejected'), 0);
        const [seenDenied] = seenBy('denied');
        assert(seenDenied?.includes('Tool call denied: Not today.'), seenDenied);
        const [seenRejected] = seenBy('rejected');
        assert(seenRejected?.includes('Tool call rejected: Wrong account.'), seenRejected);
        // An approval refused before the call ran, here because its binding is no longer issued,
        // stays held at its revision, as Weft keeps the review pending at its round; a later
        // decision under another ID settles it.
        const revoked = await start(local, 'approval', 'revoked');
        const revokedWait = await held(local, revoked);
        const stored = Object.values(
          JSON.parse(readFileSync(approvalPath, 'utf8')) as Record<string, string>,
        ).map((entry) => JSON.parse(entry) as { binding: ApprovalBindingPayload });
        const binding = stored.find((entry) => entry.binding.runId === revoked.run.id)?.binding;
        assert(binding);
        await approvals.revoke(binding);
        await approve(local, revoked, 'revoked');
        const refusedWait = await held(local, revoked);
        assert.deepEqual(refusedWait.review, revokedWait.review);
        assert.equal(count('effect:transfer:revoked'), 0);
        assert.deepEqual(
          await decide(local, revoked, {
            id: 'revoked/deny',
            reviewId: refusedWait.review.reviewId,
            revision: refusedWait.review.revision,
            decision: 'deny',
          }),
          { status: 'admitted', decision: 'deny' },
        );
        await handle(revoked).result();
        assert.equal(count('effect:transfer:revoked'), 0);
        const [seenRevoked] = seenBy('revoked');
        assert(seenRevoked?.includes('Tool call denied'), seenRevoked);

        // AC4: a decision on another revision, another review or other arguments leaves the call
        // held; AC6: another principal is answered as an unknown Run is.
        const guarded = await start(local, 'approval', 'guarded');
        const guardedWait = await held(local, guarded);
        const decision = {
          id: 'guarded/approve',
          reviewId: guardedWait.review.reviewId,
          revision: 1,
          decision: 'approve',
          arguments: { id: 'guarded' },
        } as const;
        for (const stale of [
          { ...decision, id: 'guarded/stale', revision: 2 },
          {
            ...decision,
            id: 'guarded/other-review',
            reviewId: guardedWait.review.reviewId.replace(
              String(guardedWait.review.callId),
              'another-call',
            ),
          },
          { ...decision, id: 'guarded/other-arguments', arguments: { id: 'someone-else' } },
        ]) {
          assert.deepEqual(await decide(local, guarded, stale), { status: 'review-mismatch' });
        }
        const unknown = { ...guarded, run: { ...guarded.run, id: `${guarded.run.id}-unknown` } };
        assert.deepEqual(
          await local.execution.wait(guarded, 'intruder'),
          await local.execution.wait(unknown, principal),
        );
        assert.deepEqual(
          await decide(local, guarded, decision, 'intruder'),
          await decide(local, unknown, decision),
        );
        const stillHeld = await held(local, guarded);
        assert.deepEqual(stillHeld.review, guardedWait.review);
        assert.equal(count('effect:transfer:guarded'), 0);
        // AC5: a repeated decision ID replays its receipt, and another decision under it conflicts.
        assert.deepEqual(await decide(local, guarded, decision), {
          status: 'admitted',
          decision: 'approve',
        });
        await handle(guarded).result();
        assert.deepEqual(await decide(local, guarded, decision), {
          status: 'replayed',
          decision: 'approve',
        });
        assert.deepEqual(await decide(local, guarded, { ...decision, decision: 'deny' }), {
          status: 'conflict',
        });
        assert.equal(count('effect:transfer:guarded'), 1);
        verified('settles Temporal approval decisions as Weft does');

        // AC8: a step that lost its result after asking is retried into the one approval it
        // offered, and never runs again once it returned the wait.
        const lostAsk = await start(lossy, 'approval', 'lost-ask');
        const lostAskWait = await held(lossy, lostAsk);
        assert.equal(lostAskWait.waits.length, 1);
        assert.equal(count('generate:lost-ask:0'), 2);
        assert.equal(count(`issued:${lostAsk.run.id}`), 1);
        await approve(lossy, lostAsk, 'lost-ask');
        await handle(lostAsk).result();
        assert.equal(count('generate:lost-ask:0'), 2);
        assert.equal(count('effect:transfer:lost-ask'), 1);
        // AC8: an approved call whose Activity lost its result after the effect runs once: a
        // repeat-safe tool answers with its saved result, and any other fails by name.
        const lostSafe = await start(lossy, 'approval-safe', 'lost-safe');
        const lostUnsafe = await start(lossy, 'approval', 'lost-unsafe');
        await approve(lossy, lostSafe, 'lost-safe');
        await approve(lossy, lostUnsafe, 'lost-unsafe');
        await handle(lostSafe).result();
        assert.equal(count('effect:charge:lost-safe'), 1);
        const [seenSafe] = seenBy('lost-safe');
        assert(seenSafe?.includes('charge:lost-safe'), seenSafe);
        await assert.rejects(handle(lostUnsafe).result(), (error: unknown) => {
          assert(error instanceof WorkflowFailedError);
          assert(error.cause instanceof ActivityFailure);
          const failure = error.cause.cause;
          assert(failure instanceof ApplicationFailure);
          assert.equal(failure.type, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
          assert.equal(failure.nonRetryable, true);
          return true;
        });
        assert.equal(count('effect:transfer:lost-unsafe'), 1);

        // AC7: the Worker is killed while the call is held, and again after the decision but
        // before the call runs; the owner decides once, and the call runs once.
        const workerArguments = (mode: string) =>
          JSON.stringify([
            environment.address,
            environment.namespace ?? 'default',
            'corvidae-approval-crash',
            journalPath,
            approvalPath,
            savedPath,
            mode,
          ]);
        await askTest(`${APPROVAL_WORKER_START}${workerArguments('plain')}`);
        const restarted = await start(crash, 'approval', 'restarted');
        await held(crash, restarted);
        await askTest(APPROVAL_WORKER_KILL);
        await askTest(`${APPROVAL_WORKER_START}${workerArguments('park')}`);
        await approve(crash, restarted, 'restarted');
        await waitUntil(() => count('parked:restarted') === 1, {
          message: 'the approved call’s settlement to park',
        });
        await askTest(APPROVAL_WORKER_KILL);
        assert.equal(count('effect:transfer:restarted'), 0);
        const replacement = await Worker.create({
          connection,
          taskQueue: 'corvidae-approval-crash',
          activities: approvalActivities({ journalPath, approvals, savedResults }),
        });
        await replacement.runUntil(handle(restarted).result());
        assert.equal(count('effect:transfer:restarted'), 1);
        assert.equal(count('generate:restarted:0'), 1);
        assert.equal(count('generate:restarted:1'), 1);
        verified('keeps a pending Temporal approval across a Worker restart');

        // AC9: the taint the asking step raised holds through the wait into the next step.
        const tainted = await start(local, 'approval-taint', 'tainted');
        await held(local, tainted);
        assert.equal(count('taint:tainted:0:false'), 1);
        await approve(local, tainted, 'tainted');
        await handle(tainted).result();
        assert.equal(count('taint:tainted:1:true'), 1);
        verified('carries session taint across a Temporal approval wait');
      }),
    ),
  );
  await Promise.all([local.dispose(), lossy.dispose(), crash.dispose()]);
  process.stdout.write('Bureau Temporal approvals verified.\n');
} finally {
  parentInput.close();
  process.stdin.destroy();
  await assets.shutdown();
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
