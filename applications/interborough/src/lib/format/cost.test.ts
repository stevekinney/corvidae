import { describe, expect, it } from 'bun:test';

import {
  attemptsCost,
  billingSourceWords,
  costPartOf,
  formatAttemptsCost,
  formatCost,
  reportedLocation,
  runCostText,
  tokenCountWords,
  type CostPart,
} from './cost.ts';
import { NO_KEY_CASES } from './no-key-cases.test-support.ts';

const attempt = (costUsd: number | null) => ({ usage: { costUsd } });

describe('formatCost', () => {
  it('AC5: says an amount under one cent as `< $0.01`', () => {
    expect(formatCost(0.004)).toBe('< $0.01');
    expect(formatCost(0.009_999)).toBe('< $0.01');
    expect(formatCost(0.000_000_1)).toBe('< $0.01');
  });

  it('AC5: says any other amount in dollars with two decimals', () => {
    expect(formatCost(0.01)).toBe('$0.01');
    expect(formatCost(0.1)).toBe('$0.10');
    expect(formatCost(0.1234)).toBe('$0.12');
    expect(formatCost(2)).toBe('$2.00');
    expect(formatCost(1204.5)).toBe('$1,204.50');
  });

  it('AC4: has no words for a run with no cost, never `$0.00`', () => {
    expect(formatCost(null)).toBeUndefined();
    expect(formatCost(undefined)).toBeUndefined();
    expect(formatCost(Number.NaN)).toBeUndefined();
    expect(formatCost(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(formatCost(-1)).toBeUndefined();
    for (const amount of [0, 0.001, 0.01, 12]) expect(formatCost(amount)).not.toBe('$0.00');
  });
});

describe('a goal’s cost from its attempts', () => {
  it('AC3: is the sum when every attempt has a cost', () => {
    const cost = attemptsCost([attempt(0.5), attempt(0.25)]);
    expect(cost).toEqual({ costUsd: 0.75, partial: false });
    expect(formatAttemptsCost(cost)).toBe('$0.75');
  });

  it('AC3: is the sum of the attempts that have one, marked partial, when some have none', () => {
    const cost = attemptsCost([attempt(0.5), attempt(null), attempt(0.25)]);
    expect(cost).toEqual({ costUsd: 0.75, partial: true });
    expect(formatAttemptsCost(cost)).toBe('At least $0.75');
  });

  it('AC3: has no value when no attempt has a cost, or the goal made none', () => {
    expect(attemptsCost([attempt(null), attempt(null)])).toBeNull();
    expect(attemptsCost([])).toBeNull();
    expect(formatAttemptsCost(attemptsCost([attempt(null)]))).toBeUndefined();
  });

  it('identifies a partial sum under one cent as the known subtotal', () => {
    expect(formatAttemptsCost(attemptsCost([attempt(0.001), attempt(null)]))).toBe(
      'Known costs total less than $0.01',
    );
  });

  it('keeps the amount alone when the sub-cent total is complete', () => {
    expect(formatAttemptsCost(attemptsCost([attempt(0.001)]))).toBe('< $0.01');
  });

  it('states the floor when a partial subtotal is exactly one cent', () => {
    expect(formatAttemptsCost(attemptsCost([attempt(0.01), attempt(null)]))).toBe('At least $0.01');
  });
});

describe('the cost text of a record', () => {
  const table: readonly (readonly [string, CostPart, string | undefined])[] = [
    ['reported', { costUsd: 0.12, costBasis: 'reported' }, '$0.12'],
    ['estimated', { costUsd: 0.12, costBasis: 'estimated' }, '$0.12 (estimated)'],
    ['mixed', { costUsd: 0.12, costBasis: 'mixed' }, '$0.12 (estimated)'],
    [
      'incomplete and reported',
      { costUsd: 0.12, costBasis: 'reported', costIncomplete: true },
      'At least $0.12',
    ],
    [
      'incomplete and estimated',
      { costUsd: 0.12, costBasis: 'estimated', costIncomplete: true },
      'At least $0.12 (estimated)',
    ],
    [
      'incomplete and mixed',
      { costUsd: 0.12, costBasis: 'mixed', costIncomplete: true },
      'At least $0.12 (estimated)',
    ],
    ['incomplete with no basis', { costUsd: 0.12, costIncomplete: true }, 'At least $0.12'],
    ['no price', { costUsd: null, costIncomplete: true }, 'Price unknown'],
    [
      'incomplete under one cent',
      { costUsd: 0.004, costBasis: 'reported', costIncomplete: true },
      'Known costs total less than $0.01',
    ],
    [
      'incomplete and estimated under one cent',
      { costUsd: 0.004, costBasis: 'estimated', costIncomplete: true },
      'Known costs total less than $0.01 (estimated)',
    ],
    [
      'incomplete at nothing',
      { costUsd: 0, costIncomplete: true },
      'Known costs total less than $0.01',
    ],
    ['under one cent', { costUsd: 0.004, costBasis: 'reported' }, '< $0.01'],
    ['estimated under one cent', { costUsd: 0.004, costBasis: 'estimated' }, '< $0.01 (estimated)'],
    ['an older run', { costUsd: 0.12 }, '$0.12'],
    ['an older run under one cent', { costUsd: 0.004 }, '< $0.01'],
    ['an older run with no price', { costUsd: null }, undefined],
  ];

  it.each(table)('AC1: %s', (_name, part, words) => {
    expect(runCostText(part)).toBe(words as string);
  });

  it('AC1: says nothing for a run with no usage', () => {
    expect(runCostText(null)).toBeUndefined();
    expect(runCostText(undefined)).toBeUndefined();
  });

  it('AC1: never says `$0.00` for a missing figure', () => {
    for (const [, part] of table) expect(runCostText(part) ?? '').not.toContain('$0.00');
  });
});

describe('a total over several runs', () => {
  const total = (...parts: CostPart[]) =>
    formatAttemptsCost(attemptsCost(parts.map((usage) => ({ usage }))));

  it('AC16: ends `(estimated)` when any priced part is estimated or mixed', () => {
    const reported = { costUsd: 0.5, costBasis: 'reported' } as const;
    expect(total(reported, { costUsd: 0.25, costBasis: 'estimated' })).toBe('$0.75 (estimated)');
    expect(total(reported, { costUsd: 0.25, costBasis: 'mixed' })).toBe('$0.75 (estimated)');
    expect(total(reported, reported)).toBe('$1.00');
  });

  it('AC16: says `At least` when a part is incomplete or has no cost', () => {
    const priced = { costUsd: 0.5, costBasis: 'reported' } as const;
    expect(total(priced, { ...priced, costIncomplete: true })).toBe('At least $1.00');
    expect(total(priced, { costUsd: null })).toBe('At least $0.50');
    expect(total(priced, { costUsd: null, costIncomplete: true })).toBe('At least $0.50');
  });

  it('AC16: adds no mark for an older part with a cost', () => {
    expect(total({ costUsd: 0.5 }, { costUsd: 0.25 })).toBe('$0.75');
  });

  it('AC16: does not mark a total estimated for a part with no price', () => {
    expect(total({ costUsd: 0.5 }, { costUsd: null, costBasis: 'estimated' })).toBe(
      'At least $0.50',
    );
  });

  it('AC16: with no priced part, says `Price unknown` when one is incomplete, else nothing', () => {
    expect(total({ costUsd: null }, { costUsd: null, costIncomplete: true })).toBe('Price unknown');
    expect(total({ costUsd: null }, { costUsd: null })).toBeUndefined();
  });

  it('AC3: has a form for the middle of a sentence', () => {
    const floor = { costUsd: 0.31, partial: true, estimated: true } as const;
    expect(formatAttemptsCost(floor, 'sentence')).toBe('at least $0.31 (estimated)');
    expect(formatAttemptsCost({ costUsd: 0.004, partial: true }, 'sentence')).toBe(
      'known costs total less than $0.01',
    );
  });
});

describe('a run that used no API key', () => {
  const local = { usage: { costUsd: null, costIncomplete: true, billing: ['none' as const] } };
  const plan = { usage: { costUsd: null, costIncomplete: true, billing: ['plan' as const] } };
  const priced = {
    usage: { costUsd: 0.12, costBasis: 'reported' as const, billing: ['api-key' as const] },
  };
  const said = (parts: Parameters<typeof attemptsCost>[0]) =>
    formatAttemptsCost(attemptsCost(parts));

  it.each(NO_KEY_CASES)('$record', ({ usage, cost, sources }) => {
    expect(runCostText(usage)).toBe(cost);
    expect(billingSourceWords(usage.billing)).toEqual([...sources]);
  });

  it('adds nothing to a total: no amount, no floor, no estimate', () => {
    expect(said([local, priced])).toBe('$0.12');
    expect(
      said([{ usage: { costUsd: 5, costBasis: 'estimated', billing: ['none'] } }, priced]),
    ).toBe('$0.12');
  });

  it('leaves a total with other runs to read as they would alone', () => {
    expect(said([local, plan])).toBe('Price unknown');
    expect(said([local, { usage: { costUsd: null } }])).toBeUndefined();
  });

  it('makes a total read `Nothing billed` only when every part is such a run', () => {
    expect(said([local, local])).toBe('Nothing billed');
    const sum = attemptsCost([local]);
    expect(said([{ usage: costPartOf(sum) }])).toBe('Nothing billed');
    expect(said([{ usage: costPartOf(sum) }, priced])).toBe('$0.12');
  });
});

describe('a token count', () => {
  it('AC15: is the number when every count was stated', () => {
    expect(tokenCountWords(0, false, '0')).toBe('0');
    expect(tokenCountWords(1200, false, '1,200')).toBe('1,200');
  });

  it('AC15: is unknown at 0 and a floor otherwise when a count was not stated', () => {
    expect(tokenCountWords(0, true, '0')).toBe('Unknown');
    expect(tokenCountWords(1200, true, '1,200')).toBe('At least 1,200');
    expect(tokenCountWords(1200, true, '1,200', 'sentence')).toBe('at least 1,200');
  });
});

describe('who a run billed, and where it ran', () => {
  it('names one source for each value', () => {
    expect(billingSourceWords(['api-key', 'plan', 'platform', 'none', 'unknown'])).toEqual([
      'Your API key',
      'Subscription plan',
      'Platform billing',
      'No key needed',
      'Unknown',
    ]);
  });

  it('names nothing with no field, or only unknown', () => {
    expect(billingSourceWords(undefined)).toEqual([]);
    expect(billingSourceWords(['unknown'])).toEqual([]);
  });

  it('AC13: names a location only for a run reported as elsewhere', () => {
    expect(reportedLocation('customer-managed')).toBe('Customer-managed Worker');
    expect(reportedLocation('hosted')).toBe('Hosted service');
    expect(reportedLocation('local')).toBeUndefined();
    expect(reportedLocation(undefined)).toBeUndefined();
  });
});
