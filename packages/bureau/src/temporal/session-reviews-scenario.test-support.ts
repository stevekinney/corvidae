/**
 * The reviews of a Temporal-backed Bureau's Runs through `bureau.reviews` and its management
 * operations, as a Weft-backed Bureau serves its own (COR-3184), against a real Temporal server:
 * listed for their owner from visibility and each Run, decided as the driver decides them, kept
 * from every other principal but one holding the cross-owner scope, read with their status once
 * decided or expired, and listed the same by a new host. Its Workers run in this process.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  createBureau,
  createBureauHandler,
  createMemoryAssetStorage,
  type AgentExecutionReference,
  type Bureau,
  type PendingReview,
  type ReviewPolicy,
} from '@lostgradient/bureau';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import {
  sessionApprovalUpdate,
  sessionReviewReceiptQuery,
  sessionReviewsQuery,
  type ReviewCommand,
  type ReviewReceiptQuery,
  type SessionReviews,
} from './contract';
import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  countOf,
  POLICY_REVIEWER,
  reviewedTransferPolicy,
  savedResultFile,
} from './session-approval-fixtures.test-support';
import { APPROVAL_VERIFIED } from './session-approval-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-reviews-'));
const journalPath = join(directory, 'journal.json');
const approvals = approvalStore(join(directory, 'approvals.json'), journalPath);
const savedResults = savedResultFile(join(directory, 'saved-results.json'));
const scope = 'corvidae-reviews';
const connection = environment.nativeConnection;

/** How long an approval lasts on the queue whose approvals are meant to lapse. */
const LAPSING_TTL_MILLISECONDS = 6_000;

const LISTS = 'lists Temporal reviews through bureau.reviews';
const DECIDES = 'decides a Temporal review through bureau.reviews';
const OWNERS = 'keeps Temporal reviews with their owner';
const CLOSED = 'leaves a decided or expired Temporal review out of the list';
const RESTARTS = 'lists Temporal reviews after a host restart';

/** The owners of record a credential's subject gives, as the management operations derive them. */
const ALICE = 'api-key:alice';
const KEYS: Record<string, { readonly subject: string; readonly scopes: string[] }> = {
  'alice-key': { subject: 'alice', scopes: [] },
  'bob-key': { subject: 'bob', scopes: [] },
  'reader-key': { subject: 'reader', scopes: ['bureau.reviews:read'] },
  'resolver-key': { subject: 'resolver', scopes: ['bureau.reviews:resolve'] },
};

interface BureauSetup {
  /** Whether each Run holds the review before its first step. */
  readonly reviewBeforeStart?: boolean;
  /** The review policy the Bureau and its driver answer to. */
  readonly reviewPolicy?: ReviewPolicy;
  /** How long the review listing waits for each Run to answer. */
  readonly reviewListTimeoutMilliseconds?: number;
}

function bureauOn(taskQueue: string, setup: BureauSetup = {}): Promise<Bureau> {
  const { reviewBeforeStart = false, reviewPolicy, reviewListTimeoutMilliseconds } = setup;
  return createBureau({
    id: scope,
    // The management handler serves the asset operations too, so it needs an asset service.
    assets: { storage: createMemoryAssetStorage() },
    ...(reviewPolicy === undefined ? {} : { reviewPolicy }),
    execution: createTemporalBureauExecution({
      client: environment.client,
      taskQueue,
      resolveAgent: (name) =>
        (APPROVAL_AGENTS as readonly string[]).includes(name)
          ? { ...approvalDefinition, ...(reviewBeforeStart ? { reviewBeforeStart: true } : {}) }
          : undefined,
      ...(reviewPolicy === undefined ? {} : { reviewPolicy }),
      ...(reviewListTimeoutMilliseconds === undefined ? {} : { reviewListTimeoutMilliseconds }),
    }),
  });
}

/** The tests a case failed in. Each failure is reported as it happens, so one run shows them all. */
const failures = new Set<string>();
async function check(
  tests: string | readonly string[],
  name: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    for (const test of typeof tests === 'string' ? [tests] : tests) failures.add(test);
    process.stderr.write(
      `Case "${name}" of "${String(tests)}" failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
  }
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

const count = (event: string) => countOf(journalPath, event);

/** The ID of the decision a Run took on a held call, as its history records the Update. */
async function acceptedDecisionId(reference: AgentExecutionReference): Promise<string> {
  const history = await handle(reference).fetchHistory();
  for (const event of history.events ?? []) {
    const request = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest;
    if (request?.input?.name !== sessionApprovalUpdate) continue;
    const [payload] = request.input.args?.payloads ?? [];
    if (payload?.data === null || payload?.data === undefined) continue;
    return (JSON.parse(new TextDecoder().decode(payload.data)) as ReviewCommand).id;
  }
  throw new Error(`No decision reached ${reference.run.id}.`);
}
/** The Runs whose closed histories the scenario replays at its end. */
const replays: AgentExecutionReference[] = [];

/** What a management operation answered. */
interface Answer {
  readonly result?: Record<string, unknown> & {
    readonly reviews?: readonly Record<string, unknown>[];
  };
  readonly error?: { readonly message?: string; readonly data?: { readonly httpStatus?: number } };
}

/** The code a rejected promise's `BureauError` carries, and its class's name. */
async function refusal(promise: Promise<unknown>): Promise<{ name: string; code: string }> {
  const { name, code } = await refusalWithMessage(promise);
  return { name, code };
}

/** The code, class name and message a rejected promise's `BureauError` carries. */
async function refusalWithMessage(
  promise: Promise<unknown>,
): Promise<{ name: string; code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : typeof error,
      code: String((error as { code?: unknown }).code),
      message: error instanceof Error ? error.message : String(error),
    };
  }
  throw new Error('The call was not refused.');
}

/** Weft's `policyForDecision` refusal of a decision a matching review policy protects. */
const POLICY_REFUSAL = {
  name: 'BureauError',
  code: 'BAD_REQUEST',
  message:
    'Review decision requires reviewer authority, the displayed round, and unchanged arguments',
};

try {
  const bureau = await bureauOn('corvidae-reviews');
  const reviewed = await bureauOn('corvidae-reviews', { reviewBeforeStart: true });
  const lapsing = await bureauOn('corvidae-reviews-lapsing');
  const protectedPolicy = reviewedTransferPolicy(journalPath, approvals);
  const policed = await bureauOn('corvidae-reviews', { reviewPolicy: protectedPolicy });
  const handler = createBureauHandler(bureau, {
    authentication: {
      auditSink: () => undefined,
      resolveApiKeyPrincipal: async (key) => {
        const held = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
        return held === undefined
          ? null
          : principalFromApiKey({ subject: held.subject, scopes: [...held.scopes] });
      },
    },
  });
  const call = async (key: string, method: string, params: unknown): Promise<Answer> => {
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-API-Key': key },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return (await response.json()) as Answer;
  };
  const listedFor = async (key: string) => {
    const answer = await call(key, 'bureau.reviews.list', {});
    assert(answer.result?.reviews !== undefined, JSON.stringify(answer));
    return answer.result.reviews.map((review) => String(review['id']));
  };
  const start = async (on: Bureau, agentName: string, id: string) => {
    const started = await on.execution.start({
      principal: ALICE,
      agentName,
      commandId: id,
      input: id,
    });
    assert.equal(started.status, 'admitted');
    replays.push(started.reference);
    return started.reference;
  };
  /** The review the Run holds once it waits, as the driver's `wait` names it. */
  const heldReview = async (on: Bureau, reference: AgentExecutionReference) => {
    let reviewId: string | undefined;
    await waitUntil(
      async () => {
        const wait = await on.execution.wait(reference, ALICE);
        reviewId = wait.status === 'waiting' ? wait.review?.reviewId : undefined;
        return reviewId !== undefined;
      },
      { message: `${reference.run.id} to wait for a review` },
    );
    assert(reviewId !== undefined);
    return reviewId;
  };
  const pendingIds = async (on: Bureau) => {
    const pending = await on.reviews.listPending();
    return pending.map((review) => review.id);
  };
  /** The pending review of this ID, once `listPending` lists it, as visibility catches up. */
  const listed = async (reviewId: string): Promise<PendingReview> => {
    let found: PendingReview | undefined;
    await waitUntil(
      async () => {
        const pending = await bureau.reviews.listPending();
        found = pending.find((review) => review.id === reviewId);
        return found !== undefined;
      },
      { message: `${reviewId} to be listed` },
    );
    assert(found !== undefined);
    return found;
  };
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };

  const workers = await Promise.all([
    Worker.create({
      connection,
      taskQueue: 'corvidae-reviews',
      workflowsPath,
      activities: approvalActivities({ journalPath, approvals, savedResults }),
    }),
    Worker.create({
      connection,
      taskQueue: 'corvidae-reviews-lapsing',
      workflowsPath,
      activities: approvalActivities({
        journalPath,
        approvals,
        savedResults,
        approvalBindingTtlMs: LAPSING_TTL_MILLISECONDS,
      }),
    }),
  ]);
  const [lastingWorker, lapsingWorker] = workers;

  await lastingWorker.runUntil(() =>
    lapsingWorker.runUntil(async () => {
      const approval = await start(bureau, 'approval', 'listed');
      const approvalId = await heldReview(bureau, approval);
      const preStart = await start(reviewed, 'approval', 'reviewed');
      const preStartId = await heldReview(reviewed, preStart);

      // AC1, AC2: the owner's pending reviews are listed with Weft's fields: a held call as a
      // tool approval with its call, tool, arguments and round, the review before the first step
      // as a human wait. The synchronous `list` stays Weft's.
      await check(LISTS, 'lists a held call and the review before the first step', async () => {
        const held = await listed(approvalId);
        assert(held.kind === 'tool-approval');
        assert.equal(held.runId, approval.run.id);
        assert.equal(held.sessionId, approval.session.id);
        assert.equal(held.agentName, 'approval');
        assert.equal(held.status, 'pending');
        assert.equal(held.round, 0);
        assert.equal(held.approval.toolName, 'transfer');
        assert.deepEqual(held.approval.arguments, { id: 'listed' });
        assert(approvalId.endsWith(`/approval/${held.approval.callId}`), approvalId);
        assert(held.requestedAt > 0 && held.requestedAt <= Date.now(), String(held.requestedAt));
        const waiting = await listed(preStartId);
        assert(waiting.kind === 'human-wait');
        assert.equal(waiting.runId, preStart.run.id);
        assert.equal(waiting.sessionId, preStart.session.id);
        assert.equal(waiting.signalName, 'bureau/session/review');
        assert.equal(waiting.status, 'pending');
        assert.deepEqual(bureau.reviews.list(), []);
        const answer = await call('alice-key', 'bureau.reviews.list', {});
        const reviews = answer.result?.reviews ?? [];
        const onWire = reviews.find((review) => review['id'] === approvalId);
        assert.equal(onWire?.['kind'], 'tool-approval', JSON.stringify(answer));
        assert.equal(onWire?.['round'], 0);
        assert.equal(
          reviews.find((review) => review['id'] === preStartId)?.['kind'],
          'human-wait',
          JSON.stringify(answer),
        );
      });

      // AC4: another principal neither lists, reads nor decides the owner's reviews, each
      // answered as an unknown review is; a caller with the cross-owner scope lists them.
      await check(OWNERS, 'keeps the reviews from another principal', async () => {
        const forBob = await listedFor('bob-key');
        assert(!forBob.includes(approvalId) && !forBob.includes(preStartId), String(forBob));
        const read = await call('bob-key', 'bureau.reviews.get', { id: approvalId });
        assert.equal(read.error?.data?.httpStatus, 404, JSON.stringify(read));
        const unknown = await call('bob-key', 'bureau.reviews.get', {
          id: `${approval.run.id}/approval/unknown-call`,
        });
        assert.equal(unknown.error?.data?.httpStatus, 404, JSON.stringify(unknown));
        const decided = await call('bob-key', 'bureau.reviews.resolve', {
          id: approvalId,
          decision: 'approve',
          round: 0,
        });
        assert.equal(decided.error?.data?.httpStatus, 404, JSON.stringify(decided));
        const stillPending = await bureau.reviews.get(approvalId);
        assert.equal(stillPending?.status, 'pending');
        const forReader = await listedFor('reader-key');
        assert(forReader.includes(approvalId) && forReader.includes(preStartId), String(forReader));
      });

      // AC3 (correction 1, item 4): the review before the first step is a human wait, always at
      // round 0, as Weft's `assertExpectedReviewRound` reads one: another round is refused with
      // Weft's `ReviewRoundChangedError`, and the review stays pending.
      await check(
        DECIDES,
        'refuses another round on the review before the first step',
        async () => {
          assert.deepEqual(
            await refusalWithMessage(
              bureau.reviews.resolve({
                id: preStartId,
                decision: 'approve',
                round: 1,
                principal: ALICE,
              }),
            ),
            {
              name: 'ReviewRoundChangedError',
              code: 'CONFLICT',
              message: `Review "${preStartId}" is at round 0, not the round 1 you read; read it again before deciding`,
            },
          );
          const stillPending = await bureau.reviews.get(preStartId);
          assert.equal(stillPending?.status, 'pending');
        },
      );

      // AC3 (correction 1, item 4): `remember` fits only the approve of a tool approval, as Weft's
      // `assertDecisionFitsInput` refuses it before anything is decided: on a deny, and on the
      // review before the first step, which is a human wait. Each review stays pending.
      const REMEMBER_REFUSAL = {
        name: 'BureauError',
        code: 'BAD_REQUEST',
        message: 'remember applies to approving a tool approval, and to nothing else',
      };
      await check(DECIDES, 'refuses remember on a deny', async () => {
        const remembered = await start(bureau, 'approval', 'remembered-deny');
        const rememberedId = await heldReview(bureau, remembered);
        assert.deepEqual(
          await refusalWithMessage(
            bureau.reviews.resolve({
              id: rememberedId,
              decision: 'deny',
              round: 0,
              remember: true,
              principal: ALICE,
            }),
          ),
          REMEMBER_REFUSAL,
        );
        const stillPending = await bureau.reviews.get(rememberedId);
        assert.equal(stillPending?.status, 'pending');
        // Settle it, so its history closes for the replay below.
        await bureau.reviews.resolve({ id: rememberedId, decision: 'deny', principal: ALICE });
        await handle(remembered).result();
        assert.equal(count('effect:transfer:remembered-deny'), 0);
      });
      await check(DECIDES, 'refuses remember on the review before the first step', async () => {
        const rememberedStart = await start(reviewed, 'approval', 'remembered-start');
        const rememberedStartId = await heldReview(reviewed, rememberedStart);
        assert.deepEqual(
          await refusalWithMessage(
            bureau.reviews.resolve({
              id: rememberedStartId,
              decision: 'approve',
              remember: true,
              principal: ALICE,
            }),
          ),
          REMEMBER_REFUSAL,
        );
        const stillPending = await bureau.reviews.get(rememberedStartId);
        assert.equal(stillPending?.status, 'pending');
        await bureau.reviews.resolve({ id: rememberedStartId, decision: 'deny', principal: ALICE });
        await handle(rememberedStart).result();
        assert.equal(count('generate:remembered-start:0'), 0);
      });

      // AC3 (correction 1, item 1): under the reviewed-tools policy, which protects the held
      // call, a decision through `bureau.reviews` must name the round it read and may not ask to
      // be remembered, as Weft's `policyForDecision` requires; either is refused with its
      // BAD_REQUEST before anything is decided, and the call stays held.
      const protectedReviewer = principalFromApiKey({ subject: POLICY_REVIEWER, scopes: [] });
      for (const [name, id, refused] of [
        ['refuses a protected decision that names no round', 'protected-roundless', {}],
        [
          'refuses a protected decision asked to be remembered',
          'protected-remembered',
          { round: 0, remember: true },
        ],
      ] as const) {
        await check(DECIDES, name, async () => {
          // The reviewed-tools policy protects the `transfer` calls of this agent alone.
          const protectedRun = await start(policed, 'reviewed:approval', id);
          const protectedId = await heldReview(policed, protectedRun);
          const shown = await policed.reviews.get(protectedId);
          assert(shown !== undefined && protectedPolicy.matches(shown), protectedId);
          assert.deepEqual(
            await refusalWithMessage(
              policed.reviews.resolve({
                id: protectedId,
                decision: 'approve',
                principal: ALICE,
                reviewer: protectedReviewer,
                ...refused,
              }),
            ),
            POLICY_REFUSAL,
          );
          const stillHeld = await policed.reviews.get(protectedId);
          assert.equal(stillHeld?.status, 'pending');
          assert.equal(count(`effect:transfer:${id}`), 0);
          // With the round it read, and no `remember`, the reviewer decides it.
          const approved = await policed.reviews.resolve({
            id: protectedId,
            decision: 'approve',
            round: 0,
            principal: ALICE,
            reviewer: protectedReviewer,
          });
          assert.equal(approved.decision, 'approve');
          await handle(protectedRun).result();
          assert.equal(count(`effect:transfer:${id}`), 1);
        });
      }

      // AC3: a decision through `bureau.reviews` is the driver's decision: Weft's rules refuse a
      // reject without a reason and a stale round, an approve runs the call once as one through
      // the driver does, and a decision on a decided review answers as Weft's does.
      await check([DECIDES, CLOSED], 'decides reviews through bureau.reviews', async () => {
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'reject', principal: ALICE }),
          ),
          { name: 'BureauError', code: 'BAD_REQUEST' },
        );
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({
              id: approvalId,
              decision: 'approve',
              round: 2,
              principal: ALICE,
            }),
          ),
          { name: 'ReviewRoundChangedError', code: 'CONFLICT' },
        );
        const approved = await call('alice-key', 'bureau.reviews.resolve', {
          id: approvalId,
          decision: 'approve',
          round: 0,
        });
        assert.deepEqual(
          approved.result,
          { id: approvalId, kind: 'tool-approval', decision: 'approve', receipt: 'applied' },
          JSON.stringify(approved),
        );
        await handle(approval).result();
        assert.equal(count('effect:transfer:listed'), 1);
        assert.equal(count('generate:listed:1'), 1);
        // The same decision through the driver has the same effect and leaves the same row.
        const driven = await start(bureau, 'approval', 'driven');
        const drivenId = await heldReview(bureau, driven);
        assert(bureau.execution.review);
        assert.deepEqual(
          await bureau.execution.review(driven, ALICE, {
            id: 'driven/approve',
            reviewId: drivenId,
            revision: 1,
            decision: 'approve',
          }),
          { status: 'admitted', decision: 'approve' },
        );
        await handle(driven).result();
        assert.equal(count('effect:transfer:driven'), 1);
        const outcomes = async (reference: AgentExecutionReference) => {
          const reading = await bureau.execution.result(reference, ALICE);
          assert(reading.status === 'completed', JSON.stringify(reading));
          return reading.result.conversation
            .getMessages()
            .filter((message) => message.role === 'tool-result')
            .map((message) => message.toolResult?.outcome);
        };
        assert.deepEqual(await outcomes(approval), await outcomes(driven));
        assert.deepEqual(await outcomes(approval), ['success']);
        // A decision on a review already decided: the same decision finds none pending, and
        // another loses to the one recorded.
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'approve', principal: ALICE }),
          ),
          { name: 'BureauError', code: 'NOT_FOUND' },
        );
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({ id: approvalId, decision: 'deny', principal: ALICE }),
          ),
          { name: 'ReviewAlreadyResolvedError', code: 'CONFLICT' },
        );
        // A reject with its reason, and the review before the first step decided by a caller
        // with the cross-owner scope, who the Run records as its decider.
        const rejectedRun = await start(bureau, 'approval', 'rejected');
        const rejectedId = await heldReview(bureau, rejectedRun);
        const rejected = await call('alice-key', 'bureau.reviews.resolve', {
          id: rejectedId,
          decision: 'reject',
          reason: 'Not this one.',
          round: 0,
        });
        assert.deepEqual(rejected.result, {
          id: rejectedId,
          kind: 'tool-approval',
          decision: 'reject',
          receipt: 'applied',
          feedback: 'Not this one.',
        });
        await handle(rejectedRun).result();
        assert.equal(count('effect:transfer:rejected'), 0);
        const started = await call('resolver-key', 'bureau.reviews.resolve', {
          id: preStartId,
          decision: 'approve',
        });
        assert.deepEqual(
          started.result,
          { id: preStartId, kind: 'human-wait', decision: 'approve', receipt: 'applied' },
          JSON.stringify(started),
        );
        // AC5: each decided review leaves the list, and `get` reads it with its status.
        const pending = await pendingIds(bureau);
        for (const id of [approvalId, rejectedId, preStartId, drivenId]) {
          assert(!pending.includes(id), id);
        }
        const read = await bureau.reviews.get(approvalId);
        assert.equal(read?.status, 'approved');
        assert.equal(read?.resolvedBy, ALICE);
        assert.equal(typeof read?.resolvedAt, 'number');
        const readRejected = await bureau.reviews.get(rejectedId);
        assert.equal(readRejected?.status, 'rejected');
        assert.equal(readRejected?.resolutionReason, 'Not this one.');
        const readPreStart = await bureau.reviews.get(preStartId);
        assert.equal(readPreStart?.status, 'approved');
        assert.equal(readPreStart?.resolvedBy, 'api-key:resolver');
        const onWire = await call('alice-key', 'bureau.reviews.get', { id: approvalId });
        assert.equal(onWire.result?.['status'], 'approved', JSON.stringify(onWire));
      });

      // AC3 (correction 1, item 4): as Weft's `refuseLostDecisionOfGoneReview`, the same decision
      // on a decided review loses to the recorded one when another principal decides it or it
      // names another reason.
      for (const [name, lost] of [
        [
          'refuses the decision of another decider on a decided review',
          { principal: 'api-key:resolver' },
        ],
        [
          'refuses the decision with another reason on a decided review',
          { principal: ALICE, reason: 'Looks right.' },
        ],
      ] as const) {
        await check(DECIDES, name, async () => {
          const decided = await bureau.reviews.get(approvalId);
          assert.equal(decided?.status, 'approved');
          assert.deepEqual(
            await refusal(bureau.reviews.resolve({ id: approvalId, decision: 'approve', ...lost })),
            { name: 'ReviewAlreadyResolvedError', code: 'CONFLICT' },
          );
        });
      }

      // AC3 (correction 1, item 8): approve, deny and reject through `bureau.reviews` have the
      // same effect, row and receipt as the same decision through the driver: the Run records the
      // same receipt for each, and the same closed review.
      await check(DECIDES, 'decides as the driver does for approve, deny and reject', async () => {
        for (const decided of ['approve', 'deny', 'reject'] as const) {
          const reason = decided === 'reject' ? { reason: 'Not this one.' } : {};
          const routedRun = await start(bureau, 'approval', `routed-${decided}`);
          const routedId = await heldReview(bureau, routedRun);
          const drivenRun = await start(bureau, 'approval', `driven-${decided}`);
          const drivenId = await heldReview(bureau, drivenRun);
          const routed = await call('alice-key', 'bureau.reviews.resolve', {
            id: routedId,
            decision: decided,
            round: 0,
            ...reason,
          });
          assert.equal(routed.result?.['receipt'], 'applied', JSON.stringify(routed));
          assert(bureau.execution.review);
          const drivenDecision = `driven-${decided}/decision`;
          assert.deepEqual(
            await bureau.execution.review(drivenRun, ALICE, {
              id: drivenDecision,
              reviewId: drivenId,
              revision: 1,
              decision: decided,
              ...reason,
            }),
            { status: 'admitted', decision: decided },
          );
          await Promise.all([handle(routedRun).result(), handle(drivenRun).result()]);
          // The effect: the call ran once on an approve, and never on a deny or a reject.
          assert.equal(count(`effect:transfer:routed-${decided}`), decided === 'approve' ? 1 : 0);
          assert.equal(
            count(`effect:transfer:routed-${decided}`),
            count(`effect:transfer:driven-${decided}`),
          );
          // The row each decision wrote in place of the waiting one.
          const rowsOf = async (reference: AgentExecutionReference, id: string) => {
            const reading = await bureau.execution.result(reference, ALICE);
            assert(reading.status === 'completed', JSON.stringify(reading));
            return reading.result.conversation
              .getMessages()
              .filter((message) => message.role === 'tool-result')
              .map((message) => ({
                outcome: message.toolResult?.outcome,
                content: (typeof message.content === 'string'
                  ? message.content
                  : JSON.stringify(message.content)
                ).replaceAll(id, '<id>'),
              }));
          };
          assert.deepEqual(
            await rowsOf(routedRun, `routed-${decided}`),
            await rowsOf(drivenRun, `driven-${decided}`),
          );
          // The receipt each Run recorded for its decision, under the decision's own ID.
          const routedDecision = await acceptedDecisionId(routedRun);
          const receiptOf = async (reference: AgentExecutionReference, decisionId: string) => {
            const recorded = await handle(reference).query<ReviewReceiptQuery, [string]>(
              sessionReviewReceiptQuery,
              decisionId,
            );
            assert(recorded !== undefined, decisionId);
            const { id: _id, reviewId: _reviewId, ...receipt } = recorded;
            return receipt;
          };
          assert.deepEqual(
            await receiptOf(routedRun, routedDecision),
            await receiptOf(drivenRun, drivenDecision),
          );
          // The review each Run closed, as `bureau.reviews.get` reads it.
          const closedOf = async (reference: AgentExecutionReference, reviewId: string) => {
            const { reviews } = await handle(reference).query<SessionReviews>(sessionReviewsQuery);
            const found = reviews.find((record) => record.wait.reviewId === reviewId);
            assert(found !== undefined, reviewId);
            return {
              status: found.status,
              decidedBy: found.decidedBy,
              reason: found.reason,
              round: found.wait.revision - 1,
            };
          };
          assert.deepEqual(
            await closedOf(routedRun, routedId),
            await closedOf(drivenRun, drivenId),
          );
        }
      });

      // AC5: an approval that lapses leaves the list, and `get` reads it as expired, decided by
      // the expiry, before and after its Run ends.
      await check(CLOSED, 'leaves an expired review out of the list', async () => {
        const lapsed = await start(lapsing, 'approval', 'lapsed');
        const lapsedId = await heldReview(lapsing, lapsed);
        await listed(lapsedId);
        await waitUntil(
          async () => {
            const pending = await pendingIds(bureau);
            return !pending.includes(lapsedId);
          },
          {
            message: 'the lapsed approval to leave the list',
          },
        );
        const read = await bureau.reviews.get(lapsedId);
        assert.equal(read?.status, 'expired');
        assert.equal(read?.resolvedBy, 'system:expiry');
        await handle(lapsed).result();
        const after = await bureau.reviews.get(lapsedId);
        assert.equal(after?.status, 'expired');
        assert.equal(after?.resolvedBy, 'system:expiry');
        // An expired review records no decision, so no decision on it conflicts, as on Weft.
        assert.deepEqual(
          await refusal(
            bureau.reviews.resolve({
              id: lapsedId,
              decision: 'deny',
              reason: 'Too late.',
              principal: 'api-key:resolver',
            }),
          ),
          { name: 'BureauError', code: 'NOT_FOUND' },
        );
        assert.equal(count('effect:transfer:lapsed'), 0);
      });

      // AC6: a new host on the same namespace lists the same pending reviews, which it reads from
      // visibility and the Runs alone.
      await check(RESTARTS, 'lists the same reviews from a new host', async () => {
        const kept = await start(bureau, 'approval', 'kept');
        const keptId = await heldReview(bureau, kept);
        await listed(keptId);
        const restarted = await bureauOn('corvidae-reviews');
        try {
          await waitUntil(
            async () => {
              const [before, after] = await Promise.all([
                pendingIds(bureau),
                pendingIds(restarted),
              ]);
              return (
                after.includes(keptId) &&
                JSON.stringify(before.toSorted()) === JSON.stringify(after.toSorted())
              );
            },
            { message: 'the new host to list the same reviews' },
          );
          const keptReview = await restarted.reviews.get(keptId);
          assert.equal(keptReview?.status, 'pending');
          assert.equal(await restarted.ownerOf({ kind: 'review', id: keptId }), ALICE);
          assert.equal(await restarted.ownerOf({ kind: 'run', id: kept.run.id }), ALICE);
          // Settle it, so its history closes for the replay below.
          await restarted.reviews.resolve({ id: keptId, decision: 'deny', principal: ALICE });
          await handle(kept).result();
        } finally {
          await restarted.dispose();
        }
      });

      // AC1 (correction 1, item 7): a Run whose Worker is gone answers no Query, and a listing
      // given a deadline waits for it only until then: it leaves that Run out and still lists
      // every other Run's reviews.
      await check(LISTS, 'lists past a Run whose Worker is gone', async () => {
        const served = await start(bureau, 'approval', 'served');
        const servedId = await heldReview(bureau, served);
        const goneBureau = await bureauOn('corvidae-reviews-gone');
        const impatient = await bureauOn('corvidae-reviews', {
          reviewListTimeoutMilliseconds: 1_000,
        });
        let gone: AgentExecutionReference | undefined;
        try {
          const goneWorker = await Worker.create({
            connection,
            taskQueue: 'corvidae-reviews-gone',
            workflowsPath,
            activities: approvalActivities({ journalPath, approvals, savedResults }),
          });
          let goneId: string | undefined;
          // The Run holds its call while its Worker runs, and its Worker then stops.
          await goneWorker.runUntil(async () => {
            const started = await goneBureau.execution.start({
              principal: ALICE,
              agentName: 'approval',
              commandId: 'gone',
              input: 'gone',
            });
            assert.equal(started.status, 'admitted');
            gone = started.reference;
            goneId = await heldReview(goneBureau, started.reference);
          });
          assert(gone !== undefined && goneId !== undefined);
          const goneWorkflowId = handle(gone).workflowId;
          await waitUntil(
            async () => {
              for await (const _info of environment.client.workflow.list({
                query: `WorkflowId = '${goneWorkflowId}' AND ExecutionStatus = 'Running'`,
              })) {
                return true;
              }
              return false;
            },
            { message: 'visibility to list the Run whose Worker is gone' },
          );
          let listedIds: string[] = [];
          await waitUntil(
            async () => {
              const pending = await impatient.reviews.listPending();
              listedIds = pending.map((review) => review.id);
              return listedIds.includes(servedId);
            },
            { message: 'the served Run’s review to be listed past the one whose Worker is gone' },
          );
          assert(!listedIds.includes(goneId), String(listedIds));
          // Settle the served Run, so its history closes for the replay below.
          await bureau.reviews.resolve({ id: servedId, decision: 'deny', principal: ALICE });
          await handle(served).result();
        } finally {
          if (gone !== undefined) {
            await handle(gone).terminate('The scenario ends the Run whose Worker is gone.');
          }
          await Promise.all([goneBureau.dispose(), impatient.dispose()]);
        }
      });
    }),
  );

  for (const name of [LISTS, OWNERS, DECIDES]) verified(name);

  // AC8: every Run's history, the reviews Query's patch included, replays on the current code.
  await check([CLOSED, RESTARTS], 'replays the histories of reviewed Runs', async () => {
    const histories = await Promise.all(
      replays.map(async (reference) => ({
        workflowId: handle(reference).workflowId,
        history: await handle(reference).fetchHistory(),
      })),
    );
    const replayed = [];
    for await (const result of Worker.runReplayHistories({ workflowsPath }, histories)) {
      replayed.push(result);
    }
    assert.equal(replayed.length, histories.length);
    assert.deepEqual(
      replayed.filter((result) => result.error !== undefined),
      [],
    );
  });
  verified(CLOSED);
  verified(RESTARTS);
  await Promise.all([bureau.dispose(), reviewed.dispose(), lapsing.dispose()]);
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal reviews verified.\n');
} finally {
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
