import { expect, test } from 'bun:test';
import { coldCatalog } from './playground-metadata.ts';

const core = {
  task: 'metadata',
  taskId: '@lostgradient/cinder#metadata',
  command: 'bun generate.ts',
  cache: { status: 'MISS' },
};
const family = { ...core, taskId: '@lostgradient/button#metadata' };

test('batch a complete cold catalog while ignoring transit nodes without commands', () => {
  expect(coldCatalog({ tasks: [core, family, { command: '<NONEXISTENT>' }] })).toBe(true);
  expect(coldCatalog({ tasks: [family] })).toBe(false);
  expect(coldCatalog({ tasks: [core, { ...family, cache: { status: 'HIT' } }] })).toBe(false);
  expect(coldCatalog({ tasks: [{ ...core, cache: { status: 'HIT' } }, family] })).toBe(false);
});

test('unknown plan data never establishes a cold catalog', () => {
  for (const plan of [
    null,
    {},
    { tasks: [] },
    { tasks: [null] },
    { tasks: [core, {}] },
    { tasks: [{ ...core, cache: {} }] },
  ])
    expect(coldCatalog(plan)).toBe(false);
});
