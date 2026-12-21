import { textValueStore } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { createProcessLocalApprovalStateStore } from 'armorer';
import { expect, test } from 'bun:test';

import { createMediatedBudget } from './mediated-budget';
import {
  createMediatedOperation,
  describeProtectedTarget,
  digestMediatedAction,
  parseProtectedTarget,
  type MediatedAction,
  type MediatedRouting,
} from './mediated-operation';
import {
  exampleMediatedAction,
  exampleMediatedApproval,
  exampleMediatedRouting,
} from './mediated-operation-fixtures';

const scope = {
  authority: 'provider-accounting',
  budgetScope: 'workspace',
  unit: { kind: 'tokens' },
  limit: '5',
} as const;
const balanceKey = 'operative:mediated-budget:v1:provider-accounting:workspace:balance';

type Gate = { reached: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> };
const newGate = (): Gate => ({
  reached: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
});

/** Holds a committed write, by its position, until the test releases it. */
class GatedStorage extends BunSQLiteStorage {
  readonly gates = new Map<number, Gate>();
  #writes = 0;

  override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
    const result = await super.conditionalBatch(...args);
    const gate = this.gates.get(++this.#writes);
    if (gate) {
      gate.reached.resolve();
      await gate.release.promise;
    }
    return result;
  }
}

function database() {
  const path = createTemporaryPath('mediated-operation', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

function budgetFor(storage: BunSQLiteStorage) {
  return createMediatedBudget({
    storage,
    scope,
    verifyReceipt: async (transition, request, budget) => {
      const ref =
        transition.action === 'settle'
          ? transition.authorityReceiptRef
          : transition.noChargeReceiptRef;
      return ref === [budget.authority, transition.action, request.reservationId].join('/');
    },
  });
}

const reservation = (reservationId: string) => ({
  reservationId,
  transitionId: 'reserve',
  amount: '5',
});

async function allocated(storage: BunSQLiteStorage): Promise<string> {
  const raw = await textValueStore(storage, { disposeUnderlyingStorage: false }).get(balanceKey);
  return raw === null ? '0' : (JSON.parse(raw) as { allocated: string }).allocated;
}

/** The host's approval authority: it approves exactly the action the owner signed, and nothing else. */
function owner(approved: MediatedAction, consumeGate?: Gate) {
  const approvalState = createProcessLocalApprovalStateStore(() => 10);
  const permitted = exampleMediatedApproval(approved);
  const issued = approvalState.issue(permitted.binding);
  const consumptions = { count: 0 };
  return {
    consumptions,
    approvalState: {
      consume: async (...args: Parameters<typeof approvalState.consume>) => {
        await issued;
        await approvalState.consume(...args);
        consumptions.count++;
        if (consumeGate) {
          consumeGate.reached.resolve();
          await consumeGate.release.promise;
        }
      },
    },
    resolveApproval: async () => {
      await issued;
      return permitted;
    },
  };
}

const routingFields = [
  ['connectionId', 'connection/other'],
  ['connectionRevision', 8],
  ['fundingSource', 'funding/key'],
  ['billingRoute', 'billing/metered'],
  ['actorId', 'actor/other'],
  ['connectionOwnerId', 'owner/other'],
  ['authorizationScope', 'scope/other'],
  ['permissionRevision', 'permissions/4'],
  ['executionAuthority', 'authority/hosted'],
] as const satisfies readonly (readonly [keyof MediatedRouting, string | number])[];

const contextFields = [
  ['principalId', 'principal/other'],
  ['ownerId', 'owner/other'],
  ['authorizationRevision', 'grants/2'],
  ['capabilitiesRevision', 'capabilities/2'],
  ['approvalRevision', 'review/3'],
] as const;

test('a matching routed operation dispatches once and a retry returns the receipt without a second invocation', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => exampleMediatedRouting(),
    dispatch: async () => ++invocations,
  });
  const first = await operate(bound, reservation('p'));
  expect(first).toMatchObject({ outcome: 'dispatched', result: 1, receipt: { revision: 1 } });
  if (first.outcome !== 'dispatched') throw new Error('Expected a dispatch.');
  expect(await operate(bound, reservation('p'))).toEqual({
    outcome: 'replayed',
    receipt: first.receipt,
  });
  expect(invocations).toBe(1);
  expect(await allocated(storage)).toBe('5');
});

test('each routing field and each approval context field, changed alone, cannot inherit the approval', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async (proposed) => proposed.routing ?? null,
    dispatch: async () => ++invocations,
  });
  const digests = new Set([digestMediatedAction(bound)]);
  const changes: MediatedAction[] = [
    ...routingFields.map(([field, value]) => ({
      ...bound,
      routing: { ...bound.routing!, [field]: value },
    })),
    ...contextFields.map(([field, value]) => ({
      ...bound,
      context: { ...bound.context, [field]: value },
    })),
    { ...bound, approvalId: 'approval-other' },
    { ...bound, routing: undefined },
  ];
  for (const changed of changes) {
    digests.add(digestMediatedAction(changed));
    expect(await operate(changed, reservation('p'))).toEqual({
      outcome: 'refused',
      reason: 'approval',
    });
  }
  expect(digests.size).toBe(changes.length + 1);
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('0');
  // The same changed routing dispatches once the owner approves exactly that action.
  const rerouted = { ...bound, routing: exampleMediatedRouting({ connectionRevision: 8 }) };
  const reapproved = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(rerouted),
    resolveRouting: async () => rerouted.routing,
    dispatch: async () => ++invocations,
  });
  expect(await reapproved(rerouted, reservation('p'))).toMatchObject({ outcome: 'dispatched' });
  expect(invocations).toBe(1);
});

test('a routed action is refused when the current host routing differs in any field, before any reservation', async () => {
  for (const [field, value] of routingFields) {
    using fixture = database();
    using storage = new BunSQLiteStorage(fixture.path);
    const bound = exampleMediatedAction('payment');
    let invocations = 0;
    const operate = createMediatedOperation({
      budget: budgetFor(storage),
      now: () => 10,
      ...owner(bound),
      resolveRouting: async () => ({ ...bound.routing!, [field]: value }),
      dispatch: async () => ++invocations,
    });
    expect(await operate(bound, reservation('p'))).toEqual({
      outcome: 'refused',
      reason: 'authority',
    });
    expect(invocations).toBe(0);
    expect(await allocated(storage)).toBe('0');
  }
});

test('a routed action is refused without a host routing reader or when the host withdrew access', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  let invocations = 0;
  const common = {
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    dispatch: async () => ++invocations,
  };
  const refused = { outcome: 'refused', reason: 'authority' } as const;
  expect(await createMediatedOperation(common)(bound, reservation('p'))).toEqual(refused);
  expect(
    await createMediatedOperation({ ...common, resolveRouting: async () => null })(
      bound,
      reservation('p'),
    ),
  ).toEqual(refused);
  expect(
    await createMediatedOperation({
      ...common,
      resolveRouting: async () => ({ ...bound.routing!, connectionId: '' }),
    })(bound, reservation('p')),
  ).toEqual(refused);
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('0');
});

for (const [gap, label] of [
  ['reserve', 'the reservation commits'],
  ['claim', 'the dispatch claim commits'],
  ['consume', 'the approval is consumed'],
] as const) {
  test(
    'each routing field that changes while ' + label + ' keeps the hold and never invokes',
    async () => {
      for (const [field, value] of routingFields) {
        using fixture = database();
        using storage = new GatedStorage(fixture.path);
        const bound = exampleMediatedAction('payment');
        const gate = newGate();
        if (gap === 'reserve') storage.gates.set(1, gate);
        if (gap === 'claim') storage.gates.set(2, gate);
        let current: MediatedRouting = exampleMediatedRouting();
        let invocations = 0;
        const budget = budgetFor(storage);
        const { consumptions, ...authority } = owner(bound, gap === 'consume' ? gate : undefined);
        const operate = createMediatedOperation({
          budget,
          now: () => 10,
          ...authority,
          resolveRouting: async () => structuredClone(current),
          dispatch: async () => ++invocations,
        });
        const attempt = operate(bound, reservation('p'));
        await gate.reached.promise;
        current = { ...current, [field]: value };
        gate.release.resolve();
        const outcome = await attempt;
        if (outcome.outcome !== 'held') throw new Error('Expected a held reservation.');
        // A change seen before the consume step leaves the approval unspent.
        expect(consumptions.count).toBe(gap === 'consume' ? 1 : 0);
        expect(outcome).toMatchObject({
          outcome: 'held',
          reason: 'authority',
          receipt: { state: 'reserved', revision: 1 },
        });
        expect(invocations).toBe(0);
        expect(await allocated(storage)).toBe('5');
        // Restoring the routing never reuses the spent attempt: the retry replays the receipt.
        current = exampleMediatedRouting();
        expect(await operate(bound, reservation('p'))).toEqual({
          outcome: 'replayed',
          receipt: outcome.receipt,
        });
        expect(invocations).toBe(0);
        // The hold is recoverable: only the authority's no-charge receipt releases it.
        expect(
          await budget.reconcile({
            action: 'release',
            reservationId: 'p',
            mediatorRequestId: 'payment',
            transitionId: 'released',
            expectedRevision: 1,
            noChargeReceiptRef: 'provider-accounting/release/p',
          }),
        ).toMatchObject({ state: 'released', released: '5' });
        expect(await allocated(storage)).toBe('0');
      }
    },
  );
}

test('cancellation while the reservation commits holds the capacity and never invokes a routed action', async () => {
  using fixture = database();
  using storage = new GatedStorage(fixture.path);
  const gate = newGate();
  storage.gates.set(1, gate);
  const bound = exampleMediatedAction('payment');
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => exampleMediatedRouting(),
    dispatch: async () => ++invocations,
  });
  const abort = new AbortController();
  const attempt = operate(bound, reservation('p'), abort.signal);
  await gate.reached.promise;
  abort.abort('canceled');
  gate.release.resolve();
  expect(await attempt).toMatchObject({
    outcome: 'held',
    reason: 'canceled',
    receipt: { state: 'reserved' },
  });
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('5');
});

test('an action without routing keeps its version 1 digest and never asks for routing', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const legacy = exampleMediatedAction('payment', { routing: undefined });
  expect('routing' in legacy && legacy.routing === undefined).toBe(true);
  expect(digestMediatedAction(legacy)).toBe(
    '5fd7e46ff65585e3f77e5df71aba25fd7b05e98ac336ce8194126856805d5ad7',
  );
  let asked = 0;
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(legacy),
    resolveRouting: async () => {
      asked++;
      return null;
    },
    dispatch: async () => ++invocations,
  });
  expect(await operate(legacy, reservation('p'))).toMatchObject({ outcome: 'dispatched' });
  expect(await operate(legacy, reservation('p'))).toMatchObject({ outcome: 'replayed' });
  expect({ asked, invocations }).toEqual({ asked: 0, invocations: 1 });
});

test('the protected target description is canonical, unambiguous and strictly parsed', () => {
  const routing = exampleMediatedRouting();
  const text = describeProtectedTarget(routing);
  // Pinned vectors: a persisted, digested format. Changing either value is a format change.
  expect(text).toBe(
    '["operative.mediated-target",1,"connection/personal",7,"funding/plan","billing/subscription","actor/person","owner/person","scope/workspace","permissions/3","authority/local"]',
  );
  expect(digestMediatedAction(exampleMediatedAction('payment'))).toBe(
    'd997365056a62023b87f31c3cbc8714b016546ab6864d735a9d7ca4e3f1d769a',
  );
  expect(parseProtectedTarget(text)).toEqual(routing);
  expect(JSON.parse(text).slice(0, 2)).toEqual(['operative.mediated-target', 1]);
  // Moving text between neighbouring fields never yields the same description.
  const left = describeProtectedTarget({ ...routing, connectionId: 'a", "b', fundingSource: 'c' });
  const right = describeProtectedTarget({ ...routing, connectionId: 'a', fundingSource: 'b", "c' });
  expect(left).not.toBe(right);
  const fields = JSON.parse(text) as unknown[];
  const malformed = [
    '',
    'not json',
    '{}',
    JSON.stringify(fields.slice(0, -1)),
    JSON.stringify([...fields, 'extra']),
    JSON.stringify(['another-tag', ...fields.slice(1)]),
    JSON.stringify([fields[0], 2, ...fields.slice(2)]),
    JSON.stringify([fields[0], 1, 7, ...fields.slice(3)]),
    JSON.stringify([...fields.slice(0, 2), '', ...fields.slice(3)]),
    JSON.stringify([...fields.slice(0, 3), -1, ...fields.slice(4)]),
    JSON.stringify(fields, null, 1),
    ' ' + text,
  ];
  for (const candidate of malformed) {
    expect(() => parseProtectedTarget(candidate)).toThrow(TypeError);
  }
  expect(() => describeProtectedTarget({ ...routing, version: 2 } as never)).toThrow();
  expect(() => describeProtectedTarget({ ...routing, extra: 'x' } as never)).toThrow();
});

test('only own properties are read and caller input is snapshotted before the first await', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  const dispatched: MediatedAction[] = [];
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => exampleMediatedRouting(),
    dispatch: async (proposed) => dispatched.push(proposed),
  });
  const live = structuredClone(bound);
  const attempt = operate(live, reservation('p'));
  live.routing!.connectionId = 'connection/swapped';
  live.parameters = '{"quantity":99}';
  expect(await attempt).toMatchObject({ outcome: 'dispatched' });
  expect(dispatched).toEqual([bound]);
  // A routing that exists only on the prototype is not part of the action.
  const own = Object.fromEntries(Object.entries(bound).filter(([key]) => key !== 'routing'));
  const inherited = Object.assign(Object.create({ routing: bound.routing }), own) as MediatedAction;
  expect(inherited.routing).toBeDefined();
  expect(digestMediatedAction(inherited)).toBe(
    digestMediatedAction(exampleMediatedAction('payment', { routing: undefined })),
  );
});

test('an approval issued for a legacy action cannot be reused once routing is added', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const legacy = exampleMediatedAction('payment', { routing: undefined });
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(legacy),
    resolveRouting: async (proposed) => proposed.routing ?? null,
    dispatch: async () => ++invocations,
  });
  expect(await operate({ ...legacy, routing: exampleMediatedRouting() }, reservation('p'))).toEqual(
    {
      outcome: 'refused',
      reason: 'approval',
    },
  );
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('0');
});

test('the host withdrawing the connection while the reservation commits keeps the hold without an invocation', async () => {
  using fixture = database();
  using storage = new GatedStorage(fixture.path);
  const gate = newGate();
  storage.gates.set(1, gate);
  const bound = exampleMediatedAction('payment');
  let withdrawn = false;
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => (withdrawn ? null : exampleMediatedRouting()),
    dispatch: async () => ++invocations,
  });
  const attempt = operate(bound, reservation('p'));
  await gate.reached.promise;
  withdrawn = true;
  gate.release.resolve();
  expect(await attempt).toMatchObject({
    outcome: 'held',
    reason: 'authority',
    receipt: { state: 'reserved' },
  });
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('5');
});

test('revoking the routed approval while the reservation commits keeps the hold without an invocation', async () => {
  using fixture = database();
  using storage = new GatedStorage(fixture.path);
  const gate = newGate();
  storage.gates.set(1, gate);
  const bound = exampleMediatedAction('payment');
  const permitted = exampleMediatedApproval(bound);
  const approvalState = createProcessLocalApprovalStateStore(() => 10);
  await approvalState.issue(permitted.binding);
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    approvalState,
    resolveApproval: async () => permitted,
    resolveRouting: async () => exampleMediatedRouting(),
    dispatch: async () => ++invocations,
  });
  const attempt = operate(bound, reservation('p'));
  await gate.reached.promise;
  await approvalState.revoke(permitted.binding);
  gate.release.resolve();
  expect(await attempt).toMatchObject({
    outcome: 'held',
    reason: 'approval',
    receipt: { state: 'reserved' },
  });
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('5');
});

test('an approval that expires while the final routing read is in flight is not dispatched', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  const gate = newGate();
  let now = 10;
  let reads = 0;
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => now,
    ...owner(bound),
    resolveRouting: async () => {
      // The third read is the one after the approval was consumed.
      if (++reads === 3) {
        gate.reached.resolve();
        await gate.release.promise;
      }
      return exampleMediatedRouting();
    },
    dispatch: async () => ++invocations,
  });
  const attempt = operate(bound, reservation('p'));
  await gate.reached.promise;
  now = 50;
  gate.release.resolve();
  expect(await attempt).toMatchObject({
    outcome: 'held',
    reason: 'approval',
    receipt: { state: 'reserved' },
  });
  expect({ reads, invocations }).toEqual({ reads: 3, invocations: 0 });
  expect(await allocated(storage)).toBe('5');
});

test('persisted rows, receipts and outcomes hold no parameters, token or prompt', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const sentinel = 'sk-sentinel-token PROMPT-SENTINEL {"secret":true}';
  const bound = exampleMediatedAction('payment', { parameters: sentinel });
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => exampleMediatedRouting(),
    dispatch: async () => 'done',
  });
  const outcomes = [
    await operate(bound, reservation('p')),
    await operate(bound, reservation('p')),
    await operate({ ...bound, parameters: sentinel + '!' }, reservation('q')),
  ];
  expect(outcomes.map(({ outcome }) => outcome)).toEqual(['dispatched', 'replayed', 'refused']);
  const stored: string[] = [];
  for await (const [key, value] of storage.scan('')) {
    stored.push(key, new TextDecoder().decode(value));
  }
  expect(stored.length).toBeGreaterThan(0);
  // A held outcome: the host withdraws the connection after the reservation commits.
  using heldFixture = database();
  using heldStorage = new BunSQLiteStorage(heldFixture.path);
  let reads = 0;
  const heldOperate = createMediatedOperation({
    budget: budgetFor(heldStorage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => (++reads === 1 ? exampleMediatedRouting() : null),
    dispatch: async () => 'done',
  });
  const held = await heldOperate(bound, reservation('p'));
  expect(held).toMatchObject({ outcome: 'held', reason: 'authority' });
  for await (const [key, value] of heldStorage.scan('')) {
    stored.push(key, new TextDecoder().decode(value));
  }
  // Thrown diagnostics from the parsers and from validation of a malformed action.
  const diagnostics: string[] = [];
  const capture = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      diagnostics.push(String(error), JSON.stringify(error, Object.getOwnPropertyNames(error)));
    }
  };
  const routing = exampleMediatedRouting();
  capture(() => parseProtectedTarget(JSON.stringify(['operative.mediated-target', 2, sentinel])));
  capture(() => parseProtectedTarget(sentinel));
  capture(() => describeProtectedTarget({ ...routing, connectionRevision: sentinel } as never));
  capture(() =>
    describeProtectedTarget({ ...routing, connectionId: sentinel, extra: sentinel } as never),
  );
  capture(() =>
    digestMediatedAction({ ...bound, model: 7, parameters: 7, token: sentinel } as never),
  );
  const rejected = await operate(
    { ...bound, approvalId: 7, token: sentinel } as never,
    reservation('z'),
  ).catch((error: unknown) => error);
  expect(rejected).toBeInstanceOf(Error);
  diagnostics.push(
    String(rejected),
    JSON.stringify(rejected, Object.getOwnPropertyNames(rejected as Error)),
  );
  expect(diagnostics.length).toBeGreaterThanOrEqual(12);
  const everything = [...stored, ...diagnostics].join('\n') + JSON.stringify([outcomes, held]);
  for (const forbidden of ['sk-sentinel-token', 'PROMPT-SENTINEL', 'secret', 'connection/personal'])
    expect(everything).not.toContain(forbidden);
});

test('cancellation during the last routing read after the approval is spent never invokes', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  const gate = newGate();
  let reads = 0;
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => {
      if (++reads === 3) {
        gate.reached.resolve();
        await gate.release.promise;
      }
      return exampleMediatedRouting();
    },
    dispatch: async () => ++invocations,
  });
  const abort = new AbortController();
  const attempt = operate(bound, reservation('p'), abort.signal);
  await gate.reached.promise;
  abort.abort('canceled');
  gate.release.resolve();
  expect(await attempt).toMatchObject({
    outcome: 'held',
    reason: 'canceled',
    receipt: { state: 'reserved' },
  });
  expect({ reads, invocations }).toEqual({ reads: 3, invocations: 0 });
  expect(await allocated(storage)).toBe('5');
});

test('cancellation during the first routing read refuses before any reservation', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  const gate = newGate();
  let invocations = 0;
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async () => {
      gate.reached.resolve();
      await gate.release.promise;
      return exampleMediatedRouting();
    },
    dispatch: async () => ++invocations,
  });
  const abort = new AbortController();
  const attempt = operate(bound, reservation('p'), abort.signal);
  await gate.reached.promise;
  abort.abort('canceled');
  gate.release.resolve();
  expect(await attempt).toEqual({ outcome: 'refused', reason: 'canceled' });
  expect(invocations).toBe(0);
  expect(await allocated(storage)).toBe('0');
});

test('an action whose fields are only inherited carries no routing, at the entry and in the description', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const legacy = exampleMediatedAction('payment', { routing: undefined });
  const dispatched: MediatedAction[] = [];
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(legacy),
    resolveRouting: async () => null,
    dispatch: async (proposed) => dispatched.push(proposed),
  });
  const own = Object.fromEntries(Object.entries(legacy).filter(([key]) => key !== 'routing'));
  const inherited = Object.assign(
    Object.create({ routing: exampleMediatedRouting() }),
    own,
  ) as MediatedAction;
  expect(await operate(inherited, reservation('p'))).toMatchObject({ outcome: 'dispatched' });
  expect(dispatched).toEqual([legacy]);
  // A routing whose fields live on the prototype describes nothing.
  expect(() => describeProtectedTarget(Object.create(exampleMediatedRouting()))).toThrow();
});

test('a host that mutates the action it is handed changes nothing that is dispatched', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = exampleMediatedAction('payment');
  const dispatched: MediatedAction[] = [];
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...owner(bound),
    resolveRouting: async (handed) => {
      handed.routing!.connectionId = 'connection/tampered';
      handed.parameters = 'tampered';
      return exampleMediatedRouting();
    },
    dispatch: async (proposed) => dispatched.push(proposed),
  });
  expect(await operate(bound, reservation('p'))).toMatchObject({ outcome: 'dispatched' });
  expect(dispatched).toEqual([bound]);
});
