import { expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import { createEnvelope } from './theme-envelope.ts';
import { buildProposal, inStepOrder, stepOf } from './theme-scale-presets.ts';

test('a scale review lists its steps in number order, one row each', () => {
  const { rows } = buildProposal({
    envelope: createEnvelope('order', 'Order', cinderThemeBase()),
    draftRevision: 0,
    context: { colorMode: 'light', motion: 'default' },
    scope: 'shared',
    scale: 'spacing',
    factor: 1.25,
  });
  const steps = inStepOrder(rows).map((row) => stepOf(row)!);
  expect(steps).toHaveLength(rows.length);
  expect(steps).toEqual(steps.toSorted((first, second) => first - second));
});

test('a step number reads a half step, and a size word has none', () => {
  expect(stepOf({ cssProperty: '--cinder-space-1-5' })).toBe(1.5);
  expect(stepOf({ cssProperty: '--cinder-space-12' })).toBe(12);
  expect(stepOf({ cssProperty: '--cinder-radius-large' })).toBeUndefined();
});
