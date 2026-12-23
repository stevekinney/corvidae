import { textValueStore, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { createProcessLocalApprovalStateStore } from 'armorer';
import { expect, test } from 'bun:test';

import { createMediatedBudget, type MediatedBudgetOptions } from './mediated-budget';
import { createMediatedOperation, type MediatedAction } from './mediated-operation';
import { exampleMediatedAction, exampleMediatedApproval } from './mediated-operation-fixtures';

// Each test forces one interleaving with barriers and records it as a log of what every party saw:
// the allocated total, the receipt revision and how many times the provider was invoked.

const scope = {
  authority: 'provider-accounting',
  budgetScope: 'workspace',
  unit: { kind: 'tokens' },
  limit: '5',
} as const;
const balanceKey = 'operative:mediated-budget:v1:provider-accounting:workspace:balance';

function database() {
  const path = createTemporaryPath('mediated-races', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

async function allocated(storage: Storage): Promise<string> {
  const raw = await textValueStore(storage, { disposeUnderlyingStorage: false }).get(balanceKey);
  return raw === null ? '0' : (JSON.parse(raw) as { allocated: string }).allocated;
}

function budgetFor(storage: Storage, options?: Partial<MediatedBudgetOptions>) {
  return createMediatedBudget({ storage, scope, verifyReceipt: async () => true, ...options });
}

function hosts(storage: Storage, invoked: string[]) {
  const approvalState = createProcessLocalApprovalStateStore(() => 10);
  const issued = new Map<string, Promise<void>>();
  return () =>
    createMediatedOperation({
      budget: budgetFor(storage),
      now: () => 10,
      approvalState,
      resolveApproval: async (proposed) => {
        const approval = exampleMediatedApproval(proposed);
        let write = issued.get(proposed.approvalId);
        if (!write) {
          write = approvalState.issue(approval.binding);
          issued.set(proposed.approvalId, write);
        }
        await write;
        return approval;
      },
      dispatch: async (proposed) => invoked.push(proposed.operationId),
    });
}

const action = (id: string): MediatedAction => exampleMediatedAction(id, { routing: undefined });
const hold = (reservationId: string) => ({ reservationId, transitionId: 'reserve', amount: '5' });
const record = {
  ...hold('r'),
  mediatorRequestId: 'request',
  runRef: 'run',
  provider: 'provider',
  model: 'model',
  actionDigest: 'a'.repeat(64),
};
const identity = { reservationId: 'r', mediatorRequestId: 'request', expectedRevision: 1 };

test('two reservations that both read an empty budget admit one and invoke the provider once', async () => {
  const bothWriting = Promise.withResolvers<void>();
  const log: string[] = [];
  let writers = 0;
  class Barrier extends BunSQLiteStorage {
    override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
      const writer = ++writers;
      if (writer === 2) bothWriting.resolve();
      if (writer <= 2) await bothWriting.promise;
      const committed = await super.conditionalBatch(...args);
      log.push(`write ${writer} committed=${committed} allocated=${await allocated(this)}`);
      return committed;
    }
  }
  using file = database();
  using storage = new Barrier(file.path);
  const invoked: string[] = [];
  const host = hosts(storage, invoked);
  expect(await allocated(storage)).toBe('0');
  const outcomes = await Promise.all([
    host()(action('left'), hold('l')),
    host()(action('right'), hold('r')),
  ]);
  // The loser reads again, finds the capacity gone and never writes a second time.
  expect(log).toEqual([
    'write 1 committed=true allocated=5',
    'write 2 committed=false allocated=5',
    'write 3 committed=true allocated=5',
  ]);
  expect(outcomes.map((outcome) => outcome.outcome)).toEqual(['dispatched', 'refused']);
  expect(outcomes[1]).toEqual({ outcome: 'refused', reason: 'capacity' });
  expect(invoked).toEqual(['left']);
});

test.each([
  { first: 'settle', second: 'release', state: 'settled', after: '1' },
  { first: 'release', second: 'settle', state: 'released', after: '0' },
] as const)(
  '$first committing before $second leaves one terminal receipt',
  async ({ first, second, state, after }) => {
    using file = database();
    using storage = new BunSQLiteStorage(file.path);
    await budgetFor(storage).reserve(record);
    const bothRead = Promise.withResolvers<void>();
    const firstCommitted = Promise.withResolvers<void>();
    const log: string[] = [];
    let verifications = 0;
    const budget = budgetFor(storage, {
      verifyReceipt: async (command) => {
        log.push(`verify ${command.action} allocated=${await allocated(storage)}`);
        if (++verifications === 2) bothRead.resolve();
        await bothRead.promise;
        if (command.action === second) await firstCommitted.promise;
        return true;
      },
    });
    const commands = {
      settle: {
        ...identity,
        action: 'settle',
        transitionId: 'settle',
        debit: '1',
        authorityReceiptRef: 'receipt',
      },
      release: {
        ...identity,
        action: 'release',
        transitionId: 'release',
        noChargeReceiptRef: 'receipt',
      },
    } as const;
    const winner = budget.reconcile(commands[first]).then((receipt) => {
      log.push(`${first} committed state=${receipt.state} revision=${receipt.revision}`);
      firstCommitted.resolve();
      return receipt;
    });
    const loser = budget.reconcile(commands[second]).then(
      () => 'committed',
      (error: Error) => error.message,
    );
    expect(await winner).toMatchObject({ state, revision: 2 });
    expect(await loser).toContain('current reservation revision or state');
    log.push(`after allocated=${await allocated(storage)}`);
    // The loser's write is refused, so it reads again and is not sent back to the host.
    expect(log.toSorted()).toEqual(
      [
        'verify settle allocated=5',
        'verify release allocated=5',
        `${first} committed state=${state} revision=2`,
        `after allocated=${after}`,
      ].toSorted(),
    );
    expect(verifications).toBe(2);
  },
);

test('a replay after the store reopens returns the first receipt and invokes nothing', async () => {
  using file = database();
  const invoked: string[] = [];
  let receipt: unknown;
  {
    using storage = new BunSQLiteStorage(file.path);
    const first = await hosts(storage, invoked)()(action('payment'), hold('p'));
    expect(first).toMatchObject({ outcome: 'dispatched', receipt: { revision: 1 } });
    if (first.outcome === 'dispatched') receipt = first.receipt;
    expect(await allocated(storage)).toBe('5');
  }
  using reopened = new BunSQLiteStorage(file.path);
  expect(await hosts(reopened, invoked)()(action('payment'), hold('p'))).toEqual({
    outcome: 'replayed',
    receipt,
  } as never);
  expect(await allocated(reopened)).toBe('5');
  expect(invoked).toEqual(['payment']);
});

test('an abort after the dispatch claim commits keeps the hold and invokes nothing', async () => {
  const claimed = Promise.withResolvers<void>();
  const acknowledge = Promise.withResolvers<void>();
  class GatedClaim extends BunSQLiteStorage {
    #writes = 0;

    override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
      const committed = await super.conditionalBatch(...args);
      if (++this.#writes === 2) {
        claimed.resolve();
        await acknowledge.promise;
      }
      return committed;
    }
  }
  using file = database();
  using storage = new GatedClaim(file.path);
  const invoked: string[] = [];
  const operate = hosts(storage, invoked)();
  const abort = new AbortController();
  const pending = operate(action('payment'), hold('p'), abort.signal);
  await claimed.promise;
  expect(await allocated(storage)).toBe('5');
  abort.abort();
  acknowledge.resolve();
  const held = await pending;
  expect(held).toMatchObject({ outcome: 'held', reason: 'canceled', receipt: { revision: 1 } });
  if (held.outcome !== 'held') throw new Error('Expected a held reservation.');
  expect(await allocated(storage)).toBe('5');
  expect(await budgetFor(storage).claimDispatch(held.receipt)).toBe(false);
  expect(await operate(action('payment'), hold('p'))).toMatchObject({ outcome: 'replayed' });
  expect(invoked).toEqual([]);
});
