import assert from 'node:assert/strict';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { WorkflowFailedError } from '@temporalio/client';

import { verifyApproval, type Envelope, type OpenApproval } from './approval-verification';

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

await verifyApproval('decisions', async (harness) => {
  const { provider } = harness;
  harness.startWorker();

  // Approved, but the binding expires before the call is admitted. Its wait runs beside the rest.
  const lapsed = await harness.start('lapsed', 15_000);
  const lapsedLookup = provider.hold('GET', lapsed.operationId);
  const lapsedApproval = await harness.openApproval(lapsed);
  assertAccepted(await harness.decide(lapsed, decision(lapsedApproval, 'lapsed-approve')));
  await lapsedLookup.arrived;

  // One approval, exact retries, changed content and a second reviewer, before and after close.
  const approved = await harness.start('approved');
  const response = provider.hold('POST', approved.operationId);
  const open = await harness.openApproval(approved);
  assert.equal(provider.dispatchCount(approved.operationId), 0);
  assert.equal(await harness.reservation(approved), undefined);
  const command = decision(open, 'approve-once');
  const receipt = assertAccepted(await harness.decide(approved, command));
  assert.equal(receipt.receipt['reviewer'], 'alice');
  const verifyDuplicates = async () => {
    assert.deepEqual(assertAccepted(await harness.decide(approved, command)), receipt);
    assertRefused(
      await harness.decide(approved, { ...command, outcome: 'rejected' }),
      'CommandConflict',
    );
    assertRefused(
      await harness.decide(approved, decision(open, 'second', { outcome: 'rejected' }), 'bob'),
      'DecisionConflict',
    );
  };
  await response.arrived;
  await verifyDuplicates();
  assert.equal(await status(harness.handle(approved)), 'RUNNING');
  response.release();
  const result = await harness.handle(approved).result();
  assert.equal(result.status, 'completed');
  assert.equal('text' in result && result.text, completedText('example'));
  await verifyDuplicates();
  assert.equal(provider.dispatchCount(approved.operationId), 1);
  assert.deepEqual(await harness.reservation(approved), ['reserved', 'settled']);

  // A rejection never runs the tool.
  const rejected = await harness.start('rejected');
  const rejection = decision(await harness.openApproval(rejected), 'reject', {
    outcome: 'rejected',
  });
  const refusalReceipt = assertAccepted(await harness.decide(rejected, rejection));
  const rejectedResult = await harness.handle(rejected).result();
  assert.equal(rejectedResult.status, 'rejected');
  assert.deepEqual(assertAccepted(await harness.decide(rejected, rejection)), refusalReceipt);

  // Another action digest and a stale revision are refused; the revised call is the one that runs.
  const revised = await harness.start('revised');
  const original = await harness.openApproval(revised);
  assertRefused(
    await harness.decide(
      revised,
      decision(original, 'wrong-digest', { actionDigest: '0'.repeat(64) }),
    ),
    'ActionMismatch',
  );
  await harness.handle(revised).signal('reviseApproval', { value: 'revised' });
  const next = await harness.openApproval(revised, 2);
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

  // Expiry, withdrawal and cancellation close the request before any decision.
  const expired = await harness.start('expired', 1_500);
  const expiring = await harness.openApproval(expired);
  const expiredResult = await harness.handle(expired).result();
  assert.equal(expiredResult.status, 'expired');
  assertRefused(await harness.decide(expired, decision(expiring, 'late')), 'ApprovalClosed');

  const withdrawn = await harness.start('withdrawn');
  const withdrawing = await harness.openApproval(withdrawn);
  await harness.handle(withdrawn).signal('withdrawApproval', 'Superseded');
  const withdrawnResult = await harness.handle(withdrawn).result();
  assert.equal(withdrawnResult.status, 'withdrawn');
  assertRefused(
    await harness.decide(withdrawn, decision(withdrawing, 'after-withdrawal')),
    'ApprovalClosed',
  );

  const canceled = await harness.start('canceled');
  const canceling = await harness.openApproval(canceled);
  await harness.handle(canceled).cancel();
  await assert.rejects(harness.handle(canceled).result(), WorkflowFailedError);
  assert.equal(await status(harness.handle(canceled)), 'CANCELLED');
  assertRefused(
    await harness.decide(canceled, decision(canceling, 'after-cancel')),
    'ApprovalClosed',
  );

  await waitUntil(() => Date.now() >= lapsedApproval.expiresAt, { message: 'approval expiry' });
  lapsedLookup.release();
  const lapsedResult = await harness.handle(lapsed).result();
  assert.equal(lapsedResult.status, 'refused');
  assert.equal('reason' in lapsedResult && lapsedResult.reason, 'approval');

  for (const run of [rejected, expired, withdrawn, canceled, lapsed]) {
    assert.equal(provider.dispatchCount(run.operationId), 0, run.workflowId);
    assert.equal(await harness.reservation(run), undefined, run.workflowId);
  }
  // Only the two settled calls are charged.
  assert.equal(await harness.allocated(), '20');
});
