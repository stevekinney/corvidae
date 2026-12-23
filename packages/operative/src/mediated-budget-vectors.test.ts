import {
  accountingVectors,
  expectedAccountingSteps,
  replayAccountingVector,
} from '@lostgradient/backchannel/accounting-testing';
import { textValueStore, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';

import noteFixtures from '../../backchannel/src/__fixtures__/budget-transition-hosted-notes-v1.json';
import fixtures from '../../backchannel/src/__fixtures__/budget-transition-vectors-v1.json';

import {
  createMediatedBudget,
  type MediatedReservationReceipt,
  type MediatedReservationTransition,
} from './mediated-budget';

/** Every amount is a decimal string. A JSON number here fails the parse. */
const amount = z.string().regex(/^(?:0|[1-9][0-9]*)$/);
const unit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tokens') }),
  z.strictObject({ kind: z.literal('currency'), code: z.string(), scale: z.int() }),
]);
const transition = {
  call: z.string(),
  transition: z.string(),
  expectedRevision: z.int(),
};
const step = z.strictObject({
  do: z.union([
    z.strictObject({
      action: z.literal('reserve'),
      call: z.string(),
      amount,
      run: z.string().optional(),
      reservation: z.string().optional(),
      override: z.string().optional(),
      canceled: z.boolean().optional(),
      unit: unit.optional(),
    }),
    z.strictObject({ ...transition, action: z.literal('mark-uncertain') }),
    z.strictObject({
      ...transition,
      action: z.literal('settle'),
      debit: amount.optional(),
      evidence: z.string(),
    }),
    z.strictObject({ ...transition, action: z.literal('release'), evidence: z.string() }),
    z.strictObject({ ...transition, action: z.enum(['cancel', 'expire', 'time-out']) }),
  ]),
  expect: z.strictObject({
    outcome: z.enum(['committed', 'replayed', 'accepted', 'refused', 'rejected']),
    reason: z
      .enum([
        'capacity',
        'override',
        'canceled',
        'identity',
        'revision-or-state',
        'receipt',
        'input',
        'budget',
      ])
      .optional(),
    state: z.enum(['reserved', 'uncertain', 'settled', 'released']).optional(),
    revision: z.int().optional(),
    debit: amount.optional(),
    released: amount.optional(),
    changed: z.boolean(),
    balance: z.strictObject({ held: amount, debited: amount }),
  }),
});
const vector = z.strictObject({
  id: z.string(),
  class: z.enum(['common', 'local-extension']),
  covers: z.array(z.string()),
  unit,
  limit: amount,
  steps: z.array(step).min(1),
});
const document = z.strictObject({
  version: z.literal(1),
  vectors: z.array(vector).min(1),
});
/** How each vector and host policy compares with a hosted ledger. The npm package leaves it out. */
const hostedNotes = z.strictObject({
  version: z.literal(1),
  vectors: z.record(
    z.string(),
    z.strictObject({
      comparison: z.enum(['same', 'same-balances', 'differs', 'no-counterpart']),
      note: z.string(),
    }),
  ),
  hostPolicies: z.record(
    z.string(),
    z.strictObject({ rule: z.string(), operative: z.string(), vectors: z.array(z.string()) }),
  ),
});

type Vector = z.infer<typeof vector>;
type Action = Vector['steps'][number]['do'];
type Result = Vector['steps'][number]['expect'];

const { vectors } = document.parse(fixtures);
const notes = hostedNotes.parse(noteFixtures);

const refusals = [
  ['identity conflicts', 'identity'],
  ['identity is already in use', 'identity'],
  ['conflicts with the current reservation revision or state', 'revision-or-state'],
  ['no authorized receipt', 'receipt'],
  ['scope, unit or limit conflicts', 'budget'],
] as const;

function rejectionReason(error: unknown): NonNullable<Result['reason']> {
  if (error instanceof z.ZodError) return 'input';
  const known = refusals.find(([text]) => error instanceof Error && error.message.includes(text));
  if (known === undefined) throw error;
  return known[1];
}

function ledger(storage: Storage, definition: Pick<Vector, 'unit' | 'limit'>) {
  return createMediatedBudget({
    storage,
    scope: { authority: 'vectors', budgetScope: 'workspace', ...definition },
    authorizeOverride: async (request) => request.override?.actor === 'approver',
    // The host's trust policy: only its own receipt for this action and reservation is evidence.
    verifyReceipt: async (command, request) => {
      const reference =
        command.action === 'settle' ? command.authorityReceiptRef : command.noChargeReceiptRef;
      return reference === ['receipt', command.action, request.reservationId].join('/');
    },
  });
}

/** The evidence a step offers: the host's own receipt, or a bare claim such as a timeout. */
function reference(action: 'settle' | 'release', call: string, evidence: string): string {
  return evidence === 'receipt' ? [evidence, action, call].join('/') : evidence;
}

async function perform(storage: Storage, definition: Vector, action: Action) {
  const budget = ledger(storage, {
    unit: (action.action === 'reserve' ? action.unit : undefined) ?? definition.unit,
    limit: definition.limit,
  });
  if (action.action === 'reserve') {
    const result = await budget.reserve(
      {
        reservationId: action.reservation ?? action.call,
        mediatorRequestId: action.call,
        transitionId: 'reserve',
        runRef: action.run ?? 'run-a',
        provider: 'provider',
        model: 'model',
        actionDigest: 'a'.repeat(64),
        amount: action.amount,
        ...(action.override === undefined
          ? {}
          : { override: { actor: action.override, reason: 'launch', evidenceRef: 'approval' } }),
      },
      action.canceled ? AbortSignal.abort() : undefined,
    );
    if (result.outcome === 'refused') return { outcome: result.outcome, reason: result.reason };
    return { outcome: result.outcome, ...receiptFields(result.receipt) };
  }
  const command = {
    reservationId: action.call,
    mediatorRequestId: action.call,
    transitionId: action.transition,
    expectedRevision: action.expectedRevision,
    action: action.action,
    ...(action.action === 'mark-uncertain' ? { reconciliationRef: 'pending' } : {}),
    ...(action.action === 'settle'
      ? {
          ...(action.debit === undefined ? {} : { debit: action.debit }),
          authorityReceiptRef: reference('settle', action.call, action.evidence),
        }
      : {}),
    ...(action.action === 'release'
      ? { noChargeReceiptRef: reference('release', action.call, action.evidence) }
      : {}),
  };
  // Some steps are deliberately not transitions; the ledger's own schema has to refuse them.
  const receipt = await budget.reconcile(command as MediatedReservationTransition);
  return { outcome: 'accepted' as const, ...receiptFields(receipt) };
}

function receiptFields({ state, revision, debit, released }: MediatedReservationReceipt) {
  return {
    state,
    revision,
    ...(debit === undefined ? {} : { debit }),
    ...(released === undefined ? {} : { released }),
  };
}

const storedReservation = z.object({
  request: z.object({ amount }),
  receipts: z
    .array(z.object({ receipt: z.object({ state: z.string(), debit: amount.optional() }) }))
    .min(1),
});

/** Every record the ledger persisted, so a step that should write nothing can be held to it. */
async function records(storage: Storage): Promise<Map<string, string>> {
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  const keys = await store.list('operative:mediated-budget:v1:');
  return new Map(
    await Promise.all(keys.toSorted().map(async (key) => [key, (await store.get(key))!] as const)),
  );
}

/**
 * Operative stores one allocated total. Split it into what is still held and what was debited, from
 * the stored reservations, and require the two to add up to that total.
 */
function balanceOf(stored: Map<string, string>): Result['balance'] {
  let allocated = 0n;
  let held = 0n;
  let debited = 0n;
  for (const [key, value] of stored) {
    if (key.endsWith(':balance')) {
      allocated = BigInt(z.object({ allocated: amount }).parse(JSON.parse(value)).allocated);
    }
    if (!key.includes(':request:')) continue;
    const { request, receipts } = storedReservation.parse(JSON.parse(value));
    const latest = receipts.at(-1)!.receipt;
    if (latest.state === 'reserved' || latest.state === 'uncertain') held += BigInt(request.amount);
    if (latest.state === 'settled') debited += BigInt(latest.debit!);
  }
  if (allocated !== held + debited) {
    throw new Error(`Allocated ${allocated} is not held ${held} plus debited ${debited}.`);
  }
  return { held: held.toString(), debited: debited.toString() };
}

function database() {
  const path = createTemporaryPath('budget-vector', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

async function replay(definition: Vector): Promise<Result[]> {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const observed: Result[] = [];
  for (const { do: action } of definition.steps) {
    const before = await records(storage);
    let result: Omit<Result, 'changed' | 'balance'>;
    try {
      result = await perform(storage, definition, action);
    } catch (error) {
      result = { outcome: 'rejected', reason: rejectionReason(error) };
    }
    const after = await records(storage);
    observed.push({
      ...result,
      changed: !Bun.deepEquals(before, after, true),
      balance: balanceOf(after),
    });
  }
  return observed;
}

/** The paths at which the observed results differ from what a vector expects. */
function differences(expected: unknown, observed: unknown, path: string): string[] {
  if (typeof expected !== 'object' || expected === null) {
    return expected === observed ? [] : [path];
  }
  const actual = (observed ?? {}) as Record<string, unknown>;
  const wanted = expected as Record<string, unknown>;
  return [...new Set([...Object.keys(wanted), ...Object.keys(actual)])].flatMap((key) =>
    differences(wanted[key], actual[key], `${path}.${key}`),
  );
}

async function check(definition: Vector): Promise<string[]> {
  return differences(
    definition.steps.map((entry) => entry.expect),
    await replay(definition),
    'steps',
  );
}

function find(id: string): Vector {
  const found = vectors.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No vector named ${id}.`);
  return structuredClone(found);
}

describe('shared budget transition vectors', () => {
  test.each(vectors.map((entry) => [entry.id, entry] as const))(
    'the transition helper and the stored Operative budget match %s',
    async (id, definition) => {
      const shared = accountingVectors.find((entry) => entry.id === id)!;
      expect(replayAccountingVector(shared)).toEqual(expectedAccountingSteps(shared));
      expect(await check(definition)).toEqual([]);
    },
  );

  test('every vector has a hosted comparison, and the notes name no other', () => {
    expect(Object.keys(notes.vectors)).toEqual(vectors.map((entry) => entry.id));
  });

  test('a host policy points only at vectors that exist', () => {
    const named = Object.values(notes.hostPolicies).flatMap((policy) => policy.vectors);
    expect(named.filter((id) => !vectors.some((entry) => entry.id === id))).toEqual([]);
  });
});

describe('the replay rejects a wrong expectation', () => {
  test('a wrong debit', async () => {
    const wrong = find('settlement-after-uncertainty');
    expect(wrong.steps[2]!.expect.debit).toBe('77');
    wrong.steps[2]!.expect.debit = '78';
    expect(await check(wrong)).toEqual(['steps.2.debit']);
  });

  test('a wrong held amount', async () => {
    const wrong = find('uncertain-until-receipt-backed-release');
    expect(wrong.steps[1]!.expect.balance.held).toBe('100');
    wrong.steps[1]!.expect.balance.held = '0';
    expect(await check(wrong)).toEqual(['steps.1.balance.held']);
  });

  test('a balance that changed after a rejected transition', async () => {
    const wrong = find('late-usage-after-release-is-refused');
    expect(wrong.steps[2]!.expect.outcome).toBe('rejected');
    wrong.steps[2]!.expect.balance.debited = '10';
    wrong.steps[2]!.expect.changed = true;
    expect(await check(wrong)).toEqual(['steps.2.changed', 'steps.2.balance.debited']);
  });

  test('an amount rounded through a JavaScript number', async () => {
    const wrong = find('amounts-past-the-safe-integer-range');
    const exact = wrong.steps[2]!.expect.debit!;
    expect(BigInt(exact) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    wrong.steps[0]!.expect.balance.held = String(Number(wrong.steps[0]!.expect.balance.held));
    expect(await check(wrong)).toEqual(['steps.0.balance.held']);
  });
});
