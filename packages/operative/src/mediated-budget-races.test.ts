import { textValueStore, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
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

test('a release racing a settlement equal to the hold keeps the charge', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  await budgetFor(storage).reserve(record);
  // The settlement leaves the total as it was, so only the row tells the release it lost.
  const budget = budgetFor(storage, {
    verifyReceipt: async (command) => {
      if (command.action === 'release') {
        await budget.reconcile({
          ...identity,
          action: 'settle',
          transitionId: 'settle',
          debit: '5',
          authorityReceiptRef: 'receipt',
        });
      }
      return true;
    },
  });
  const release = budget.reconcile({
    ...identity,
    action: 'release',
    transitionId: 'release',
    noChargeReceiptRef: 'receipt',
  });
  expect(await throwingRejectionOf(release)).toThrow('current reservation revision or state');
  expect(await allocated(storage)).toBe('5');
});

/** Lets another host commit between one call's read of the row and its read of the total. */
class Between extends BunSQLiteStorage {
  pause: { suffix: string; commit: () => Promise<unknown> } | undefined;

  override async get(key: string) {
    const { pause } = this;
    if (pause && key.includes(pause.suffix)) {
      this.pause = undefined;
      await pause.commit();
    }
    return super.get(key);
  }
}

const settlement = {
  ...identity,
  action: 'settle',
  transitionId: 'settle',
  debit: '2',
  authorityReceiptRef: 'receipt',
} as const;
const release = {
  ...identity,
  action: 'release',
  transitionId: 'release',
  noChargeReceiptRef: 'receipt',
} as const;
const mark = {
  ...identity,
  action: 'mark-uncertain',
  transitionId: 'mark',
  reconciliationRef: 'pending',
} as const;

test('the same settlement delivered twice gives both callers the receipt', async () => {
  using file = database();
  using storage = new Between(file.path);
  const budget = budgetFor(storage);
  await budget.reserve(record);
  let other: unknown;
  // The row is read before the other delivery commits and the total after it.
  storage.pause = {
    suffix: ':balance',
    commit: async () => (other = await budget.reconcile(settlement)),
  };
  const receipt = await budget.reconcile(settlement);
  expect(receipt).toMatchObject({ state: 'settled', revision: 2 });
  expect(receipt).toEqual(other as never);
  expect(await allocated(storage)).toBe('2');
});

test('a release racing a settlement across its two reads gets the revision error', async () => {
  using file = database();
  using storage = new Between(file.path);
  const budget = budgetFor(storage);
  await budget.reserve(record);
  storage.pause = { suffix: ':balance', commit: () => budget.reconcile(settlement) };
  expect(await throwingRejectionOf(budget.reconcile(release))).toThrow(
    'current reservation revision or state',
  );
  expect(await allocated(storage)).toBe('2');
});

test.each([
  { command: release, after: '1' },
  { command: mark, after: '6' },
])(
  'a $command.action read while its reservation commits still commits',
  async ({ command, after }) => {
    using file = database();
    using storage = new Between(file.path);
    const budget = budgetFor(storage, { scope: { ...scope, limit: '10' } });
    await budget.reserve({ ...record, reservationId: 'z', mediatorRequestId: 'z', amount: '1' });
    // The total is read before the reservation commits and its row after it.
    storage.pause = { suffix: ':request:', commit: () => budget.reserve(record) };
    expect(await budget.reconcile(command)).toMatchObject({ revision: 2 });
    expect(await allocated(storage)).toBe(after);
  },
);

test('a torn pair near the 38 digit bound replays instead of reporting the bound', async () => {
  using file = database();
  using storage = new Between(file.path);
  const budget = budgetFor(storage, { scope: { ...scope, limit: '9'.repeat(38) } });
  await budget.reserve({ ...record, amount: '1' });
  const rest = '9'.repeat(37) + '6';
  await budget.reserve({ ...record, reservationId: 'z', mediatorRequestId: 'z', amount: rest });
  const charge = { ...settlement, debit: '3' };
  storage.pause = { suffix: ':balance', commit: () => budget.reconcile(charge) };
  expect(await budget.reconcile(charge)).toMatchObject({ state: 'settled', debit: '3' });
});

/**
 * Serves one reconcile's reads in the order that hurts. The row's first read sees the reservation
 * commit, after the total was read. Of the second pair, the first read served is followed by the
 * release, and when both are asked for at once the row is served first.
 */
class Hostile extends BunSQLiteStorage {
  races: { commit: () => Promise<unknown>; release: () => Promise<unknown> } | undefined;
  #reads = 0;
  #rowAsked = false;
  #releasing = false;
  readonly #released = Promise.withResolvers<void>();

  override async get(key: string) {
    const { races } = this;
    if (!races) return super.get(key);
    const isRow = key.includes(':request:');
    if (++this.#reads <= 2) {
      if (isRow) await races.commit();
      return super.get(key);
    }
    this.#rowAsked ||= isRow;
    // An overlapping read has been asked for by the time this resumes.
    await Promise.resolve();
    if (!isRow && this.#rowAsked) await this.#released.promise;
    const value = await super.get(key);
    if (!this.#releasing) {
      this.#releasing = true;
      await races.release();
      this.#released.resolve();
    }
    return value;
  }
}

test('a total that returns to its earlier value between the second reads is not corruption', async () => {
  using file = database();
  using storage = new Hostile(file.path);
  using other = new BunSQLiteStorage(file.path);
  const wide = { scope: { ...scope, limit: '10' } };
  const others = budgetFor(other, wide);
  await others.reserve({ ...record, reservationId: 'z', mediatorRequestId: 'z', amount: '1' });
  storage.races = {
    commit: () => others.reserve(record),
    release: () => others.reconcile(release),
  };
  expect(await throwingRejectionOf(budgetFor(storage, wide).reconcile(mark))).toThrow(
    'current reservation revision or state',
  );
  expect(await allocated(other)).toBe('1');
});

test.each([
  { bound: 'the limit', limit: '5', amount: '5' },
  { bound: '38 digits', limit: '1' + '0'.repeat(45), amount: '9'.repeat(38) },
])(
  'a duplicate reservation that straddles its twin at $bound replays it',
  async ({ limit, amount }) => {
    using file = database();
    using storage = new Between(file.path);
    const budget = budgetFor(storage, { scope: { ...scope, limit } });
    let twin: unknown;
    // The duplicate finds no row, then reads a total that already holds its twin's amount.
    storage.pause = {
      suffix: ':balance',
      commit: async () => (twin = await budget.reserve({ ...record, amount })),
    };
    const duplicate = await budget.reserve({ ...record, amount });
    expect(twin).toMatchObject({ outcome: 'committed' });
    expect(duplicate).toEqual({ ...(twin as object), outcome: 'replayed' } as never);
    expect(await allocated(storage)).toBe(amount);
  },
);

test('a request that loses its reservation id to another is told the id is in use, not capacity', async () => {
  using file = database();
  using storage = new Between(file.path);
  const budget = budgetFor(storage);
  let winner: unknown;
  // The id's owner is read before the winner commits and the total after it, and the winner took all
  // the capacity, so only a second read of the owner tells the two refusals apart.
  storage.pause = {
    suffix: ':balance',
    commit: async () => (winner = await budget.reserve({ ...record, mediatorRequestId: 'winner' })),
  };
  expect(await throwingRejectionOf(budget.reserve(record))).toThrow(
    'Mediated reservation identity is already in use.',
  );
  expect(winner).toMatchObject({ outcome: 'committed' });
  expect(await allocated(storage)).toBe('5');
});

/** Commits another host's reservation before every read of the total. */
class Busy extends BunSQLiteStorage {
  commit: (() => Promise<unknown>) | undefined;
  reads = 0;

  override async get(key: string) {
    if (this.commit && key === balanceKey) {
      this.reads++;
      await this.commit();
    }
    return super.get(key);
  }
}

test.each([
  { bound: 'the limit', limit: '5', held: '5', refusal: 'capacity' },
  {
    bound: '38 digits',
    limit: '1' + '0'.repeat(45),
    held: '9'.repeat(36) + '00',
    refusal: 'limited to 38 digits',
  },
])(
  'a reservation that does not fit $bound is refused while the total keeps changing',
  async ({ limit, held, refusal }) => {
    using file = database();
    using storage = new Busy(file.path);
    using other = new BunSQLiteStorage(file.path);
    const others = budgetFor(other, {
      scope: { ...scope, limit },
      authorizeOverride: async () => true,
    });
    await others.reserve({ ...record, reservationId: 'z', mediatorRequestId: 'z', amount: held });
    let committed = 0;
    storage.commit = () => {
      const id = 'busy' + ++committed;
      const override = { actor: 'approver', reason: 'launch', evidenceRef: 'approval' };
      const busy = { ...record, reservationId: id, mediatorRequestId: id, amount: '1', override };
      return others.reserve(busy);
    };
    const answer = await budgetFor(storage, { scope: { ...scope, limit } })
      .reserve({ ...record, amount: '500' })
      .then(
        (result) => (result.outcome === 'refused' ? result.reason : result.outcome),
        (error: Error) => error.message,
      );
    expect(answer).toContain(refusal);
    // One attempt was enough: the row was still absent, so the total held no twin.
    expect(storage.reads).toBe(1);
    const store = textValueStore(other, { disposeUnderlyingStorage: false });
    expect(
      await store.get('operative:mediated-budget:v1:provider-accounting:workspace:request:request'),
    ).toBeNull();
  },
);

test('a total smaller than a live hold reports inconsistent storage and writes nothing', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  let asked = 0;
  const budget = budgetFor(storage, { verifyReceipt: async () => (asked++, true) });
  await budget.reserve(record);
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  const corrupt = (await store.get(balanceKey))!.replace('"allocated":"5"', '"allocated":"1"');
  await store.set(balanceKey, corrupt);
  const keys = await store.list('operative:mediated-budget:v1:');
  const before = await Promise.all(keys.map((key) => store.get(key)));
  for (const command of [release, mark]) {
    expect(await throwingRejectionOf(budget.reconcile(command))).toThrow(
      'Mediated budget storage is inconsistent: its stored total is smaller than a live hold. ' +
        'Nothing was written. Restore the budget from a consistent copy before reconciling.',
    );
  }
  expect(await Promise.all(keys.map((key) => store.get(key)))).toEqual(before);
  expect(asked).toBe(1);
});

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
