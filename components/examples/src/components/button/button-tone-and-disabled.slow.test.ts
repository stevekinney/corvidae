/**
 * The slow half of `button-tone-and-disabled.test.ts` (COR-1821): it walks every Cinder stylesheet
 * and fails on a selector that re-faces a Button beneath a tone, variant, severity, status or
 * state ancestor. The matcher and its one named exception live in `button-retoning-support.ts`.
 */

import { Glob } from 'bun';
import { readFileSync } from 'node:fs';

import { expect, test } from 'bun:test';

import { cinderSourceDirectories } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

import { retoningSelectors } from '@lostgradient/button/components/button/button-retoning.test-support.ts';

test('no Cinder stylesheet re-tones a Button from a tone, variant or status ancestor', () => {
  const offenders: string[] = [];
  for (const sourceDirectory of cinderSourceDirectories()) {
    for (const file of new Glob('**/*.css').scanSync({ cwd: sourceDirectory })) {
      if (file === 'components/button/button.css') continue;
      offenders.push(
        ...retoningSelectors(file, readFileSync(`${sourceDirectory}/${file}`, 'utf8')),
      );
    }
  }
  expect(offenders).toEqual([]);
});
