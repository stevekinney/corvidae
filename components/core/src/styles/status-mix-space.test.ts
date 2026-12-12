/**
 * Component CSS that blends a status tone with a surface or text token mixes
 * in `oklab`, as the corpus's own status tiers do (`hue-travel.slow.test.ts`).
 * `in oklch` interpolates hue around the wheel from the tone toward the cool
 * h245 neutrals, so a green or amber tone lands on cyan or olive on the way.
 */

import { expect, test } from 'bun:test';

import { colorMixCalls } from './status-mix-space.test-support.ts';

test('the scan recognizes a multi-line oklch status mix', () => {
  const [mix] = colorMixCalls(
    'a { background: color-mix(\n  in oklch,\n  var(--cinder-status-success-solid),\n  var(--cinder-surface) 36%\n); }',
  );
  expect(mix?.call).toBe(
    'color-mix( in oklch, var(--cinder-status-success-solid), var(--cinder-surface) 36% )',
  );
});
