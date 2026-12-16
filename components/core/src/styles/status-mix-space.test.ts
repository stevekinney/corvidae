/**
 * Component CSS that blends a status tone with a surface or text token mixes
 * in `oklab`, as the corpus's own status tiers do (`hue-travel.slow.test.ts`).
 * `in oklch` interpolates hue around the wheel from the tone toward the cool
 * h245 neutrals, so a green or amber tone lands on cyan or olive on the way.
 */

import { Glob } from 'bun';
import { join } from 'node:path';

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

const packages = join(import.meta.dir, '..', '..', '..');

test('a tone mixed with a neutral in the component sources keeps its hue (oklab)', async () => {
  const offenders: string[] = [];
  for await (const path of new Glob('{core,chat,editor}/src/**/*.{css,svelte}').scan({
    cwd: packages,
  })) {
    if (/node_modules|\.test\./.test(path)) continue;
    const source = await Bun.file(join(packages, path)).text();
    for (const { call, line } of colorMixCalls(source)) {
      // Mixing with `transparent` carries no hue of its own; any other ground is a near-neutral
      // whose blue hue an oklch mix drags the tone toward (a 12% green tint rendered blue).
      if (
        /in oklch/.test(call) &&
        !/transparent/.test(call) &&
        /--cinder-status-|--_cinder-chip-brand-color/.test(call) &&
        /--cinder-(?:surface|text|border)/.test(call)
      ) {
        offenders.push(`${path}:${line}  ${call}`);
      }
    }
  }
  expect(offenders, offenders.join('\n')).toEqual([]);
});
