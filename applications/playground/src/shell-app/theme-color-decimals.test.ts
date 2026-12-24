import { expect, test } from 'bun:test';

import { compositeOver } from './theme-color-model.ts';

test('a composited color is written with at most four decimals', () => {
  const text = compositeOver(
    { colorSpace: 'srgb', components: [1 / 3, 2 / 3, 1 / 7], alpha: 1 / 3 },
    { colorSpace: 'srgb', components: [1 / 9, 1 / 11, 1 / 13] },
  );
  expect(text).not.toMatch(/\.\d{5}/);
});
