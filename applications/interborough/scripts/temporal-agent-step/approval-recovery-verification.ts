import assert from 'node:assert/strict';

import { WorkflowFailedError } from '@temporalio/client';

import { verifyApproval, type Run } from './approval-verification';

/** The case under way. The cases run one after another, so a failure belongs to it. */
let current = 'startup';

await verifyApproval('recovery', async (harness) => {
  const { provider } = harness;
  let worker = harness.startWorker();

  async function approve(label: string, arrange: (run: Run) => void = () => {}) {
    current = label;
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
    await killWorker(run);
    worker = harness.startWorker();
    return run;
  }

  async function approvedCallAttempt(run: Run) {
    const { started } = await harness.activityEvents(run, 'performApprovedCall');
    return started?.activityTaskStartedEventAttributes?.attempt;
  }

  async function killWorker(run: Run) {
    worker.child.kill('SIGKILL');
    await worker.child.exited;
    await harness.resetStickyQueue(run);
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

  // The provider goes down with the call in flight, so it cannot be asked for a receipt either.
  const unreachable = await approve('outage', (run) => provider.outages.add(run.operationId));
  const unreachableResult = await harness.handle(unreachable).result();
  assert.equal(unreachableResult.status, 'needs-reconciliation');
  assert.equal(await approvedCallAttempt(unreachable), 1);
  assert.equal(provider.dispatchCount(unreachable.operationId), 1);
  assert.deepEqual(await harness.reservation(unreachable), ['reserved', 'uncertain']);
  assert.equal(await harness.allocated(), '40');

  // The replacement dies too, before it can say anything about the call.
  let dispatchHeld: ReturnType<typeof provider.hold> | undefined;
  const abandoned = await approve('abandoned', (run) => {
    provider.unrecorded.add(run.operationId);
    dispatchHeld = provider.hold('POST', run.operationId);
  });
  await dispatchHeld!.arrived;
  await killWorker(abandoned);
  const lookupHeld = provider.hold('GET', abandoned.operationId);
  worker = harness.startWorker();
  await lookupHeld.arrived;
  await killWorker(abandoned);
  worker = harness.startWorker();
  const abandonedResult = await harness.handle(abandoned).result();
  assert.equal(abandonedResult.status, 'needs-reconciliation');
  assert.equal(await approvedCallAttempt(abandoned), 2);
  assert.equal(provider.dispatchCount(abandoned.operationId), 1);
  assert.deepEqual(await harness.reservation(abandoned), ['reserved', 'uncertain']);
  assert.equal(await harness.allocated(), '50');

  // Canceled while the call is in flight and no Worker is left to report it.
  let inFlight: ReturnType<typeof provider.hold> | undefined;
  const canceled = await approve('canceled', (run) => {
    provider.unrecorded.add(run.operationId);
    inFlight = provider.hold('POST', run.operationId);
  });
  await inFlight!.arrived;
  await killWorker(canceled);
  await harness.handle(canceled).cancel();
  worker = harness.startWorker();
  await assert.rejects(harness.handle(canceled).result(), WorkflowFailedError);
  const canceledDescription = await harness.handle(canceled).describe();
  assert.equal(canceledDescription.status.name, 'CANCELLED');
  assert.equal(provider.dispatchCount(canceled.operationId), 1);
  assert.deepEqual(await harness.reservation(canceled), ['reserved', 'uncertain']);
  assert.equal(await harness.allocated(), '60');
  assert.equal(provider.effects.size, 1);
  current = 'replay';
}).catch((error: unknown) => {
  throw new Error(`The "${current}" case of the recovery scenario failed.`, { cause: error });
});
