import assert from 'node:assert/strict';

import { verifyApproval, type Run } from './approval-verification';

await verifyApproval('recovery', async (harness) => {
  const { provider } = harness;
  let worker = harness.startWorker();

  async function approve(label: string, arrange: (run: Run) => void = () => {}) {
    const run = await harness.start(label);
    arrange(run);
    const { approvalId, revision, actionDigest } = await harness.openApproval(run);
    const decided = await harness.decide(run, {
      approvalId,
      revision,
      actionDigest,
      outcome: 'approved',
      commandId: label,
    });
    assert.equal(decided.ok, true, JSON.stringify(decided));
    return run;
  }

  /** Kill the Worker while the provider holds its answer, then start a replacement. */
  async function replaceWorkerDuringDispatch(label: string, arrange: (run: Run) => void) {
    let response: ReturnType<typeof provider.hold> | undefined;
    const run = await approve(label, (started) => {
      arrange(started);
      response = provider.hold('POST', started.operationId);
    });
    await response!.arrived;
    worker.child.kill('SIGKILL');
    await worker.child.exited;
    await harness.resetStickyQueue(run);
    worker = harness.startWorker();
    return run;
  }

  async function approvedCallAttempt(run: Run) {
    const history = await harness.handle(run).fetchHistory();
    const scheduled = history.events?.find(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name === 'performApprovedCall',
    );
    assert(scheduled);
    return history.events?.find(
      (event) =>
        String(event.activityTaskStartedEventAttributes?.scheduledEventId) ===
        String(scheduled.eventId),
    )?.activityTaskStartedEventAttributes?.attempt;
  }

  // The provider recorded the effect. The replacement finds its receipt and settles.
  const recovered = await replaceWorkerDuringDispatch('recorded', () => {});
  const result = await harness.handle(recovered).result();
  assert.equal(result.status, 'completed');
  assert.equal('text' in result && result.text, 'Resumed with stored:example');
  assert.equal(await approvedCallAttempt(recovered), 2);
  assert.equal(provider.dispatchCount(recovered.operationId), 1);
  assert(provider.effects.has(recovered.operationId));
  assert.deepEqual(await harness.reservation(recovered), ['reserved', 'settled']);
  assert.equal(await harness.allocated(), '10');

  // The provider holds no receipt. The replacement must not send the call again.
  const lost = await replaceWorkerDuringDispatch('unrecorded', (run) =>
    provider.unrecorded.add(run.operationId),
  );
  const lostResult = await harness.handle(lost).result();
  assert.equal(lostResult.status, 'needs-reconciliation');
  assert.equal(await approvedCallAttempt(lost), 2);
  assert.equal(provider.dispatchCount(lost.operationId), 1);
  assert(!provider.effects.has(lost.operationId));
  assert.deepEqual(await harness.reservation(lost), ['reserved', 'uncertain']);
  assert.equal(await harness.allocated(), '20');

  // The provider answers with a failure and no receipt, to a Worker that stays up.
  const failed = await approve('failed', (run) => provider.failing.add(run.operationId));
  const failedResult = await harness.handle(failed).result();
  assert.equal(failedResult.status, 'needs-reconciliation');
  assert.equal(await approvedCallAttempt(failed), 1);
  assert.equal(provider.dispatchCount(failed.operationId), 1);
  assert.deepEqual(await harness.reservation(failed), ['reserved', 'uncertain']);
  assert.equal(await harness.allocated(), '30');
  assert.equal(provider.effects.size, 1);
});
