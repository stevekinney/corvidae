import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { ApplicationFailure, WorkflowFailedError } from '@temporalio/client';

import {
  verifyApproval,
  type Envelope,
  type OpenApproval,
  type Run,
} from './approval-verification';

const completedText = (value: string) => `Resumed with stored:${value}`;

function decision(
  { approvalId, revision, actionDigest }: OpenApproval,
  commandId: string,
  overrides: Record<string, unknown> = {},
) {
  return { approvalId, revision, actionDigest, outcome: 'approved', commandId, ...overrides };
}

function assertRefused(envelope: Envelope, failureType: string) {
  assert.equal(envelope.ok, false, JSON.stringify(envelope));
  assert.equal(envelope.error?.code, 'CONFLICT');
  assert.equal(envelope.error?.details?.failureType, failureType);
}

async function status(handle: { describe(): Promise<{ status: { name: string } }> }) {
  const description = await handle.describe();
  return description.status.name;
}

function assertAccepted(envelope: Envelope) {
  assert.equal(envelope.ok, true, JSON.stringify(envelope));
  assert(envelope.data);
  return envelope.data;
}

/**
 * Run cases that do not depend on each other at the same time. Every one settles before this does,
 * so none is left running under the next step, and a failure names each case that failed.
 */
async function together(cases: Record<string, () => Promise<void>>) {
  const names = Object.keys(cases);
  const settled = await Promise.allSettled(Object.values(cases).map((run) => run()));
  const failures = settled.flatMap((result, index) =>
    result.status === 'rejected' ? [`${names[index]}: ${inspect(result.reason)}`] : [],
  );
  assert(failures.length === 0, failures.join('\n\n'));
}

await verifyApproval('decisions', async (harness) => {
  const { provider } = harness;
  const worker = harness.startWorker();

  // These Runs share the live Worker and nothing else: each has its own Workflow, operation and
  // reservation. `lapsed` kills that Worker, so it follows them.
  const neverSent: Run[] = [];
  await together({
    // One approval, exact retries, changed content and a second reviewer, before and after close.
    async approved() {
      const approved = await harness.start('approved');
      const response = provider.hold('POST', approved.operationId);
      const open = await harness.openApproval(approved);
      assert.equal(provider.dispatchCount(approved.operationId), 0);
      assert.equal(await harness.reservation(approved), undefined);
      const command = decision(open, 'approve-once');
      const receipt = assertAccepted(await harness.decide(approved, command));
      assert.equal(receipt.receipt['reviewer'], 'alice');
      const verifyDuplicates = () =>
        together({
          'exact retry': async () => {
            assert.deepEqual(assertAccepted(await harness.decide(approved, command)), receipt);
          },
          'changed content': async () => {
            assertRefused(
              await harness.decide(approved, { ...command, outcome: 'rejected' }),
              'CommandConflict',
            );
          },
          'second decision': async () => {
            assertRefused(
              await harness.decide(
                approved,
                decision(open, 'second', { outcome: 'rejected' }),
                'bob',
              ),
              'DecisionConflict',
            );
          },
        });
      // Released however this ends: a Worker still holding the call would not stop.
      try {
        await response.arrived;
        const running = await harness.pendingActivity(approved, 'performApprovedCall');
        assert(running?.lastStartedTime, 'the held call is running');
        await verifyDuplicates();
        assert.equal(await status(harness.handle(approved)), 'RUNNING');
      } finally {
        response.release();
      }
      const result = await harness.handle(approved).result();
      assert.equal(result.status, 'completed');
      assert.equal('text' in result && result.text, completedText('example'));
      await verifyDuplicates();
      assert.equal(provider.dispatchCount(approved.operationId), 1);
      assert.deepEqual(await harness.reservation(approved), ['reserved', 'settled']);
    },
    // A rejection never runs the tool.
    async rejected() {
      const rejected = await harness.start('rejected');
      neverSent.push(rejected);
      const rejection = decision(await harness.openApproval(rejected), 'reject', {
        outcome: 'rejected',
      });
      const refusalReceipt = assertAccepted(await harness.decide(rejected, rejection));
      const rejectedResult = await harness.handle(rejected).result();
      assert.equal(rejectedResult.status, 'rejected');
      assert.deepEqual(assertAccepted(await harness.decide(rejected, rejection)), refusalReceipt);
    },
    // Another approval, another action digest and a stale revision are refused; the revised call is
    // the one that runs.
    async revised() {
      const revised = await harness.start('revised');
      const original = await harness.openApproval(revised);
      await together({
        'another action digest': async () => {
          assertRefused(
            await harness.decide(
              revised,
              decision(original, 'wrong-digest', { actionDigest: '0'.repeat(64) }),
            ),
            'ActionMismatch',
          );
        },
        'another approval': async () => {
          assertRefused(
            await harness.decide(
              revised,
              decision(original, 'wrong-approval', { approvalId: 'another-approval' }),
            ),
            'ActionMismatch',
          );
        },
      });
      // A Signal is unchecked input. Arguments the tool would refuse never become a revision.
      for (const invalid of [
        null,
        { value: 42 },
        { value: 'revised', other: 'unreviewed' },
        { value: 'x'.repeat(2_000) },
      ]) {
        await harness.handle(revised).signal('reviseApproval', invalid);
      }
      await harness.handle(revised).signal('reviseApproval', { value: 'revised' });
      const next = await harness.openApproval(revised, 2);
      assert.equal(next.action.summary, 'Store the synthetic value "revised".');
      assert.notEqual(next.actionDigest, original.actionDigest);
      assertRefused(
        await harness.decide(revised, decision(original, 'stale-revision')),
        'StaleRevision',
      );
      assert.equal(provider.dispatchCount(revised.operationId), 0);
      assert.equal(await harness.reservation(revised), undefined);
      assertAccepted(await harness.decide(revised, decision(next, 'approve-revision')));
      const revisedResult = await harness.handle(revised).result();
      assert.equal('text' in revisedResult && revisedResult.text, completedText('revised'));
    },
    // Expiry, withdrawal and cancellation close the request before any decision.
    async expired() {
      const expired = await harness.start('expired', 1_500);
      neverSent.push(expired);
      const expiring = await harness.openApproval(expired);
      const expiredResult = await harness.handle(expired).result();
      assert.equal(expiredResult.status, 'expired');
      assertRefused(await harness.decide(expired, decision(expiring, 'late')), 'ApprovalClosed');
    },
    async withdrawn() {
      const withdrawn = await harness.start('withdrawn');
      neverSent.push(withdrawn);
      const withdrawing = await harness.openApproval(withdrawn);
      await harness.handle(withdrawn).signal('withdrawApproval', 'Superseded');
      const withdrawnResult = await harness.handle(withdrawn).result();
      assert.equal(withdrawnResult.status, 'withdrawn');
      assertRefused(
        await harness.decide(withdrawn, decision(withdrawing, 'after-withdrawal')),
        'ApprovalClosed',
      );
    },
    // A withdrawal still closes the request when its reason is one the protocol could not report.
    async unexplained() {
      const unexplained = await harness.start('unexplained');
      neverSent.push(unexplained);
      await harness.openApproval(unexplained);
      await harness.handle(unexplained).signal('withdrawApproval', 'x'.repeat(3_000));
      await harness.closed(unexplained);
      const unexplainedResult = await harness.handle(unexplained).result();
      assert.equal(unexplainedResult.status, 'withdrawn');
      const inspection = assertAccepted(await harness.decide(unexplained)) as unknown as {
        state: { state: string; value?: { status: string } };
      };
      assert.equal(inspection.state.state, 'available', JSON.stringify(inspection.state));
      assert.equal(inspection.state.value?.status, 'canceled');
    },
    // A request the protocol cannot open fails the Run instead of retrying its Workflow Task.
    async unopenable() {
      const unopenable = await harness.start('unopenable', 1.5);
      neverSent.push(unopenable);
      await harness.closed(unopenable);
      await assert.rejects(harness.handle(unopenable).result(), (error: unknown) => {
        assert(error instanceof WorkflowFailedError);
        assert(error.cause instanceof ApplicationFailure);
        assert.equal(error.cause.type, 'InvalidApprovalRequest');
        return true;
      });
    },
    async canceled() {
      const canceled = await harness.start('canceled');
      neverSent.push(canceled);
      const canceling = await harness.openApproval(canceled);
      await harness.handle(canceled).cancel();
      await assert.rejects(harness.handle(canceled).result(), WorkflowFailedError);
      assert.equal(await status(harness.handle(canceled)), 'CANCELLED');
      assertRefused(
        await harness.decide(canceled, decision(canceling, 'after-cancel')),
        'ApprovalClosed',
      );
    },
  });

  // Approved, but the binding expires before the approved call's Activity starts. Nothing polls for
  // Activities between the decision and the expiry.
  const workflowOnly = await harness.workflowOnlyWorker();
  const lapsed = await harness.start('lapsed', 20_000);
  const lapsedApproval = await harness.openApproval(lapsed);
  worker.child.kill('SIGKILL');
  await worker.child.exited;
  await harness.resetStickyQueue(lapsed);
  await workflowOnly.runUntil(async () => {
    assertAccepted(await harness.decide(lapsed, decision(lapsedApproval, 'lapsed-approve')));
    await waitUntil(
      async () => {
        const events = await harness.activityEvents(lapsed, 'performApprovedCall');
        return events.scheduled !== undefined;
      },
      { message: 'the approved call to be scheduled' },
    );
    await waitUntil(() => Date.now() >= lapsedApproval.expiresAt, { message: 'approval expiry' });
  });
  const waiting = await harness.pendingActivity(lapsed, 'performApprovedCall');
  assert(waiting, 'the approved call is still open');
  assert(!waiting.lastStartedTime, 'no attempt started before the approval expired');
  await harness.resetStickyQueue(lapsed);
  harness.startWorker();
  const lapsedResult = await harness.handle(lapsed).result();
  assert.equal(lapsedResult.status, 'refused');
  assert.equal('reason' in lapsedResult && lapsedResult.reason, 'approval');
  const lapsedCall = await harness.activityEvents(lapsed, 'performApprovedCall');
  assert(Number(lapsedCall.started?.eventTime?.seconds) * 1_000 + 999 >= lapsedApproval.expiresAt);

  for (const run of [...neverSent, lapsed]) {
    assert.equal(provider.dispatchCount(run.operationId), 0, run.workflowId);
    assert.equal(await harness.reservation(run), undefined, run.workflowId);
  }
  // Only the two settled calls are charged.
  assert.equal(await harness.allocated(), '20');
});
