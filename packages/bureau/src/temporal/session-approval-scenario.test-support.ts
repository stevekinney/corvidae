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
  type ReviewPolicy,
} from '@lostgradient/bureau';
import { principalFromApiKey } from '@lostgradient/backchannel';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Context } from '@temporalio/activity';
import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  WorkflowFailedError,
} from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import type { ApprovalBindingPayload, ApprovalStateStore, ToolResultCache } from 'armorer';

import type { ReviewCommand, ReviewWait, SessionActivities, StepRequest } from './contract';
import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  countOf,
  expireApprovals,
  POLICY_REVIEWER,
  readJournal,
  reviewedTransferPolicy,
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

function bureauOn(taskQueue: string, reviewPolicy?: ReviewPolicy): Promise<Bureau> {
  return createBureau({
    id: scope,
    execution: createTemporalBureauExecution({
      client: environment.client,
      taskQueue,
      resolveAgent: (name) =>
        (APPROVAL_AGENTS as readonly string[]).includes(name) ? approvalDefinition : undefined,
      requestAuthorityValidator: () => true,
      ...(reviewPolicy === undefined ? {} : { reviewPolicy }),
    }),
  });
}

/** A request authority Bureau did not issue, which each Worker checks before a call runs. */
const transported = {
  authority: {
    principalId: principal,
    tenantId: 'tenant',
    ownerId: principal,
    capabilities: ['tools:execute'],
    authorizationRevision: 'transport:1',
  },
  credentials: 'never-stored',
} as const;
/** The Runs whose closed histories the scenario replays at its end. */
const replays: AgentExecutionReference[] = [];
/** Whether the local Worker finds a session's stated authority current. */
let authorityCurrent = true;
/** The settlements the local Worker holds, by the held call's `id`, until each promise settles. */
const holds = new Map<string, Promise<void>>();
/** The approved `transfer` calls the local Worker holds as they run, by `id`, until each settles. */
const effectHolds = new Map<string, Promise<void>>();

/**
 * Where the first attempt of a Run's settlement stops on the local Worker: just before it claims
 * the call (`claim`), or once it has claimed it, as it reaches the binding to run it (`reserve`).
 * The attempt stays there, alive, while its Activity fails to Temporal, which retries it; it goes
 * on once `release` settles, and `ended` names how it ended. `bindingReads` counts each time the
 * attempt read the call's approval binding, directly or through Armorer's `resumeApproval`.
 */
interface Abandonment {
  readonly at: 'claim' | 'reserve';
  readonly reached: PromiseWithResolvers<void>;
  readonly release: PromiseWithResolvers<void>;
  readonly ended: PromiseWithResolvers<string>;
  bindingReads: number;
}
/** The abandonments the local Worker makes, by the Run's execution ID. */
const abandonments = new Map<string, Abandonment>();
function abandonAt(reference: AgentExecutionReference, at: Abandonment['at']): Abandonment {
  const plan: Abandonment = {
    at,
    reached: Promise.withResolvers(),
    release: Promise.withResolvers(),
    ended: Promise.withResolvers(),
    bindingReads: 0,
  };
  plan.release.promise.catch(() => undefined);
  abandonments.set(reference.run.id, plan);
  return plan;
}

/** The abandonment of the settlement attempt running now, when it is its Run's first attempt. */
function abandonedAttempt(): Abandonment | undefined {
  let info: ReturnType<typeof Context.current>['info'];
  try {
    info = Context.current().info;
  } catch {
    return undefined;
  }
  const execution = info.workflowExecution;
  if (execution === undefined || info.attempt !== 1) return undefined;
  return abandonments.get(`${execution.workflowId}@${execution.runId}`);
}

/** Stops the first attempt of a settlement where its Run's abandonment says, until released. */
async function stopAt(at: Abandonment['at']): Promise<void> {
  const plan = abandonedAttempt();
  if (plan?.at !== at) return;
  plan.reached.resolve();
  await plan.release.promise;
}

/** `target`, with `name` replaced by `replacement` and every other method bound to it. */
function replacing<Target extends object>(
  target: Target,
  name: keyof Target,
  replacement: unknown,
): Target {
  return new Proxy(target, {
    get(object, property, receiver) {
      if (property === name) return replacement;
      const value = Reflect.get(object, property, receiver) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(object) : value;
    },
  });
}

/** The tests a case failed in. Each failure is reported as it happens, so one run shows them all. */
const failures = new Set<string>();
async function check(test: string, name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    failures.add(test);
    process.stderr.write(
      `Case "${name}" of "${test}" failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
  }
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

/**
 * The scenario's Activities, losing the result of the first attempt of the named sessions. The
 * settlement of `lost-purged` first moves the store's clock past its binding's expiry, so the
 * store purges the binding the call consumed before the next attempt reads it.
 */
function lossyActivities(): SessionActivities {
  const real = approvalActivities({ journalPath, approvals, savedResults });
  const lose = <Request extends StepRequest, Result>(
    run: (request: Request) => Promise<Result>,
    ids: readonly string[],
  ) => {
    return async (request: Request): Promise<Result> => {
      const result = await run(request);
      if (Context.current().info.attempt === 1 && ids.some((id) => forSession(request, id))) {
        if (forSession(request, 'lost-purged')) {
          expireApprovals(approvalPath, request.executionId);
        }
        throw new Error('The Worker lost the Activity’s result.');
      }
      return result;
    };
  };
  return {
    ...real,
    bureauApprovalAgentStep: lose(real.bureauApprovalAgentStep, ['lost-ask']),
    // A Run started since child agents runs its steps as `bureauDelegatingAgentStep` (COR-3187).
    bureauDelegatingAgentStep: lose(real.bureauDelegatingAgentStep, ['lost-ask']),
    bureauSettleToolApproval: lose(real.bureauSettleToolApproval, [
      'lost-safe',
      'lost-unsafe',
      'lost-purged',
    ]),
    // A Run started since child agents settles its decisions as this type (COR-3187).
    bureauSettleDelegatingToolApproval: lose(real.bureauSettleDelegatingToolApproval, [
      'lost-safe',
      'lost-unsafe',
      'lost-purged',
    ]),
  };
}

/** The name a settlement's record of its claim carries in the saved-result store. */
const SETTLEMENT_RECORD = 'bureau-temporal/approved-call-settlement';

/**
 * The local Worker's Activities, over stores that stop a settlement's first attempt where its Run's
 * abandonment says. That attempt's Activity then fails to Temporal, which retries it, while the
 * attempt itself goes on waiting, as one Temporal gave up on goes on in a Worker that stalled.
 */
function localActivities(): SessionActivities {
  const gatedApprovals: ApprovalStateStore = {
    ...approvals,
    reserve: async (...input) => {
      await stopAt('reserve');
      return approvals.reserve(...input);
    },
    state: async (binding) => {
      const plan = abandonedAttempt();
      if (plan !== undefined) plan.bindingReads += 1;
      return approvals.state(binding);
    },
  };
  const gatedResults = replacing(
    savedResults,
    'claimStarted',
    async (...input: Parameters<ToolResultCache['claimStarted']>) => {
      if (input[1].toolName === SETTLEMENT_RECORD) await stopAt('claim');
      return savedResults.claimStarted(...input);
    },
  );
  const real = approvalActivities({
    journalPath,
    approvals: gatedApprovals,
    savedResults: gatedResults,
    // With an asset service too, so its tools join a toolbox that still signs its approvals.
    assets,
    authorityCurrent: () => authorityCurrent,
    holdSettlement: (id) => holds.get(id) ?? Promise.resolve(),
    holdEffect: (id) => effectHolds.get(id) ?? Promise.resolve(),
  });
  const abandoning =
    (settle: SessionActivities['bureauSettleToolApproval']) =>
    async (request: Parameters<SessionActivities['bureauSettleToolApproval']>[0]) => {
      const plan = abandonments.get(request.executionId);
      if (plan === undefined || Context.current().info.attempt !== 1) {
        return settle(request);
      }
      const running = settle(request);
      running.then(
        () => plan.ended.resolve('settled'),
        (error: unknown) => plan.ended.resolve((error as { type?: string }).type ?? String(error)),
      );
      const reached = await Promise.race([
        plan.reached.promise.then(() => true),
        running.then(() => false),
      ]);
      if (!reached) return running;
      throw ApplicationFailure.retryable(
        'The Worker gave up on the attempt, which still runs.',
        'FIXTURE_ABANDONED',
      );
    };
  return {
    ...real,
    bureauSettleToolApproval: abandoning(real.bureauSettleToolApproval),
    // A Run started since child agents settles its decisions as this type (COR-3187).
    bureauSettleDelegatingToolApproval: abandoning(real.bureauSettleDelegatingToolApproval),
  };
}

/** Whether a Run ended canceled. */
const canceledRun = (error: unknown) =>
  error instanceof WorkflowFailedError && error.cause instanceof CancelledFailure;

try {
  const local = await bureauOn('corvidae-approval-local');
  const policed = await bureauOn(
    'corvidae-approval-local',
    reviewedTransferPolicy(journalPath, approvals),
  );
  const lossy = await bureauOn('corvidae-approval-lossy');
  const crash = await bureauOn('corvidae-approval-crash');
  const workers = await Promise.all([
    Worker.create({
      connection,
      taskQueue: 'corvidae-approval-local',
      workflowsPath,
      activities: localActivities(),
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
  /** An approval of the call `review` holds, with the arguments it showed unless others are named. */
  const approval = (review: ReviewWait, id: string, extra: Partial<ReviewCommand> = {}) => ({
    id,
    reviewId: review.reviewId,
    revision: review.revision,
    decision: 'approve' as const,
    ...(review.arguments === undefined ? {} : { arguments: review.arguments }),
    ...extra,
  });
  const approve = async (bureau: Bureau, reference: AgentExecutionReference, id: string) => {
    const { review } = await held(bureau, reference);
    assert.deepEqual(await decide(bureau, reference, approval(review, `${id}/approve`)), {
      status: 'admitted',
      decision: 'approve',
    });
  };
  /** Asserts `answer` is a refusal before the call ran: CONFLICT, as Weft's `Cannot approve`. */
  const refusedAs = (answer: unknown, message: RegExp) => {
    const refusal = answer as { status?: string; message?: string };
    assert.equal(refusal.status, 'conflict', JSON.stringify(answer));
    assert.match(refusal.message ?? '', message);
  };
  /** Whether an approver was answered with the failure of a settlement that may have run the call. */
  const notRepeatable = (error: unknown) => {
    assert(error instanceof ApplicationFailure, String(error));
    assert.equal(error.type, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
    assert.match(error.message, /may already have run, and it is not repeat-safe/);
    return true;
  };
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };
  /** What a decision on a review the Run no longer holds answers, as Weft's `NOT_FOUND` says it. */
  const closedReview = (review: ReviewWait) => ({
    status: 'closed',
    message: `No pending review with id "${review.reviewId}"`,
  });
  /**
   * Waits until the Run has taken its cancel: a Workflow Task completed after the request. The
   * settlement the Run holds then still runs, so the Run asked no Activity to cancel.
   */
  const cancelTaken = async (reference: AgentExecutionReference) => {
    let events: Awaited<ReturnType<ReturnType<typeof handle>['fetchHistory']>>['events'] = [];
    await waitUntil(
      async () => {
        const history = await handle(reference).fetchHistory();
        events = history.events ?? [];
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
      { message: `${reference.run.id} to take its cancel` },
    );
    assert.equal(
      events.some((event) => event.activityTaskCancelRequestedEventAttributes != null),
      false,
      'The Run asked its settlement to cancel.',
    );
  };
  /** The tool results the Run's committed conversation holds, as text. */
  const committedResults = async (reference: AgentExecutionReference) => {
    const reading = await local.execution.result(reference, principal);
    assert(reading.status === 'ended', JSON.stringify(reading));
    return reading.result.conversation
      .getMessages()
      .filter((message) => message.role === 'tool-result')
      .map((message) => JSON.stringify(message.toolResult));
  };
  /**
   * What a decision on a round the held call is not at answers, as Weft's `ReviewRoundChangedError`
   * CONFLICT says it. A review's round is its revision less one.
   */
  const roundChanged = (reviewId: string, current: number, read: number) => ({
    status: 'conflict',
    message: `Review "${reviewId}" is at round ${current}, not the round ${read} you read; read it again before deciding`,
  });
  const SETTLES = 'settles Temporal approval decisions as Weft does';
  const RESTARTS = 'keeps a pending Temporal approval across a Worker restart';
  const TAINTS = 'carries session taint across a Temporal approval wait';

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
        // AC4: an approve refused before the call ran answers CONFLICT, as Weft's `Cannot
        // approve` does, records no decision and leaves the call held at its revision, so a
        // later decision settles it. Here its binding was revoked, then it expired.
        for (const cause of ['revoked', 'expired'] as const) {
          await check(SETTLES, `an approve of a ${cause} binding`, async () => {
            const refused = await start(local, 'approval', cause);
            const refusedWait = await held(local, refused);
            if (cause === 'expired') {
              expireApprovals(approvalPath, refused.run.id);
            } else {
              const stored = Object.values(
                JSON.parse(readFileSync(approvalPath, 'utf8')) as Record<string, string>,
              ).map((entry) => JSON.parse(entry) as { binding: ApprovalBindingPayload });
              const binding = stored.find(
                (entry) => entry.binding.runId === refused.run.id,
              )?.binding;
              assert(binding);
              await approvals.revoke(binding);
            }
            refusedAs(
              await decide(local, refused, approval(refusedWait.review, `${cause}/approve`)),
              /^Cannot approve: /,
            );
            const stillHeld = await held(local, refused);
            assert.deepEqual(stillHeld.review, refusedWait.review);
            assert.equal(count(`effect:transfer:${cause}`), 0);
            assert.deepEqual(
              await decide(local, refused, {
                id: `${cause}/deny`,
                reviewId: refusedWait.review.reviewId,
                revision: refusedWait.review.revision,
                decision: 'deny',
              }),
              { status: 'admitted', decision: 'deny' },
            );
            await handle(refused).result();
            assert.equal(count(`effect:transfer:${cause}`), 0);
            const [seenRefused] = seenBy(cause);
            assert(seenRefused?.includes('Tool call denied'), seenRefused);
          });
        }
        // AC4: an approve whose request authority is no longer current is refused the same way
        // and does not spend its decision ID, which settles the call once the authority is.
        await check(SETTLES, 'an approve whose authority is no longer current', async () => {
          const started = await local.execution.start({
            principal,
            agentName: 'approval',
            commandId: 'stale-authority',
            input: 'stale-authority',
            requestContext: transported,
          });
          assert.equal(started.status, 'admitted');
          const stale = started.reference;
          replays.push(stale);
          const staleWait = await held(local, stale);
          const command = approval(staleWait.review, 'stale-authority/approve');
          authorityCurrent = false;
          try {
            refusedAs(
              await decide(local, stale, command),
              /^Cannot approve: the request authority is no longer current\.$/,
            );
          } finally {
            authorityCurrent = true;
          }
          const stillHeld = await held(local, stale);
          assert.deepEqual(stillHeld.review, staleWait.review);
          assert.equal(count('effect:transfer:stale-authority'), 0);
          assert.deepEqual(await decide(local, stale, command), {
            status: 'admitted',
            decision: 'approve',
          });
          await handle(stale).result();
          assert.equal(count('effect:transfer:stale-authority'), 1);
        });
        // A second decision while the first settles is refused, as Weft refuses a review that is
        // already being resolved, and the call stays listed as held until the first settles it.
        await check(SETTLES, 'a second decision while the first settles', async () => {
          const contended = await start(local, 'approval', 'contended');
          replays.push(contended);
          const contendedWait = await held(local, contended);
          const release = Promise.withResolvers<void>();
          holds.set('contended', release.promise);
          try {
            const first = decide(
              local,
              contended,
              approval(contendedWait.review, 'contended/approve'),
            );
            await waitUntil(() => count('holding:contended') === 1, {
              message: 'the approve’s settlement to start',
            });
            refusedAs(
              await decide(local, contended, {
                id: 'contended/deny',
                reviewId: contendedWait.review.reviewId,
                revision: contendedWait.review.revision,
                decision: 'deny',
              }),
              /already being resolved/,
            );
            const during = await local.execution.wait(contended, principal);
            assert(during.status === 'waiting', JSON.stringify(during));
            assert.deepEqual(during.review, contendedWait.review);
            release.resolve();
            assert.deepEqual(await first, { status: 'admitted', decision: 'approve' });
          } finally {
            release.resolve();
            holds.delete('contended');
          }
          await handle(contended).result();
          assert.equal(count('effect:transfer:contended'), 1);
        });
        // A cancel that lands before an approve is accepted leaves no pending review, as on Weft:
        // the approve answers as a decision on a review no longer pending, and nothing runs.
        await check(SETTLES, 'an approve after the Run was canceled', async () => {
          const canceled = await start(local, 'approval', 'canceled-held');
          replays.push(canceled);
          const canceledWait = await held(local, canceled);
          await local.execution.cancel(canceled, principal);
          await assert.rejects(handle(canceled).result(), canceledRun);
          const command = approval(canceledWait.review, 'canceled-held/approve');
          assert.deepEqual(
            await decide(local, canceled, command),
            closedReview(canceledWait.review),
          );
          assert.equal(count('effect:transfer:canceled-held'), 0);
          assert.equal(count('holding:canceled-held'), 0);
        });
        // A cancel that lands once an approve is accepted waits for its settlement, as Weft runs
        // the call once its resolve has accepted the decision: the call runs once, the approve and
        // the conversation carry its real result, and then the Run ends canceled. Here the cancel
        // lands while the settlement is held before it claims the call, and then while the call
        // runs.
        for (const [at, id] of [
          ['before the call is claimed', 'canceled-settle'],
          ['while the approved call runs', 'canceled-effect'],
        ] as const) {
          await check(SETTLES, `a Run canceled ${at}`, async () => {
            const canceled = await start(local, 'approval', id);
            replays.push(canceled);
            const canceledWait = await held(local, canceled);
            const release = Promise.withResolvers<void>();
            (id === 'canceled-settle' ? holds : effectHolds).set(id, release.promise);
            try {
              const command = approval(canceledWait.review, `${id}/approve`);
              const answer = decide(local, canceled, command);
              const started =
                id === 'canceled-settle' ? `holding:${id}` : `executing:transfer:${id}`;
              await waitUntil(() => count(started) === 1, {
                message: `${started} to be journaled`,
              });
              await local.execution.cancel(canceled, principal);
              await cancelTaken(canceled);
              release.resolve();
              assert.deepEqual(await answer, { status: 'admitted', decision: 'approve' });
              await assert.rejects(handle(canceled).result(), canceledRun);
              assert.equal(count(`effect:transfer:${id}`), 1);
              const results = await committedResults(canceled);
              assert(
                results.some((result) => result.includes(`transfer:${id}`)),
                results.join('\n'),
              );
              assert.deepEqual(await decide(local, canceled, command), {
                status: 'replayed',
                decision: 'approve',
              });
            } finally {
              release.resolve();
              holds.delete(id);
              effectHolds.delete(id);
            }
          });
        }
        // A cancel waits for every decision the Run accepted before it, here one on a second call
        // held by the same step, accepted while the first call's settlement was held.
        await check(SETTLES, 'a Run canceled with two accepted approves', async () => {
          const paired = await start(local, 'approval-pair', 'paired');
          replays.push(paired);
          const pairedWait = await held(local, paired);
          const [, secondWait] = pairedWait.waits;
          assert(secondWait?.kind === 'tool-approval', JSON.stringify(pairedWait.waits));
          const release = Promise.withResolvers<void>();
          holds.set('paired:first', release.promise);
          try {
            const first = decide(local, paired, approval(pairedWait.review, 'paired/first'));
            await waitUntil(() => count('holding:paired:first') === 1, {
              message: 'the first approve’s settlement to start',
            });
            const second = decide(local, paired, {
              id: 'paired/second',
              reviewId: secondWait.reviewId,
              revision: 1,
              decision: 'approve',
            });
            await waitUntil(
              async () => {
                const history = await handle(paired).fetchHistory();
                const accepted = (history.events ?? []).filter(
                  (event) => event.workflowExecutionUpdateAcceptedEventAttributes != null,
                );
                return accepted.length === 2;
              },
              { message: 'the Run to accept both approves' },
            );
            await local.execution.cancel(paired, principal);
            await cancelTaken(paired);
            release.resolve();
            assert.deepEqual(await first, { status: 'admitted', decision: 'approve' });
            assert.deepEqual(await second, { status: 'admitted', decision: 'approve' });
            await assert.rejects(handle(paired).result(), canceledRun);
            assert.equal(count('effect:transfer:paired:first'), 1);
            assert.equal(count('effect:transfer:paired:second'), 1);
            const results = await committedResults(paired);
            for (const which of ['first', 'second']) {
              assert(
                results.some((result) => result.includes(`transfer:paired:${which}`)),
                results.join('\n'),
              );
            }
          } finally {
            release.resolve();
            holds.delete('paired:first');
          }
        });
        // An operator who terminates a Run while an approve settles is not the settlement's own
        // failure: the approve answers as a decision on a review no longer pending, as before.
        await check(SETTLES, 'a Run terminated while an approve settles', async () => {
          const terminated = await start(local, 'approval', 'terminated-settle');
          const terminatedWait = await held(local, terminated);
          const release = Promise.withResolvers<void>();
          release.promise.catch(() => undefined);
          holds.set('terminated-settle', release.promise);
          try {
            const answer = decide(
              local,
              terminated,
              approval(terminatedWait.review, 'terminated-settle/approve'),
            );
            await waitUntil(() => count('holding:terminated-settle') === 1, {
              message: 'the approve’s settlement to start',
            });
            await handle(terminated).terminate('An operator ended the Run.');
            assert.deepEqual(await answer, closedReview(terminatedWait.review));
          } finally {
            // The held settlement ends without running the call.
            release.reject(new Error('The settlement was ended.'));
            holds.delete('terminated-settle');
          }
          assert.equal(count('effect:transfer:terminated-settle'), 0);
        });
        // An attempt Temporal gave up on that still runs, held before it claims the call while
        // the retry runs it: the retry's claim fences it, so it never reaches the call's binding,
        // and the call runs once.
        await check(SETTLES, 'an attempt abandoned before its claim', async () => {
          const abandoned = await start(local, 'approval', 'abandoned-claim');
          replays.push(abandoned);
          const abandonedWait = await held(local, abandoned);
          const plan = abandonAt(abandoned, 'claim');
          try {
            assert.deepEqual(
              await decide(
                local,
                abandoned,
                approval(abandonedWait.review, 'abandoned-claim/approve'),
              ),
              { status: 'admitted', decision: 'approve' },
            );
            await handle(abandoned).result();
            plan.release.resolve();
            assert.equal(await plan.ended.promise, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
            assert.equal(count('effect:transfer:abandoned-claim'), 1);
            assert.equal(count(`reserve:${abandoned.run.id}`), 1);
            // The claim, not the binding's single use, stopped it: it never read the binding.
            assert.equal(plan.bindingReads, 0);
          } finally {
            plan.release.resolve();
            abandonments.delete(abandoned.run.id);
          }
        });
        // An attempt that claimed the call and then stopped, before the call ran: the retry finds
        // the claim and fails closed, as a call that may have run, and that failure reaches the
        // approver. It never runs the call, nor answers `Cannot approve`.
        await check(SETTLES, 'an attempt that stops after its claim', async () => {
          const stopped = await start(local, 'approval', 'claimed-stops');
          replays.push(stopped);
          const stoppedWait = await held(local, stopped);
          const plan = abandonAt(stopped, 'reserve');
          try {
            await assert.rejects(
              decide(local, stopped, approval(stoppedWait.review, 'claimed-stops/approve')),
              notRepeatable,
            );
            await assert.rejects(handle(stopped).result(), (error: unknown) => {
              assert(error instanceof WorkflowFailedError);
              assert(error.cause instanceof ActivityFailure);
              assert(error.cause.cause instanceof ApplicationFailure);
              assert.equal(error.cause.cause.type, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
              return true;
            });
            // The stopped attempt never goes on to run the call.
            plan.release.reject(new Error('The Worker stopped after the claim.'));
            await plan.ended.promise;
            assert.equal(count('effect:transfer:claimed-stops'), 0);
          } finally {
            plan.release.reject(new Error('The Worker stopped after the claim.'));
            abandonments.delete(stopped.run.id);
          }
        });
        // AC4: an approve may edit the call's arguments, as on Weft, and the call resumes with
        // them, unless the review policy refuses edits, as Weft's does. A tool whose policy asks
        // for approval asks again for arguments it was not shown, as on Weft, which supersedes the
        // review with its next round, so the edited call is held again and then runs.
        await check(SETTLES, 'an approve with edited arguments', async () => {
          const edited = await start(local, 'approval', 'edited');
          replays.push(edited);
          const editedWait = await held(local, edited);
          const superseding = approval(editedWait.review, 'edited/approve', {
            arguments: { id: 'edited-by-owner' },
          });
          assert.deepEqual(await decide(local, edited, superseding), {
            status: 'admitted',
            decision: 'approve',
            superseded: true,
          });
          const reheld = await held(local, edited);
          assert.equal(reheld.review.reviewId, editedWait.review.reviewId);
          assert.equal(reheld.review.revision, 2);
          assert.deepEqual(reheld.review.arguments, { id: 'edited-by-owner' });
          assert.equal(count('effect:transfer:edited-by-owner'), 0);
          // A superseded decision is not final, as Weft keeps no resolved record of it: sent
          // again, it names a round the call has moved past, and is refused as Weft refuses a
          // round that changed, never replayed as an approve while the call is held again.
          assert.deepEqual(
            await decide(local, edited, superseding),
            roundChanged(editedWait.review.reviewId, 1, 0),
          );
          const stillReheld = await held(local, edited);
          assert.deepEqual(stillReheld.review, reheld.review);
          assert.equal(count('effect:transfer:edited-by-owner'), 0);
          await approve(local, edited, 'edited/reheld');
          await handle(edited).result();
          assert.equal(count('effect:transfer:edited-by-owner'), 1);
          assert.equal(count('effect:transfer:edited'), 0);
        });
        // Bureau's reviewed-tools policy matches a held call by its signed approval and the agent
        // its binding names, as on Weft, so it refuses an edit of a call it protects and lets an
        // edit of any other call resume.
        await check(SETTLES, 'an edit the review policy refuses', async () => {
          const refusedEdit = await start(policed, 'reviewed:approval', 'policed');
          replays.push(refusedEdit);
          const policedWait = await held(policed, refusedEdit);
          await assert.rejects(
            decide(
              policed,
              refusedEdit,
              approval(policedWait.review, 'policed/edit', { arguments: { id: 'someone-else' } }),
            ),
            (error: unknown) => {
              assert.equal((error as { code?: string }).code, 'BAD_REQUEST');
              assert.match(
                (error as Error).message,
                /^Review decision requires reviewer authority, the displayed round, and unchanged arguments$/,
              );
              return true;
            },
          );
          const { arguments: _shown, ...unedited } = approval(
            policedWait.review,
            'policed/approve',
          );
          // As Weft's matching policy does, it requires a reviewer, whom its `mayDecide` must let
          // decide: a decision with none is refused as an edit is, and one by a reviewer the
          // policy refuses is answered as a review that is not pending. Each leaves the call held.
          await assert.rejects(decide(policed, refusedEdit, unedited), (error: unknown) => {
            assert.equal((error as { code?: string }).code, 'BAD_REQUEST');
            assert.equal(
              (error as Error).message,
              'Review decision requires reviewer authority, the displayed round, and unchanged arguments',
            );
            return true;
          });
          for (const decided of ['approve', 'deny'] as const) {
            await assert.rejects(
              decide(policed, refusedEdit, {
                ...unedited,
                id: `policed/${decided}-refused-reviewer`,
                decision: decided,
                reviewer: principalFromApiKey({ subject: 'someone-else', scopes: [] }),
              }),
              (error: unknown) => {
                assert.equal((error as { code?: string }).code, 'NOT_FOUND');
                assert.equal(
                  (error as Error).message,
                  `No pending review with id "${policedWait.review.reviewId}"`,
                );
                return true;
              },
            );
          }
          const stillHeld = await held(policed, refusedEdit);
          assert.deepEqual(stillHeld.review, policedWait.review);
          assert.equal(count('effect:transfer:policed'), 0);
          assert.equal(count('effect:transfer:someone-else'), 0);
          assert.deepEqual(
            await decide(policed, refusedEdit, {
              ...unedited,
              reviewer: principalFromApiKey({ subject: POLICY_REVIEWER, scopes: [] }),
            }),
            { status: 'admitted', decision: 'approve' },
          );
          await handle(refusedEdit).result();
          assert.equal(count('effect:transfer:policed'), 1);
          assert.equal(count('effect:transfer:someone-else'), 0);
        });
        await check(SETTLES, 'an edit the review policy does not protect', async () => {
          const unprotected = await start(policed, 'approval', 'unprotected');
          const unprotectedWait = await held(policed, unprotected);
          assert.deepEqual(
            await decide(
              policed,
              unprotected,
              approval(unprotectedWait.review, 'unprotected/edit', {
                arguments: { id: 'unprotected-edit' },
              }),
            ),
            { status: 'admitted', decision: 'approve', superseded: true },
          );
          await approve(policed, unprotected, 'unprotected/reheld');
          await handle(unprotected).result();
          assert.equal(count('effect:transfer:unprotected-edit'), 1);
          assert.equal(count('effect:transfer:unprotected'), 0);
        });

        // AC4: a decision on another revision or another review leaves the call held; AC6:
        // another principal is answered as an unknown Run is.
        const guarded = await start(local, 'approval', 'guarded');
        const guardedWait = await held(local, guarded);
        const decision = {
          id: 'guarded/approve',
          reviewId: guardedWait.review.reviewId,
          revision: 1,
          decision: 'approve',
          arguments: { id: 'guarded' },
        } as const;
        // Another revision is refused as Weft refuses a round that changed.
        assert.deepEqual(
          await decide(local, guarded, { ...decision, id: 'guarded/stale', revision: 2 }),
          roundChanged(guardedWait.review.reviewId, 0, 1),
        );
        assert.deepEqual(
          await decide(local, guarded, {
            ...decision,
            id: 'guarded/other-review',
            reviewId: guardedWait.review.reviewId.replace(
              String(guardedWait.review.callId),
              'another-call',
            ),
          }),
          { status: 'review-mismatch' },
        );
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
        verified(SETTLES);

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
        await approve(lossy, lostSafe, 'lost-safe');
        await handle(lostSafe).result();
        assert.equal(count('effect:charge:lost-safe'), 1);
        const [seenSafe] = seenBy('lost-safe');
        assert(seenSafe?.includes('charge:lost-safe'), seenSafe);
        // The settlement's failure reaches the approver, as Weft's `resumeApproval` error reaches
        // the caller of `bureau.reviews.resolve`, and no admitted approve is recorded for it.
        await check(RESTARTS, 'an approve whose settlement fails answers its error', async () => {
          const lostUnsafe = await start(lossy, 'approval', 'lost-unsafe');
          replays.push(lostUnsafe);
          const unsafeWait = await held(lossy, lostUnsafe);
          const command = approval(unsafeWait.review, 'lost-unsafe/approve');
          await assert.rejects(decide(lossy, lostUnsafe, command), notRepeatable);
          await assert.rejects(handle(lostUnsafe).result(), (error: unknown) => {
            assert(error instanceof WorkflowFailedError);
            assert(error.cause instanceof ActivityFailure);
            const failure = error.cause.cause;
            assert(failure instanceof ApplicationFailure);
            assert.equal(failure.type, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
            assert.equal(failure.nonRetryable, true);
            return true;
          });
          assert.deepEqual(
            await decide(lossy, lostUnsafe, command),
            closedReview(unsafeWait.review),
          );
          assert.equal(count('effect:transfer:lost-unsafe'), 1);
        });
        // AC8: an approved call whose Activity lost its result after the effect, by which time
        // the store purged the binding the call consumed, is never held again: the next attempt
        // reads the missing binding as a call that may have run, and fails as the store that
        // kept it would make it fail, so no later decision writes a refusal over the call.
        await check(RESTARTS, 'a settlement retried after its binding was purged', async () => {
          const purged = await start(lossy, 'approval', 'lost-purged');
          replays.push(purged);
          const purgedWait = await held(lossy, purged);
          await assert.rejects(
            decide(lossy, purged, approval(purgedWait.review, 'lost-purged/approve')),
            notRepeatable,
          );
          let reopened = false;
          await waitUntil(
            async () => {
              const now = await lossy.execution.wait(purged, principal);
              reopened = now.status === 'waiting' && count('effect:transfer:lost-purged') === 1;
              if (reopened) return true;
              const description = await handle(purged).describe();
              return description.status.name !== 'RUNNING';
            },
            { message: 'the purged settlement to end the Run or hold the call again' },
          );
          assert.equal(reopened, false, 'The call that ran was held for approval again.');
          await assert.rejects(handle(purged).result(), (error: unknown) => {
            assert(error instanceof WorkflowFailedError);
            assert(error.cause instanceof ActivityFailure);
            const failure = error.cause.cause;
            assert(failure instanceof ApplicationFailure);
            assert.equal(failure.type, 'BUREAU_APPROVED_CALL_NOT_REPEATABLE');
            return true;
          });
          assert.equal(count('effect:transfer:lost-purged'), 1);
          assert.deepEqual(seenBy('lost-purged'), []);
        });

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
        // An approve answers once its settlement does, so it is awaited after the restart.
        const approvedAcrossRestart = approve(crash, restarted, 'restarted');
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
        await approvedAcrossRestart;
        assert.equal(count('effect:transfer:restarted'), 1);
        assert.equal(count('generate:restarted:0'), 1);
        assert.equal(count('generate:restarted:1'), 1);
        // AC10: the histories of a refused approve sent again, a decision refused while another
        // settled, an edited call held again, and a settlement that ended its Run all replay.
        await check(
          RESTARTS,
          'replays the histories of refused and failed settlements',
          async () => {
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
          },
        );
        verified(RESTARTS);

        // AC9: the taint the asking step raised holds through the wait into the next step.
        const tainted = await start(local, 'approval-taint', 'tainted');
        await held(local, tainted);
        assert.equal(count('taint:tainted:0:false'), 1);
        await approve(local, tainted, 'tainted');
        await handle(tainted).result();
        assert.equal(count('taint:tainted:1:true'), 1);
        // A guardrail scans an approved call's result at the step index Weft scans it at, 0,
        // whichever step asked: here the second.
        await check(TAINTS, 'scans an approved call at Weft’s step index', async () => {
          const scanned = await start(local, 'approval-scan', 'scan-step');
          await approve(local, scanned, 'scan-step');
          await handle(scanned).result();
          assert.equal(count('effect:inspect:scan-step'), 1);
          assert.deepEqual(
            readJournal(journalPath).filter((event) =>
              event.startsWith(`scan-step:${scanned.run.id}:`),
            ),
            [`scan-step:${scanned.run.id}:0`],
          );
        });
        verified(TAINTS);
      }),
    ),
  );
  await Promise.all([local.dispose(), policed.dispose(), lossy.dispose(), crash.dispose()]);
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal approvals verified.\n');
} finally {
  parentInput.close();
  process.stdin.destroy();
  await assets.shutdown();
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
