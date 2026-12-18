/**
 * A Temporal session whose held tool call's approval lapses at its signed binding's `expiresAt`, as
 * a Weft tool approval expires (COR-3183), against a real Temporal server. A decision that lands
 * after the lapse is answered as Weft answers one on an expired review, and a Run whose step held
 * only calls that lapsed ends with that step's result. The test starts and kills the Worker
 * process this scenario asks for, which runs the Runs as well as their Activities. It runs one
 * phase, its second argument: `lapse` or `restart`.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { createBureau, type AgentExecutionReference, type Bureau } from '@lostgradient/bureau';
import { createTemporalBureauExecution } from '@lostgradient/bureau/temporal';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import {
  sessionStateQuery,
  type ReviewCommand,
  type ReviewWait,
  type SessionState,
} from './contract';
import {
  APPROVAL_AGENTS,
  approvalActivities,
  approvalDefinition,
  approvalStore,
  countOf,
  savedResultFile,
} from './session-approval-fixtures.test-support';
import {
  APPROVAL_VERIFIED,
  APPROVAL_WORKER_DONE,
  APPROVAL_WORKER_KILL,
  APPROVAL_WORKER_START,
} from './session-approval-protocol.test-support';

const [workflowsPath, phase] = process.argv.slice(2);
/**
 * Each phase runs in a process of its own, so neither waits out the other's approval lifetimes:
 * `lapse` lets approvals lapse on a running Worker, and `restart` across a killed one.
 */
assert(phase === 'lapse' || phase === 'restart', `Unknown phase "${phase}".`);
assert(workflowsPath);
const parentInput = createInterface({ input: process.stdin });
const parentLines = parentInput[Symbol.asyncIterator]();
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
// The journal and both stores live outside every Worker process.
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-expiry-'));
const journalPath = join(directory, 'journal.json');
const approvalPath = join(directory, 'approvals.json');
const savedPath = join(directory, 'saved-results.json');
const scope = 'corvidae-expiry';
const principal = 'operator';
const connection = environment.nativeConnection;
const approvals = approvalStore(approvalPath, journalPath);
const savedResults = savedResultFile(savedPath);

/**
 * How long an approval lasts on the queues whose approvals are meant to lapse: long enough for the
 * scenario to see the call held and decide it first where it means to, short enough to wait out.
 */
const LAPSING_TTL_MILLISECONDS = 6_000;
/** How long an approval lasts on the restart queue: long enough to replace the killed Worker. */
const RESTART_TTL_MILLISECONDS = 10_000;
/**
 * How long an approval lasts on the tie queue: long enough for its workflow Worker to stop and its
 * held settlement to complete before the other call's lapse timer fires.
 */
const TIE_TTL_MILLISECONDS = 15_000;

const EXPIRES = 'expires a held Temporal approval at its binding';
const ENDS = 'ends a Temporal Run whose approvals all expired';
const RESTARTS = "keeps a Temporal approval's expiry across a Worker restart";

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
/** The settlements the lapsing Worker holds, by the held call's `id`, until each promise settles. */
const holds = new Map<string, Promise<void>>();
/** The approved calls the lapsing Worker holds once they started, by `id`, until each settles. */
const effects = new Map<string, Promise<void>>();
/** The Runs whose closed histories the scenario replays at its end. */
const replays: AgentExecutionReference[] = [];

/** What a decision on a review no longer pending answers, as Weft's `NOT_FOUND` says it. */
const closedReview = (reviewId: string) => ({
  status: 'closed',
  message: `No pending review with id "${reviewId}"`,
});

/** The Run's state, as its state Query answers it. */
const stateOf = (reference: AgentExecutionReference) =>
  handle(reference).query<SessionState>(sessionStateQuery);

/** How many decision Updates naming `decisionId` the Run has accepted, as its history records. */
async function acceptedDecisions(
  reference: AgentExecutionReference,
  decisionId: string,
): Promise<number> {
  const history = await handle(reference).fetchHistory();
  const named = JSON.stringify(decisionId);
  return (history.events ?? []).filter((event) => {
    const request = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest;
    return (request?.input?.args?.payloads ?? []).some(
      (payload) =>
        payload.data !== null &&
        payload.data !== undefined &&
        new TextDecoder().decode(payload.data).includes(named),
    );
  }).length;
}

/** The binding expiry of every call the Run's first step held, as the step committed it. */
async function committedExpiries(reference: AgentExecutionReference): Promise<number[]> {
  const { result } = await stateOf(reference);
  return (result?.steps[0]?.results ?? []).flatMap((asked) => {
    const expiresAt = asked.pendingApproval?.approvalBinding?.expiresAt;
    return typeof expiresAt === 'number' ? [expiresAt] : [];
  });
}

try {
  const lapsing = await bureauOn('corvidae-expiry-lapsing');
  const lasting = await bureauOn('corvidae-expiry-lasting');
  const crash = await bureauOn('corvidae-expiry-crash');
  const keeping = await bureauOn('corvidae-expiry-kept');
  const workers = await Promise.all([
    Worker.create({
      connection,
      taskQueue: 'corvidae-expiry-lapsing',
      workflowsPath,
      activities: approvalActivities({
        journalPath,
        approvals,
        savedResults,
        approvalBindingTtlMs: LAPSING_TTL_MILLISECONDS,
        holdSettlement: (id) => holds.get(id) ?? Promise.resolve(),
        holdEffect: (id) => effects.get(id) ?? Promise.resolve(),
      }),
    }),
    Worker.create({
      connection,
      taskQueue: 'corvidae-expiry-lasting',
      workflowsPath,
      activities: approvalActivities({ journalPath, approvals, savedResults }),
    }),
  ]);
  const [lapsingWorker, lastingWorker] = workers;
  const start = async (bureau: Bureau, agentName: string, id: string) => {
    const started = await bureau.execution.start({
      principal,
      agentName,
      commandId: id,
      input: id,
    });
    assert.equal(started.status, 'admitted');
    replays.push(started.reference);
    return started.reference;
  };
  /** The Run's wait, once it holds `calls` tool calls for approval. */
  const held = async (bureau: Bureau, reference: AgentExecutionReference, calls = 1) => {
    let wait: Awaited<ReturnType<Bureau['execution']['wait']>> | undefined;
    await waitUntil(
      async () => {
        wait = await bureau.execution.wait(reference, principal);
        return (
          wait.status === 'waiting' &&
          wait.waits.length === calls &&
          wait.waits.every((open) => open.kind === 'tool-approval')
        );
      },
      { message: `${reference.run.id} to hold ${calls} call(s) for approval` },
    );
    assert(wait?.status === 'waiting' && wait.review !== undefined);
    return { waits: wait.waits, review: wait.review, wakeAt: wait.wakeAt };
  };
  const decide = (bureau: Bureau, reference: AgentExecutionReference, command: ReviewCommand) => {
    assert(bureau.execution.review);
    return bureau.execution.review(reference, principal, command);
  };
  const decision = (
    review: Pick<ReviewWait, 'reviewId' | 'revision'>,
    id: string,
    decided: ReviewCommand['decision'],
  ): ReviewCommand => ({
    id,
    reviewId: review.reviewId,
    revision: review.revision,
    decision: decided,
    ...(decided === 'reject' ? { reason: 'Too late.' } : {}),
  });
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };
  /**
   * The lapse cases, which run side by side, so the phase waits out each approval lifetime once:
   * each has Runs, command IDs and journal events of its own, and the tie case its own queue and
   * Workers. The stores and the journal are files each operation reads and writes whole, in one
   * synchronous call, so cases that interleave lose nothing.
   */
  const lapseCases: Promise<void>[] = [];
  const beside = (...args: Parameters<typeof check>) => {
    lapseCases.push(check(...args));
  };

  await lapsingWorker.runUntil(() =>
    lastingWorker.runUntil(async () => {
      if (phase !== 'lapse') return;
      // AC1, AC2, AC6: a call no one decides lapses at its binding's expiry, on a timer of
      // Workflow time: the Run no longer offers it, the call never runs, and every decision after
      // the lapse is answered as Weft answers one on an expired review.
      beside(EXPIRES, 'a held approval lapses at its binding', async () => {
        const lapse = await start(lapsing, 'approval', 'lapse');
        const { review, wakeAt } = await held(lapsing, lapse);
        assert.equal(wakeAt, null);
        const [expiresAt] = await committedExpiries(lapse);
        assert.equal(review.expiresAt, expiresAt);
        await handle(lapse).result();
        const state = await stateOf(lapse);
        assert.deepEqual(state.approvals, []);
        assert.equal(state.expired?.length, 1);
        const [lapsed] = state.expired ?? [];
        assert.equal(lapsed?.wait.reviewId, review.reviewId);
        assert(expiresAt !== undefined && (lapsed?.at ?? 0) >= expiresAt, JSON.stringify(lapsed));
        assert.deepEqual(await lapsing.execution.wait(lapse, principal), {
          status: 'not-waiting',
        });
        for (const decided of ['approve', 'deny', 'reject'] as const) {
          assert.deepEqual(
            await decide(lapsing, lapse, decision(review, `lapse/${decided}`, decided)),
            closedReview(review.reviewId),
          );
        }
        assert.equal(count('effect:transfer:lapse'), 0);
      });

      // AC2, AC4: two calls held by one step. The first's deny is accepted before the lapse and
      // held while it settles, so it does not lapse; the second lapses meanwhile. A decision on the
      // second, which lands while the Run still holds the first, finds it lapsed, as Weft answers
      // a decision on an expired review. The Run waits until each call is settled or lapsed, and
      // then takes its next step, as it does after any decision.
      beside([EXPIRES, ENDS], 'a decision once one of two calls lapsed', async () => {
        const mixed = await start(lapsing, 'approval-pair', 'mixed');
        await held(lapsing, mixed, 2);
        const mixedState = await stateOf(mixed);
        const [first, second] = mixedState.approvals ?? [];
        assert(first && second);
        const release = Promise.withResolvers<void>();
        holds.set('mixed:first', release.promise);
        try {
          const denied = decide(lapsing, mixed, decision(first, 'mixed/first-deny', 'deny'));
          await waitUntil(() => count('holding:mixed:first') === 1, {
            message: 'the first call’s deny to start settling',
          });
          // The second call's approval lapses while the first's deny settles.
          await waitUntil(
            async () => {
              const now = await lapsing.execution.wait(mixed, principal);
              return (
                now.status !== 'waiting' ||
                now.waits.every((open) => open.reviewId !== second.reviewId)
              );
            },
            { message: 'the second call’s approval to lapse' },
          );
          for (const decided of ['approve', 'deny'] as const) {
            assert.deepEqual(
              await decide(lapsing, mixed, decision(second, `mixed/second-${decided}`, decided)),
              closedReview(second.reviewId),
            );
          }
          assert.equal(count('generate:mixed:1'), 0);
          // `wait` leaves a lapsed call out by the host's clock, before the Run's own timer lets it
          // go, so the deny is held until the Run itself has let the second call go: the deny then
          // settles last, whatever the load on the server's timers.
          await waitUntil(
            async () => {
              const now = await stateOf(mixed);
              return now.expired?.some(({ wait }) => wait.reviewId === second.reviewId) === true;
            },
            { message: 'the Run to let the second call go' },
          );
          release.resolve();
          assert.deepEqual(await denied, { status: 'admitted', decision: 'deny' });
        } finally {
          release.resolve();
          holds.delete('mixed:first');
        }
        await handle(mixed).result();
        const state = await stateOf(mixed);
        assert.deepEqual(
          state.expired?.map(({ wait }) => wait.reviewId),
          [second.reviewId],
        );
        assert.equal(count('generate:mixed:1'), 1);
        assert.equal(count('effect:transfer:mixed:first'), 0);
        assert.equal(count('effect:transfer:mixed:second'), 0);
      });

      // AC4: a step whose calls all lapse ends the Run with that step's result: no further
      // generation, no row written, and each waiting row stays as the step left it.
      beside(ENDS, 'a Run whose calls all lapsed', async () => {
        const unanswered = await start(lapsing, 'approval-pair', 'unanswered');
        await held(lapsing, unanswered, 2);
        const reading = await (async () => {
          await handle(unanswered).result();
          return lapsing.execution.result(unanswered, principal);
        })();
        assert(reading.status === 'completed', JSON.stringify(reading));
        assert.equal(reading.result.steps.length, 1);
        assert.deepEqual(
          reading.result.steps[0]?.results.map((result) => result.outcome),
          ['action_required', 'action_required'],
        );
        const rows = reading.result.conversation
          .getMessages()
          .filter((message) => message.role === 'tool-result');
        assert.deepEqual(
          rows.map((row) => row.toolResult?.outcome),
          ['action_required', 'action_required'],
        );
        assert.equal(count('generate:unanswered:0'), 1);
        assert.equal(count('generate:unanswered:1'), 0);
        const unansweredState = await stateOf(unanswered);
        assert.equal(unansweredState.expired?.length, 2);
      });

      // AC4 (correction 1, item 2): input the Run admitted while it held the call is delivered
      // once the call lapses, as a new message to a stopped Weft run starts work and is answered:
      // the Run takes its next step with it, and its receipt is never `rejected`.
      beside(ENDS, 'input admitted while a call was held, then the call lapsed', async () => {
        const waiting = await start(lapsing, 'approval', 'delivered');
        await held(lapsing, waiting);
        const sent = await lapsing.execution.input(waiting, {
          id: 'delivered/message',
          payload: 'One more thing.',
          deliveryMode: 'queue',
          principal,
        });
        assert(
          sent.status === 'recorded' && sent.admission.outcome === 'admitted',
          JSON.stringify(sent),
        );
        await handle(waiting).result();
        const receipt = await lapsing.execution.inputReceipt(
          waiting,
          principal,
          'delivered/message',
        );
        assert(receipt.status === 'recorded', JSON.stringify(receipt));
        assert.equal(receipt.receipt.state, 'promoted');
        assert.equal(count('generate:delivered:1'), 1);
        assert.equal(count('effect:transfer:delivered'), 0);
        const deliveredState = await stateOf(waiting);
        assert.equal(deliveredState.expired?.length, 1);
        // The step that answered the input sees it after the lapsed call's row, which stays as
        // the step that asked left it.
        const reading = await lapsing.execution.result(waiting, principal);
        assert(reading.status === 'completed', JSON.stringify(reading));
        const messages = reading.result.conversation.getMessages();
        const rows = messages.filter((message) => message.role === 'tool-result');
        assert.deepEqual(
          rows.map((row) => row.toolResult?.outcome),
          ['action_required'],
        );
        const lapsedRow = messages.indexOf(rows[0] as (typeof messages)[number]);
        const deliveredAt = messages.findIndex(
          (message) => message.role === 'user' && message.content === 'One more thing.',
        );
        assert(deliveredAt > lapsedRow, JSON.stringify(messages));
      });

      // AC4 (correction 2, item 2): input whose own `expiresAt` passed while the Run held the
      // call is not pending when the call lapses: it settles `expired`, as a step start settles
      // it, and the Run ends with the step's result and generates nothing more, as an expired
      // message to a stopped Weft run starts nothing.
      beside(ENDS, 'input that expired while a call was held, then the call lapsed', async () => {
        const waiting = await start(lapsing, 'approval', 'stale-input');
        const { review } = await held(lapsing, waiting);
        const lapsesAt = review.expiresAt;
        assert(lapsesAt !== undefined);
        // The input expires before the call lapses, so it has expired when the lapse's timer
        // fires.
        const sent = await lapsing.execution.input(waiting, {
          id: 'stale-input/message',
          payload: 'Too late.',
          deliveryMode: 'queue',
          principal,
          expiresAt: new Date(lapsesAt - 500).toISOString(),
        });
        assert(
          sent.status === 'recorded' && sent.admission.outcome === 'admitted',
          JSON.stringify(sent),
        );
        await handle(waiting).result();
        const receipt = await lapsing.execution.inputReceipt(
          waiting,
          principal,
          'stale-input/message',
        );
        assert(receipt.status === 'recorded', JSON.stringify(receipt));
        assert.equal(receipt.receipt.state, 'expired');
        assert.equal(count('generate:stale-input:0'), 1);
        assert.equal(count('generate:stale-input:1'), 0);
        const reading = await lapsing.execution.result(waiting, principal);
        assert(reading.status === 'completed', JSON.stringify(reading));
        assert.equal(reading.result.steps.length, 1);
        assert.deepEqual(
          reading.result.conversation
            .getMessages()
            .filter((message) => message.role === 'tool-result')
            .map((row) => row.toolResult?.outcome),
          ['action_required'],
        );
      });

      // AC4 (correction 1, item 5): one call decided and settled while the other is still
      // pending, which then lapses: the last call to finish lapsed, so the Run ends with the step's
      // result and generates nothing more, as Weft answers the decision `waiting` and starts
      // nothing when the other review expires.
      beside(ENDS, 'one call settled, then the other lapsed', async () => {
        const settledFirst = await start(lapsing, 'approval-pair', 'settled-first');
        await held(lapsing, settledFirst, 2);
        const heldState = await stateOf(settledFirst);
        const [first, second] = heldState.approvals ?? [];
        assert(first && second);
        assert.deepEqual(
          await decide(lapsing, settledFirst, decision(first, 'settled-first/deny', 'deny')),
          { status: 'admitted', decision: 'deny' },
        );
        await handle(settledFirst).result();
        const state = await stateOf(settledFirst);
        assert.deepEqual(
          state.expired?.map(({ wait }) => wait.reviewId),
          [second.reviewId],
        );
        assert.equal(count('generate:settled-first:1'), 0);
        assert.equal(count('effect:transfer:settled-first:first'), 0);
        assert.equal(count('effect:transfer:settled-first:second'), 0);
      });

      // AC2, AC3 (correction 1, item 3): an approve the Run accepted before the lapse, whose call
      // is running when the binding's expiry passes, sent again under its decision ID, is answered
      // by the Run once it settles, not refused on the host's clock; another decision ID on the
      // call is refused as one on a review no longer pending.
      beside(EXPIRES, 'a decision sent again across the lapse', async () => {
        const resent = await start(lapsing, 'approval', 'resent');
        const { review } = await held(lapsing, resent);
        const release = Promise.withResolvers<void>();
        effects.set('resent', release.promise);
        try {
          const approve = decision(review, 'resent/approve', 'approve');
          const approved = decide(lapsing, resent, approve);
          await waitUntil(() => count('executing:transfer:resent') === 1, {
            message: 'the approved call to start running',
          });
          // The binding's expiry passes while the call runs: `wait` no longer offers it.
          await waitUntil(
            async () => {
              const now = await lapsing.execution.wait(resent, principal);
              return now.status !== 'waiting';
            },
            { message: 'the running call’s approval to lapse' },
          );
          assert.deepEqual(
            await decide(lapsing, resent, decision(review, 'resent/deny', 'deny')),
            closedReview(review.reviewId),
          );
          // Sent again, it waits in the Run for the settlement, which the held call still holds,
          // so it answers nothing before the Run has taken it.
          const again = decide(lapsing, resent, approve);
          let early: Awaited<typeof again> | undefined;
          void again.then(
            (answer) => {
              early = answer;
            },
            () => undefined,
          );
          await waitUntil(
            async () => early !== undefined || (await acceptedDecisions(resent, approve.id)) === 2,
            { message: 'the decision sent again to reach the Run' },
          );
          assert.equal(early, undefined, JSON.stringify(early));
          release.resolve();
          assert.deepEqual(await approved, { status: 'admitted', decision: 'approve' });
          const answer = await again;
          assert(
            (answer.status === 'admitted' || answer.status === 'replayed') &&
              answer.decision === 'approve',
            JSON.stringify(answer),
          );
        } finally {
          release.resolve();
          effects.delete('resent');
        }
        await handle(resent).result();
        assert.equal(count('effect:transfer:resent'), 1);
        assert.equal(count('generate:resent:1'), 1);
        const resentState = await stateOf(resent);
        assert.deepEqual(resentState.expired, []);
      });

      // AC3: a decision accepted before the lapse settles as before, and the call runs once. A
      // different decision after one was recorded still conflicts, while the Run holds another.
      beside(EXPIRES, 'a decision accepted before the lapse', async () => {
        const decided = await start(lasting, 'approval-pair', 'decided');
        const { waits } = await held(lasting, decided, 2);
        const state = await stateOf(decided);
        const [first, second] = state.approvals ?? [];
        assert(first && second && waits.length === 2);
        assert.deepEqual(
          await decide(lasting, decided, decision(first, 'decided/first-approve', 'approve')),
          { status: 'admitted', decision: 'approve' },
        );
        assert.deepEqual(
          await decide(lasting, decided, decision(first, 'decided/first-deny', 'deny')),
          { status: 'conflict' },
        );
        assert.deepEqual(
          await decide(lasting, decided, decision(second, 'decided/second-approve', 'approve')),
          { status: 'admitted', decision: 'approve' },
        );
        await handle(decided).result();
        assert.equal(count('effect:transfer:decided:first'), 1);
        assert.equal(count('effect:transfer:decided:second'), 1);
        const decidedState = await stateOf(decided);
        assert.deepEqual(decidedState.expired, []);
      });

      // AC4 (correction 2, item 3): one call's settlement and the other call's lapse reach the
      // Run in one Workflow Task. The Run lets the lapsed call go first and counts the settlement
      // as finishing last, whatever order the history records the two in within that task, so it
      // takes its next step. Here the history records the settlement first, which by history
      // order alone would make the lapse last and end the Run.
      beside(ENDS, 'a settlement and a lapse in one Workflow Task', async () => {
        const taskQueue = 'corvidae-expiry-tie';
        const tie = await bureauOn(taskQueue);
        const release = Promise.withResolvers<void>();
        // Only Activities run here, so the settlement completes while no Worker runs the Run.
        const activityWorker = await Worker.create({
          connection,
          taskQueue,
          activities: approvalActivities({
            journalPath,
            approvals,
            savedResults,
            approvalBindingTtlMs: TIE_TTL_MILLISECONDS,
            holdSettlement: (id) => (id === 'tie:first' ? release.promise : Promise.resolve()),
          }),
        });
        const runWorkflows = async (run: () => Promise<void>) => {
          const workflowWorker = await Worker.create({ connection, taskQueue, workflowsPath });
          await workflowWorker.runUntil(run);
        };
        const events = async (reference: AgentExecutionReference) => {
          const history = await handle(reference).fetchHistory();
          return history.events ?? [];
        };
        try {
          await activityWorker.runUntil(async () => {
            let reference: AgentExecutionReference | undefined;
            let second: ReviewWait | undefined;
            let denied: Promise<unknown> | undefined;
            await runWorkflows(async () => {
              reference = await start(tie, 'approval-pair', 'tie');
              await held(tie, reference, 2);
              const heldState = await stateOf(reference);
              const [heldFirst, heldSecond] = heldState.approvals ?? [];
              assert(heldFirst && heldSecond);
              second = heldSecond;
              denied = decide(tie, reference, decision(heldFirst, 'tie/deny', 'deny'));
              await waitUntil(() => count('holding:tie:first') === 1, {
                message: 'the first call’s settlement to start',
              });
            });
            assert(reference && second && denied);
            const run = reference;
            // No Worker runs the Run now: the settlement completes, and then the other call's
            // lapse timer fires, so one Workflow Task carries both, in that order.
            release.resolve();
            const completedAt = async () => {
              const recorded = await events(run);
              // A Run started since child agents settles as `bureauSettleDelegatingToolApproval`.
              const scheduled = recorded.find((event) =>
                ['bureauSettleToolApproval', 'bureauSettleDelegatingToolApproval'].includes(
                  event.activityTaskScheduledEventAttributes?.activityType?.name ?? '',
                ),
              );
              return scheduled === undefined
                ? -1
                : recorded.findIndex(
                    (event) =>
                      String(event.activityTaskCompletedEventAttributes?.scheduledEventId) ===
                      String(scheduled.eventId),
                  );
            };
            await waitUntil(async () => (await completedAt()) >= 0, {
              message: 'the settlement to complete',
            });
            const completed = await completedAt();
            const firedAt = async () => {
              const recorded = await events(run);
              return recorded.findIndex(
                (event, index) => index > completed && event.timerFiredEventAttributes != null,
              );
            };
            await waitUntil(async () => (await firedAt()) >= 0, {
              message: 'the other call’s lapse timer to fire',
            });
            const fired = await firedAt();
            const lapsed = second.reviewId;
            // A Query of the Run needs a Worker that runs it, so this one stays until it answers.
            await runWorkflows(async () => {
              await handle(run).result();
              const state = await stateOf(run);
              assert.deepEqual(
                state.expired?.map(({ wait }) => wait.reviewId),
                [lapsed],
              );
            });
            const history = await events(run);
            assert(
              !history
                .slice(completed, fired)
                .some((event) => event.workflowTaskStartedEventAttributes != null),
              'The settlement and the lapse reach the Run in one Workflow Task.',
            );
            assert.deepEqual(await denied, { status: 'admitted', decision: 'deny' });
            assert.equal(count('generate:tie:1'), 1);
            assert.equal(count('effect:transfer:tie:first'), 0);
            assert.equal(count('effect:transfer:tie:second'), 0);
          });
        } finally {
          release.resolve();
          await tie.dispose();
        }
      });
      await Promise.all(lapseCases);
    }),
  );

  // AC5, AC6: each Worker that runs a Run is killed while the Run holds a call. A replacement,
  // which first meets each Run through a Query that replays its history, lets one call lapse at
  // the same binding expiry, never before it, and settles the other, decided before its lapse,
  // once. Each wait reports no wake time, as Weft's does for an approval.
  const phaseTests = phase === 'lapse' ? [EXPIRES, ENDS] : [RESTARTS];
  if (phase === 'restart')
    await check(RESTARTS, 'a Worker killed while approvals are held', async () => {
      const workerFor = (taskQueue: string, lifetime: string) =>
        `${APPROVAL_WORKER_START}${JSON.stringify([
          environment.address,
          environment.namespace ?? 'default',
          taskQueue,
          journalPath,
          approvalPath,
          savedPath,
          'plain',
          workflowsPath,
          lifetime,
        ])}`;
      await askTest(workerFor('corvidae-expiry-crash', String(RESTART_TTL_MILLISECONDS)));
      const lapse = await start(crash, 'approval', 'restart-lapse');
      const before = await held(crash, lapse);
      assert.equal(before.wakeAt, null);
      await askTest(APPROVAL_WORKER_KILL);
      // The call decided after the restart lasts the default lifetime, so no wait for the
      // replacement races its lapse.
      await askTest(workerFor('corvidae-expiry-kept', ''));
      const kept = await start(keeping, 'approval', 'restart-kept');
      const keptBefore = await held(keeping, kept);
      assert.equal(keptBefore.wakeAt, null);
      await askTest(APPROVAL_WORKER_KILL);
      const [crashReplacement, keptReplacement] = await Promise.all([
        Worker.create({
          connection,
          taskQueue: 'corvidae-expiry-crash',
          workflowsPath,
          activities: approvalActivities({
            journalPath,
            approvals,
            savedResults,
            approvalBindingTtlMs: RESTART_TTL_MILLISECONDS,
          }),
        }),
        Worker.create({
          connection,
          taskQueue: 'corvidae-expiry-kept',
          workflowsPath,
          activities: approvalActivities({ journalPath, approvals, savedResults }),
        }),
      ]);
      await crashReplacement.runUntil(() =>
        keptReplacement.runUntil(async () => {
          // A Query reaches each Run first, so the replacement replays its history to answer it.
          const lapseAfter = await crash.execution.wait(lapse, principal);
          assert(
            lapseAfter.status === 'not-waiting' ||
              (lapseAfter.status === 'waiting' && lapseAfter.wakeAt === null),
            JSON.stringify(lapseAfter),
          );
          const keptAfter = await held(keeping, kept);
          assert.deepEqual(keptAfter.review, keptBefore.review);
          assert.equal(keptAfter.wakeAt, null);
          assert.deepEqual(
            await decide(
              keeping,
              kept,
              decision(keptAfter.review, 'restart-kept/approve', 'approve'),
            ),
            { status: 'admitted', decision: 'approve' },
          );
          await handle(kept).result();
          await handle(lapse).result();
          // The lapse is the binding's expiry the Run showed before the kill, never earlier.
          const expiresAt = before.review.expiresAt;
          assert(expiresAt !== undefined);
          assert.deepEqual(await committedExpiries(lapse), [expiresAt]);
          const lapseState = await stateOf(lapse);
          const [lapsed] = lapseState.expired ?? [];
          assert.equal(lapsed?.wait.reviewId, before.review.reviewId);
          assert.equal(lapsed?.wait.expiresAt, expiresAt);
          assert((lapsed?.at ?? 0) >= expiresAt, JSON.stringify(lapsed));
        }),
      );
      assert.equal(count('effect:transfer:restart-kept'), 1);
      assert.equal(count('effect:transfer:restart-lapse'), 0);
      assert.equal(count('generate:restart-lapse:1'), 0);
    });
  // AC9: every expiry Run's history, timers included, replays on the current Workflow code.
  await check(phaseTests, 'replays the histories of approvals that lapsed', async () => {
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
  for (const name of phaseTests) verified(name);
  await Promise.all([lapsing.dispose(), lasting.dispose(), crash.dispose(), keeping.dispose()]);
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal approval expiry verified.\n');
} finally {
  parentInput.close();
  process.stdin.destroy();
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}
