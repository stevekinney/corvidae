import { expect, it } from 'bun:test';

import { appendStep, type StoredRunResult } from './contract';

const step = (usage: StoredRunResult['usage']) =>
  ({ steps: [], parts: [], usage }) as unknown as StoredRunResult;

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
