import {
  applyReservationTransition,
  MAXIMUM_ACCOUNTING_AMOUNT,
  type AccountingCommand,
  type AccountingInput,
  type AccountingPolicy,
  type AccountingReceipt,
  type AccountingReservation,
  type AccountingResult,
} from '@lostgradient/backchannel/accounting';
import {
  accountingVectors,
  expectedAccountingSteps,
  replayAccountingVector,
} from '@lostgradient/backchannel/accounting-testing';
import { describe, expect, test } from 'bun:test';

const tokens = { kind: 'tokens' } as const;
const identity = { reservationId: 'r', requestId: 'q' };

const reserveCommand: AccountingCommand = {
  ...identity,
  action: 'reserve',
  transitionId: 'reserve',
  amount: '60',
  unit: tokens,
  binding: { run: 'run-a', model: 'model' },
};

const settleCommand: AccountingCommand = {
  ...identity,
  action: 'settle',
  transitionId: 'settlement',
  expectedRevision: 1,
  debit: '50',
  unit: tokens,
  authorityReceiptRef: 'receipt-1',
};

const releaseCommand: AccountingCommand = {
  ...identity,
  action: 'release',
  transitionId: 'release',
  expectedRevision: 1,
  noChargeReceiptRef: 'receipt-2',
};

const held: AccountingReservation = {
  version: 1,
  ...identity,
  unit: tokens,
  amount: '60',
  state: 'reserved',
  revision: 1,
  debit: '0',
};

function input(overrides: Partial<AccountingInput> = {}): AccountingInput {
  return {
    policy: 'terminal-release',
    limit: '100',
    unit: tokens,
    balance: { held: '60', debited: '0' },
    reservation: held,
    priorReceipt: null,
    command: settleCommand,
    evidence: 'verified-by-authority',
    ...overrides,
  };
}

/** The receipt an applied result asks the host to store. */
function receiptOf(result: AccountingResult): AccountingReceipt {
  if (result.outcome !== 'applied') throw new Error(`Expected applied, got ${result.outcome}.`);
  return result.receipt;
}

function reasonOf(value: unknown): string {
  const result = applyReservationTransition(value as AccountingInput);
  return result.outcome === 'refused' ? result.reason : result.outcome;
}

function freeze<Value>(value: Value): Value {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

describe('public vectors', () => {
  test('all the shared budget vectors are included', () => {
    const shared = accountingVectors.filter(
      (vector) => vector.source === 'budget-transition-vectors-v1',
    );
    expect(shared).toHaveLength(18);
  });

  test.each(accountingVectors.map((vector) => [vector.id, vector] as const))(
    '%s',
    (_id, vector) => {
      expect(replayAccountingVector(vector)).toStrictEqual(expectedAccountingSteps(vector));
    },
  );

  test('a wrong expectation does not pass', () => {
    const vector = structuredClone(accountingVectors[0]!);
    vector.steps[0]!.expect['revision'] = 2;
    expect(replayAccountingVector(vector)).not.toEqual(expectedAccountingSteps(vector));
  });
});

describe('result', () => {
  test('an overrun states signed changes and survives serialization', () => {
    const result = applyReservationTransition(
      input({ command: { ...settleCommand, debit: '130' } }),
    );
    expect(result).toEqual({
      version: 1,
      outcome: 'applied',
      requiredReceipt: 'authority-receipt',
      change: { held: '-60', debited: '130' },
      decision: {
        state: 'settled',
        revision: 2,
        debit: '130',
        released: '0',
        overrun: '70',
        late: false,
      },
      balance: { held: '0', debited: '130' },
      reservation: { ...held, state: 'settled', revision: 2, debit: '130' },
      receipt: {
        version: 1,
        command: { ...settleCommand, debit: '130' },
        decision: {
          state: 'settled',
          revision: 2,
          debit: '130',
          released: '0',
          overrun: '70',
          late: false,
        },
      },
    });
    expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  });

  test('every amount stays exact past the safe integer range', () => {
    const amount = MAXIMUM_ACCOUNTING_AMOUNT;
    const result = applyReservationTransition(
      input({
        limit: amount,
        balance: { held: '0', debited: '0' },
        reservation: null,
        command: { ...reserveCommand, amount },
      }),
    );
    expect(result.outcome === 'applied' && result.balance.held).toBe(amount);
  });

  test.each([
    ['none', reserveCommand],
    [
      'override-authorization',
      { ...reserveCommand, override: { actor: 'a', reason: 'b', evidenceRef: 'c' } },
    ],
    ['authority-receipt', settleCommand],
    ['no-charge-receipt', releaseCommand],
  ] as const)('names %s as the receipt the decision needed', (required, command) => {
    const reservation = command.action === 'reserve' ? null : held;
    expect(applyReservationTransition(input({ command, reservation })).requiredReceipt).toBe(
      required,
    );
  });
});

describe('replay', () => {
  const receipt = receiptOf(applyReservationTransition(input()));
  const settled: AccountingReservation = { ...held, state: 'settled', revision: 2, debit: '50' };
  const after = {
    reservation: settled,
    balance: { held: '0', debited: '50' },
    priorReceipt: receipt,
  };

  test('returns the original decision with no change, before the revision is judged', () => {
    const result = applyReservationTransition(input(after));
    expect(result).toEqual({
      version: 1,
      outcome: 'replayed',
      requiredReceipt: 'authority-receipt',
      change: { held: '0', debited: '0' },
      decision: receipt.decision,
      balance: after.balance,
    });
  });

  test('does not depend on the caller classifying the evidence again', () => {
    expect(reasonOf(input({ ...after, evidence: 'claimed-by-request' }))).toBe('replayed');
  });

  test.each([
    ['debit', { ...settleCommand, debit: '51' }],
    ['receipt reference', { ...settleCommand, authorityReceiptRef: 'another' }],
    ['reservation', { ...settleCommand, reservationId: 'another' }],
    ['action', { ...releaseCommand, transitionId: 'settlement' }],
  ])('a changed %s under the same identity conflicts', (_name, command) => {
    expect(reasonOf(input({ ...after, command }))).toBe('identity-conflict');
  });

  test('a binding compares by content, whatever the key order', () => {
    const first = input({
      reservation: null,
      balance: { held: '0', debited: '0' },
      command: reserveCommand,
    });
    const priorReceipt = receiptOf(applyReservationTransition(first));
    const reordered = { ...reserveCommand, binding: { model: 'model', run: 'run-a' } };
    expect(reasonOf({ ...first, priorReceipt, command: reordered })).toBe('replayed');
    const changed = { ...reserveCommand, binding: { model: 'model', run: 'run-b' } };
    expect(reasonOf({ ...first, priorReceipt, command: changed })).toBe('identity-conflict');
  });

  test.each([
    ['transition', releaseCommand],
    ['request', { ...settleCommand, requestId: 'another' }],
  ])('a receipt stored for another %s identity is a caller error', (_name, command) => {
    expect(reasonOf(input({ ...after, command }))).toBe('invalid-input');
  });
});

describe('refusals', () => {
  test.each([
    ['unknown-reservation', { reservation: null }],
    ['unknown-reservation', { command: { ...settleCommand, reservationId: 'another' } }],
    ['unknown-reservation', { command: { ...settleCommand, requestId: 'another' } }],
    ['stale-revision', { command: { ...settleCommand, expectedRevision: 2 } }],
    ['unverified-evidence', { evidence: 'claimed-by-request' }],
    ['unverified-evidence', { evidence: 'claimed-by-request', command: releaseCommand }],
    ['inconsistent-state', { balance: { held: '59', debited: '0' } }],
    ['identity-conflict', { command: reserveCommand }],
    ['unit-mismatch', { unit: { kind: 'currency', code: 'USD', scale: 2 } }],
    ['invalid-amount', { limit: '1e3' }],
    ['invalid-amount', { balance: { held: '60', debited: '-1' } }],
    ['invalid-amount', { reservation: { ...held, amount: '060' } }],
    ['amount-out-of-range', { limit: '1'.repeat(39) }],
    [
      'amount-out-of-range',
      { balance: { held: MAXIMUM_ACCOUNTING_AMOUNT, debited: MAXIMUM_ACCOUNTING_AMOUNT } },
    ],
  ] as const)('%s for %o, with nothing to write', (reason, overrides) => {
    const result = applyReservationTransition(input(overrides));
    expect(result).toMatchObject({
      outcome: 'refused',
      reason,
      change: { held: '0', debited: '0' },
    });
    expect(Object.keys(result).toSorted()).toEqual([
      'change',
      'outcome',
      'reason',
      'requiredReceipt',
      'version',
    ]);
  });

  test('the policy has no default', () => {
    const { policy: _policy, ...withoutPolicy } = input();
    expect(reasonOf(withoutPolicy)).toBe('invalid-input');
    expect(reasonOf({ ...withoutPolicy, policy: 'hosted' })).toBe('invalid-input');
  });

  test('a request cannot classify its own evidence', () => {
    const command = { ...settleCommand, evidence: 'verified-by-authority' };
    expect(reasonOf({ ...input({ evidence: 'claimed-by-request' }), command })).toBe(
      'invalid-input',
    );
  });
});

describe('the exported boundary', () => {
  test('reads own data only', () => {
    const inherited = Object.assign(Object.create({ policy: 'late-settlement' }), {
      ...input(),
      policy: undefined,
    }) as object;
    expect(reasonOf(inherited)).toBe('invalid-input');
    const { debit, ...rest } = settleCommand;
    const prototype = Object.assign(Object.create({ debit }), rest) as AccountingCommand;
    expect(reasonOf(input({ command: prototype }))).toBe('invalid-input');
    expect(reasonOf(Object.create(input()) as object)).toBe('invalid-input');
  });

  test.each([
    ['a non-enumerable property', Object.defineProperty(input(), 'policy', { enumerable: false })],
    ['a symbol key', { ...input(), [Symbol('extra')]: 1 }],
    ['a function', { ...input(), command: () => settleCommand }],
  ])('refuses %s', (_name, value) => {
    expect(reasonOf(value)).toBe('invalid-input');
  });

  test('refuses a cyclic input without throwing', () => {
    const cyclic: Record<string, unknown> = { ...input() };
    cyclic['balance'] = cyclic;
    expect(reasonOf(cyclic)).toBe('invalid-input');
  });

  const reserving = (command: Record<string, unknown>) => ({
    reservation: null,
    balance: { held: '0', debited: '0' },
    command: { ...reserveCommand, ...command } as AccountingCommand,
  });
  const bindings = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`key-${index}`, 'value']));
  const currency = (code: string, scale: number) => {
    const unit = { kind: 'currency', code, scale } as const;
    return { ...reserving({ unit }), unit };
  };

  test.each([
    ['an identifier at the length limit', 'applied', reserving({ requestId: 'q'.repeat(1024) })],
    ['a longer identifier', 'invalid-input', reserving({ requestId: 'q'.repeat(1025) })],
    ['the most bindings', 'applied', reserving({ binding: bindings(16) })],
    ['one binding more', 'invalid-input', reserving({ binding: bindings(17) })],
    ['a currency unit', 'applied', currency('USD', 38)],
    ['a lowercase currency code', 'invalid-input', currency('usd', 2)],
    ['a negative scale', 'invalid-input', currency('USD', -1)],
    ['a scale past the maximum', 'invalid-input', currency('USD', 39)],
    [
      'a revision that could not be incremented exactly',
      'invalid-input',
      {
        reservation: { ...held, revision: Number.MAX_SAFE_INTEGER },
        command: { ...settleCommand, expectedRevision: Number.MAX_SAFE_INTEGER },
      },
    ],
  ])('judges %s as %s', (_name, outcome, overrides) => {
    expect(reasonOf(input(overrides))).toBe(outcome);
  });

  test.each(['debit', 'released', 'overrun'])(
    'refuses a stored receipt whose %s is no amount, rather than echoing it',
    (field) => {
      const priorReceipt = receiptOf(applyReservationTransition(input()));
      const decision = { ...priorReceipt.decision, [field]: '-1' };
      expect(reasonOf(input({ priorReceipt: { ...priorReceipt, decision } }))).toBe(
        'invalid-amount',
      );
    },
  );

  test('refuses a stored receipt whose command amount is no amount', () => {
    const priorReceipt = receiptOf(applyReservationTransition(input()));
    const command = { ...settleCommand, debit: '1e3' };
    expect(reasonOf(input({ priorReceipt: { ...priorReceipt, command } }))).toBe('invalid-amount');
  });

  test('refuses an object with its own prototype', () => {
    expect(reasonOf(Object.assign(Object.create({}), input()) as object)).toBe('invalid-input');
  });

  test('refuses a stated total past the maximum, even from a release that would lower it', () => {
    const balance = { held: MAXIMUM_ACCOUNTING_AMOUNT, debited: '1' };
    expect(reasonOf(input({ balance, command: releaseCommand }))).toBe('amount-out-of-range');
  });

  test('never runs a getter', () => {
    let reads = 0;
    const command = { ...settleCommand };
    Object.defineProperty(command, 'debit', { enumerable: true, get: () => String(++reads) });
    expect(reasonOf(input({ command }))).toBe('invalid-input');
    expect(reads).toBe(0);
  });

  test('refuses a __proto__ binding key rather than dropping it', () => {
    const binding = JSON.parse('{"run":"run-a","__proto__":"x"}') as Record<string, string>;
    const command = { ...reserveCommand, binding };
    expect(reasonOf(input({ reservation: null, command }))).toBe('invalid-input');
  });

  // Each case is wrapped: a bare `[]` row would hand the test a done callback.
  test.each([[null], [1], ['input'], [[]], [{}]])('refuses %p', (value) => {
    expect(reasonOf(value)).toBe('invalid-input');
  });

  test('changes no argument and hands back none of the caller objects', () => {
    const argument = freeze(structuredClone(input()));
    const result = applyReservationTransition(argument);
    if (result.outcome !== 'applied') throw new Error('Expected applied.');
    expect(result.receipt.command).not.toBe(argument.command);
    expect(result.reservation.unit).not.toBe(argument.reservation!.unit);
  });
});

/** The states one action applies to, restated from the outcome matrix. */
const modelStates = {
  'mark-uncertain': ['reserved'],
  settle: ['reserved', 'uncertain'],
  release: ['reserved', 'uncertain'],
} as const;

type ModelReservation = { state: string; amount: bigint; debit: bigint; revision: number };

/** A small linear congruential generator, so a failing sequence repeats exactly. */
function generator(seed: number) {
  let value = seed;
  return (bound: number) => {
    value = (Math.imul(value, 1_664_525) + 1_013_904_223) >>> 0;
    return (value >>> 8) % bound;
  };
}

function sequence(policy: AccountingPolicy, seed: number, steps: number) {
  const random = generator(seed);
  const actions = ['reserve', 'mark-uncertain', 'settle', 'release'] as const;
  const model = new Map<string, ModelReservation>();
  const reservations = new Map<string, AccountingReservation>();
  const receipts = new Map<string, AccountingReceipt>();
  const commands: AccountingCommand[] = [];
  let balance = { held: '0', debited: '0' };
  const seen = new Set<string>();
  for (let step = 0; step < steps; step++) {
    const id = `r${random(40)}`;
    const action = actions[random(4)]!;
    const current = model.get(id);
    const amount = String(random(50));
    const repeat = commands.length > 0 && random(5) === 0;
    const verified = random(4) !== 0;
    const expectedRevision = (current?.revision ?? 1) - (random(6) === 0 ? 1 : 0);
    const base = { reservationId: id, requestId: id, transitionId: `t${step}` };
    const fresh: AccountingCommand =
      action === 'reserve'
        ? { ...base, action, amount, unit: tokens }
        : action === 'settle'
          ? {
              ...base,
              action,
              expectedRevision: Math.max(expectedRevision, 1),
              debit: amount,
              unit: tokens,
              authorityReceiptRef: 'receipt',
            }
          : action === 'release'
            ? { ...base, action, expectedRevision, noChargeReceiptRef: 'receipt' }
            : { ...base, action, expectedRevision, reconciliationRef: 'pending' };
    const command = repeat ? commands[random(commands.length)]! : fresh;
    const key = JSON.stringify([command.requestId, command.transitionId]);
    const result = applyReservationTransition({
      policy,
      limit: '400',
      unit: tokens,
      balance,
      reservation: reservations.get(command.requestId) ?? null,
      priorReceipt: receipts.get(key) ?? null,
      command,
      evidence: verified ? 'verified-by-authority' : 'claimed-by-request',
    });
    if (result.outcome === 'applied') {
      commands.push(command);
      reservations.set(command.requestId, result.reservation);
      receipts.set(key, result.receipt);
      balance = { ...result.balance };
      if (result.decision.late) seen.add('late');
    }
    const expected = apply(model, policy, command, verified, receipts.has(key) && repeat);
    seen.add(expected);
    const totals = [...model.values()].reduce(
      (sum, entry) => ({
        held: sum.held + (['reserved', 'uncertain'].includes(entry.state) ? entry.amount : 0n),
        debited: sum.debited + entry.debit,
      }),
      { held: 0n, debited: 0n },
    );
    expect({ step, outcome: result.outcome, balance }).toEqual({
      step,
      outcome: expected,
      balance: { held: String(totals.held), debited: String(totals.debited) },
    });
    expect(totals.held).toBeGreaterThanOrEqual(0n);
  }
  return { seen, model };
}

/** The independent model: the ledger's rules restated without the function's helpers. */
function apply(
  model: Map<string, ModelReservation>,
  policy: AccountingPolicy,
  command: AccountingCommand,
  verified: boolean,
  repeated: boolean,
): 'applied' | 'replayed' | 'refused' {
  if (repeated) return 'replayed';
  const current = model.get(command.requestId);
  if (command.action === 'reserve') {
    let allocated = BigInt(command.amount);
    for (const entry of model.values()) {
      allocated += entry.debit;
      if (entry.state === 'reserved' || entry.state === 'uncertain') allocated += entry.amount;
    }
    if (current || allocated > 400n) return 'refused';
    model.set(command.requestId, {
      state: 'reserved',
      amount: BigInt(command.amount),
      debit: 0n,
      revision: 1,
    });
    return 'applied';
  }
  if (!current || command.expectedRevision !== current.revision) return 'refused';
  const late =
    policy === 'late-settlement' && command.action === 'settle' && current.state === 'released';
  const states: readonly string[] = modelStates[command.action];
  if (!late && !states.includes(current.state)) return 'refused';
  if (command.action !== 'mark-uncertain' && !verified) return 'refused';
  current.revision += 1;
  current.state = { 'mark-uncertain': 'uncertain', settle: 'settled', release: 'released' }[
    command.action
  ];
  if (command.action === 'settle') current.debit = BigInt(command.debit);
  return 'applied';
}

describe('generated sequences', () => {
  test.each(['terminal-release', 'late-settlement'] as const)(
    'balances under %s equal the sum over an independent model',
    (policy) => {
      const outcomes = new Set<string>();
      const states = new Set<string>();
      for (let seed = 1; seed <= 20; seed++) {
        const { seen, model } = sequence(policy, seed, 200);
        for (const outcome of seen) outcomes.add(outcome);
        for (const entry of model.values()) states.add(entry.state);
      }
      const late = policy === 'late-settlement' ? ['late'] : [];
      expect([...outcomes].toSorted()).toEqual(['applied', ...late, 'refused', 'replayed']);
      expect([...states].toSorted()).toEqual(['released', 'reserved', 'settled', 'uncertain']);
    },
  );
});

describe('the entries', () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  async function imports(...files: string[]): Promise<string[]> {
    const found = new Set<string>();
    for (const file of files) {
      const text = await Bun.file(new URL(`./${file}.ts`, import.meta.url)).text();
      for (const { path } of transpiler.scanImports(text)) found.add(path);
    }
    return [...found].toSorted();
  }

  test('accounting reaches only zod and its two siblings, never the testing entry', async () => {
    expect(await imports('accounting', 'accounting-schemas', 'accounting-copy')).toEqual([
      './accounting-copy.ts',
      './accounting-schemas.ts',
      'zod',
    ]);
  });

  test('the testing entry adds only its vectors', async () => {
    expect(await imports('accounting-testing')).toEqual([
      './__fixtures__/accounting-extension-vectors-v1.json',
      './__fixtures__/budget-transition-vectors-v1.json',
      './accounting-schemas.ts',
      './accounting.ts',
      'zod',
    ]);
  });

  test('neither reads a clock or a random source', async () => {
    for (const file of ['accounting', 'accounting-schemas', 'accounting-copy']) {
      const text = await Bun.file(new URL(`./${file}.ts`, import.meta.url)).text();
      expect(text).not.toMatch(/\bDate\b|performance\.|Math\.random|crypto\.|fetch\(/);
    }
  });
});
