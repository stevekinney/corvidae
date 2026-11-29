/**
 * Component CSS that blends a status tone with a surface or text token mixes
 * in `oklab`, as the corpus's own status tiers do (`hue-travel.test.ts`).
 * `in oklch` interpolates hue around the wheel from the tone toward the cool
 * h245 neutrals, so a green or amber tone lands on cyan or olive on the way.
 */

import { Glob } from 'bun';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { colorMixCalls } from './status-mix-space.test-support.ts';

const repositoryRoot = join(import.meta.dir, '..', '..', '..', '..');
const SOURCES = new Glob('{components,packages,applications}/*/src/**/*.{css,svelte}');

test('status tones mix with neutrals in oklab', async () => {
  const offenders: string[] = [];
  for await (const path of SOURCES.scan({ cwd: repositoryRoot })) {
    if (/[\\/](?:build|node_modules|\.svelte-kit)[\\/]/.test(path)) continue;
    const source = await Bun.file(join(repositoryRoot, path)).text();
    for (const { call, line } of colorMixCalls(source)) {
      if (
        /in oklch/.test(call) &&
        /--cinder-status-/.test(call) &&
        /--cinder-(?:surface|text)/.test(call)
      ) {
        offenders.push(`${path}:${line}  ${call}`);
      }
    }
  }
  expect(offenders, offenders.join('\n')).toEqual([]);
});
