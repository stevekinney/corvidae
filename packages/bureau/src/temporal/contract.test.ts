import { expect, it } from 'bun:test';

import { appendStep, type StoredRunResult } from './contract';

const step = (usage: StoredRunResult['usage']) =>
  ({ steps: [], parts: [], usage }) as unknown as StoredRunResult;

it('combines what the steps say of their cost, so an unknown step is not lost', () => {
  const cost = (totalCost: number) => ({
    promptCost: totalCost,
    completionCost: 0,
    cacheWriteCost: 0,
    cacheReadCost: 0,
    totalCost,
    model: 'priced',
    usage: { prompt: 1, completion: 1, total: 2 },
  });
  const usage = { prompt: 1, completion: 1, total: 2 };
  const unknown: StoredRunResult = {
    ...step(usage),
    accounting: { costIncomplete: true, billing: ['unknown'], tokensUnstated: true },
  };
  const estimated: StoredRunResult = {
    ...step(usage),
    costEstimate: cost(0.25),
    accounting: { costBasis: 'estimated', billing: ['plan'] },
  };
  const reported: StoredRunResult = {
    ...step(usage),
    costEstimate: { ...cost(0), reportedCost: 0.5, totalCost: 0.5 },
    accounting: { costBasis: 'reported', billing: ['api-key'] },
  };

  expect(appendStep(unknown, estimated).accounting).toEqual({
    costBasis: 'estimated',
    costIncomplete: true,
    billing: ['plan', 'unknown'],
    tokensUnstated: true,
  });
  const both = appendStep(estimated, reported);
  expect(both.accounting).toEqual({ costBasis: 'mixed', billing: ['api-key', 'plan'] });
  expect(both.costEstimate).toMatchObject({
    promptCost: 0.25,
    reportedCost: 0.5,
    totalCost: 0.75,
    usage: { prompt: 2, completion: 2, total: 4 },
  });
  expect(appendStep(estimated, unknown).costEstimate?.totalCost).toBe(0.25);
  expect(appendStep(step(usage), step(usage))).not.toHaveProperty('accounting');
  expect(appendStep(step(usage), step(usage))).not.toHaveProperty('costEstimate');
});

it('keeps a count either step left unstated through the sum, each name once', () => {
  const stated = step({ prompt: 1, completion: 2, total: 3 });
  const partial = step({ prompt: 0, completion: 2, total: 2, unstated: ['prompt', 'total'] });

  expect(appendStep(stated, stated).usage).not.toHaveProperty('unstated');
  expect(appendStep(stated, partial).usage.unstated).toEqual(['prompt', 'total']);
  expect(appendStep(partial, partial).usage).toEqual({
    prompt: 0,
    completion: 4,
    total: 4,
    unstated: ['prompt', 'total'],
  });
});
