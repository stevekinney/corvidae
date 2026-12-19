import { expect, test } from 'bun:test';

import { fixtureRendererRoot } from './fixture-renderer.ts';

test('chooses the fixture renderer present in each archived revision', () => {
  const current = 'components/examples/browser/fixture-support';
  expect(fixtureRendererRoot(new Set([`${current}/Dockerfile`]), current)).toBe(current);
  expect(fixtureRendererRoot(new Set(['testing/browser-fixtures/Dockerfile']), current)).toBe(
    'testing/browser-fixtures',
  );
  expect(() => fixtureRendererRoot(new Set(), current)).toThrow();
});
