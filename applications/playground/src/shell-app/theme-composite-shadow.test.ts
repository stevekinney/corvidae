import { expect, test } from 'bun:test';

import { shadowCss } from './theme-composite-values.ts';

const length = (value: number) => ({ value, unit: 'px' });
const layer = {
  color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.5 },
  offsetX: length(1),
  offsetY: length(2),
  blur: length(3),
  spread: length(0),
};

test('a shadow value is drawn layer by layer', () => {
  expect(shadowCss([layer, { ...layer, inset: true }])).toBe(
    '1px 2px 3px 0px color(srgb 0 0 0 / 0.5), inset 1px 2px 3px 0px color(srgb 0 0 0 / 0.5)',
  );
});

test('a shadow with a linked part is not drawn', () => {
  expect(shadowCss([{ ...layer, offsetX: '{fx.a}' }])).toBeNull();
  expect(shadowCss([{ ...layer, offsetX: { value: 1 } }])).toBeNull();
  expect(shadowCss([])).toBeNull();
});
