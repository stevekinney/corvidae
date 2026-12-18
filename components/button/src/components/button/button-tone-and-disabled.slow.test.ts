/**
 * The slow half of `button-tone-and-disabled.test.ts` (COR-1821): it walks every Cinder stylesheet
 * and fails on a selector that re-faces a Button beneath a tone, variant, severity, status or
 * state ancestor. The matcher and its one named exception live in `button-retoning-support.ts`.
 */

import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'bun:test';

import { retoningSelectors } from './button-retoning.test-support.ts';

const sourceDirectory = fileURLToPath(new URL('../../../../core/src', import.meta.url));

function loadCss(path: string): string {
  return readFileSync(`${sourceDirectory}/${path}`, 'utf8');
}

test('no Cinder stylesheet re-tones a Button from a tone, variant or status ancestor', () => {
  const offenders: string[] = [];
  const files = new Glob('**/*.css').scanSync({ cwd: sourceDirectory });
  for (const file of files) {
    if (file === 'components/button/button.css') continue;
    offenders.push(...retoningSelectors(file, loadCss(file)));
  }
  expect(offenders).toEqual([]);
});
