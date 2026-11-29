/**
 * COR-2859 — summing two usage reports keeps a provider-reported cost: absent until one report
 * carries it, because an absent cost means not reported, never zero.
 */
import { describe, expect, it } from 'bun:test';

import { addTokenUsage } from './usage';

const base = { prompt: 10, completion: 5, total: 15 };

describe('addTokenUsage with a reported cost', () => {
  it('sums the reported costs, treating a report without one as zero', () => {
    const sum = addTokenUsage({ ...base, reportedCost: 0.004 }, { ...base, reportedCost: 0.006 });
    expect(sum?.reportedCost).toBeCloseTo(0.01, 12);
    expect(addTokenUsage({ ...base, reportedCost: 0.004 }, base)?.reportedCost).toBe(0.004);
    expect(addTokenUsage(base, { ...base, reportedCost: 0.006 })?.reportedCost).toBe(0.006);
  });

  it('leaves the field absent until a report carries it', () => {
    const sum = addTokenUsage(base, base);
    expect(sum).toEqual({ prompt: 20, completion: 10, total: 30 });
    expect(Object.hasOwn(sum ?? {}, 'reportedCost')).toBe(false);
  });
});
