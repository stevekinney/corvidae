/**
 * COR-2303: a disabled Cinder component is repainted with colour tokens, never faded with
 * `opacity`.
 *
 * An opacity fade composites the whole element through the surface behind it, so the disabled text
 * colour (chosen to clear 4.5:1 on its own) lands near 2:1 and a screen of disabled controls, the
 * offline state, reads as broken rather than unavailable. The fix is per property: the text takes
 * `--cinder-text-disabled`, a surface takes `--cinder-surface-inset` or `--cinder-fill-disabled`,
 * and a graphic with no text takes a `filter`.
 *
 * This reads every stylesheet under `src` and fails on a fractional `opacity` declaration in a
 * rule whose selector names a disabled state, and on any use of the `--cinder-opacity-disabled`
 * token as a value. `opacity: 0` and `opacity: 1` are not fades (an entry state and a forced-colors
 * restore), and a selector that mentions disabled only inside `:not()` is an enabled-state rule.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Glob } from 'bun';
import { expect, test } from 'bun:test';

import { cinderSourceDirectories } from './cinder-source.test-support.ts';
import { disabledFades } from './disabled-opacity.test-support.ts';

// Cinder's stylesheets are spread over this workspace and Cinder's own `src`.
const sourceDirectories = [join(import.meta.dir, '..'), ...cinderSourceDirectories()];
const STYLESHEETS = new Glob('**/*.css');

test('no Cinder stylesheet fades a disabled state with opacity', () => {
  const offenders: string[] = [];
  for (const sourceDirectory of sourceDirectories) {
    for (const path of STYLESHEETS.scanSync({ cwd: sourceDirectory })) {
      for (const offender of disabledFades(readFileSync(join(sourceDirectory, path), 'utf8'))) {
        offenders.push(`${path}  ${offender}`);
      }
    }
  }
  expect(
    offenders,
    'A disabled state takes colour tokens (--cinder-text-disabled, --cinder-surface-inset, ' +
      '--cinder-fill-disabled) or a filter, never an opacity fade.',
  ).toEqual([]);
});
