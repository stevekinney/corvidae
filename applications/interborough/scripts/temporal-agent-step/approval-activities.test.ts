import { encodeStorageKeyComponent, MemoryStorage, textValueStore } from '@lostgradient/storage';
import type { PostgresStorage } from '@lostgradient/storage-postgres';
import { rejectionOf } from '@lostgradient/testing';
import { MockActivityEnvironment } from '@temporalio/testing';
import { DefaultLogger } from '@temporalio/worker';
import { describe, expect, test } from 'bun:test';
import { approvalProtocolVersion } from 'sempiternal-web';

import { actionDigest } from './example/action';
import { createApprovalActivities } from './example/approval-activities';
import type { ApprovalSubject, ProviderReceipt } from './example/approval-contract';
import type { Provider } from './example/provider';
import { sampleDefinition } from './example/sample-definition';
import { runOperativeStep } from './example/whole-step';

const subject: ApprovalSubject = {
  approvalId: 'approval/run',
  operationId: 'operation/run',
  runId: 'run',
  revision: 1,
  toolName: 'store_fixture',
  arguments: { value: 'example' },
};
const receipt: ProviderReceipt = {
  operationId: subject.operationId,
  receiptId: 'receipt/run',
  result: 'stored:example',
};

/** The approved-call Activities over in-memory storage and a provider the test scripts. */
function harness(provider: Provider, decidedAt = Date.now()) {
  const storage = new MemoryStorage();
  const capabilities = storage.capabilities();
  storage.capabilities = () => ({
    ...capabilities,
    persistence: 'local',
    atomicBatch: true,
    conditionalBatch: true,
    readAfterWrite: 'linearizable',
  });
  const digest = actionDigest(subject);
  const state = {
    protocolVersion: approvalProtocolVersion,
    status: 'decided',
    approvalId: subject.approvalId,
    revision: subject.revision,
    actionDigest: digest,
    action: { operation: subject.toolName, target: 'example/fixture-store', version: '1' },
    expiresAt: decidedAt + 600_000,
    decision: {
      approvalId: subject.approvalId,
      revision: subject.revision,
      actionDigest: digest,
      outcome: 'approved',
      commandId: 'approve',
      commandDigest: 'a'.repeat(64),
      reviewer: 'alice',
      decidedAt,
    },
  };
  const client = { workflow: { getHandle: () => ({ query: async () => state }) } };
  const activities = createApprovalActivities({
    client: client as unknown as Parameters<typeof createApprovalActivities>[0]['client'],
    storage: storage as unknown as PostgresStorage,
    provider,
    budgetScope: {
      authority: 'authority',
      budgetScope: 'scope',
      unit: { kind: 'tokens' },
      limit: '100',
    },
  });
  const environment = new MockActivityEnvironment(
    { workflowExecution: { workflowId: 'workflow', runId: subject.runId } },
    { logger: new DefaultLogger('ERROR') },
  );
  return {
    activities,
    perform: () => environment.run(activities.performApprovedCall, subject),
    async states(): Promise<string[] | undefined> {
      const store = textValueStore(storage, { disposeUnderlyingStorage: false });
      const row = await store.get(
        `operative:mediated-budget:v1:authority:scope:request:${encodeStorageKeyComponent(subject.operationId)}`,
      );
      if (row === null) return undefined;
      const { receipts } = JSON.parse(row) as { receipts: { receipt: { state: string } }[] };
      return receipts.map((entry) => entry.receipt.state);
    },
  };
}

/** A provider that loses the connection on dispatch and cannot be asked afterward. */
function outage(): Provider {
  let down = false;
  return {
    async lookup() {
      if (down) throw new Error('The provider answered 503.');
      return undefined;
    },
    async perform() {
      down = true;
      throw new Error('The connection dropped.');
    },
  };
}

const answering: Provider = {
  lookup: async () => undefined,
  perform: async () => receipt,
};

describe('the approved call', () => {
  test('is held as uncertain when the provider cannot be asked after dispatch', async () => {
    const { perform, states } = harness(outage());
    expect(await rejectionOf(perform())).toMatchObject({ type: 'UnknownProviderOutcome' });
    expect(await states()).toEqual(['reserved', 'uncertain']);
  });

  test('admits a decision stamped ahead of this Worker clock', async () => {
    let settled: ProviderReceipt | undefined;
    const { perform } = harness(
      {
        lookup: async () => settled,
        perform: async () => (settled = receipt),
      },
      Date.now() + 5_000,
    );
    expect(await perform()).toEqual({ status: 'recorded', receipt });
  });
});

describe('holding an unreported call', () => {
  test('finds nothing to hold before a reservation exists', async () => {
    const { activities, states } = harness(answering);
    expect(await activities.holdUnreportedCall(subject.operationId)).toBe(false);
    expect(await states()).toBeUndefined();
  });

  test('holds an outstanding reservation once, however often it is asked', async () => {
    const sent = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<ProviderReceipt>();
    let settled: ProviderReceipt | undefined;
    const { activities, perform, states } = harness({
      lookup: async () => settled,
      perform: async () => {
        sent.resolve();
        return (settled = await answer.promise);
      },
    });
    // The call is in flight, so nothing but the hold can move the reservation.
    const performing = perform();
    await sent.promise;
    expect(await states()).toEqual(['reserved']);
    expect(await activities.holdUnreportedCall(subject.operationId)).toBe(true);
    expect(await states()).toEqual(['reserved', 'uncertain']);
    expect(await activities.holdUnreportedCall(subject.operationId)).toBe(true);
    expect(await states()).toEqual(['reserved', 'uncertain']);
    answer.resolve(receipt);
    expect(await performing).toEqual({ status: 'recorded', receipt });
    expect(await states()).toEqual(['reserved', 'uncertain', 'settled']);
  });

  test('leaves a settled reservation as it is and still reports it', async () => {
    let settled: ProviderReceipt | undefined;
    const { activities, perform, states } = harness({
      lookup: async () => settled,
      perform: async () => (settled = receipt),
    });
    await perform();
    expect(await activities.holdUnreportedCall(subject.operationId)).toBe(true);
    expect(await states()).toEqual(['reserved', 'settled']);
  });
});

describe('the proposed call', () => {
  test('never parks for approval with a value too long to summarize', async () => {
    const propose = (value: string) => {
      const definition = sampleDefinition(value, undefined, { mode: 'on-mutation' });
      return runOperativeStep(definition, 'Remember the value.');
    };
    const short = await propose('x');
    expect(short.pending).toMatchObject({ toolName: 'store_fixture' });
    const long = await propose('x'.repeat(3_000));
    expect(long.pending).toBeUndefined();
  });
});
