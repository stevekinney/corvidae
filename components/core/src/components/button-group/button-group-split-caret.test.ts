/**
 * The chevron of a split button's dropdown trigger is drawn at a readable size and full strength,
 * not at the 0.75em, 65% size a Dropdown uses beside its own label. happy-dom has no layout, so
 * this pins the CSS rule.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./button-group.css', import.meta.url), 'utf8');

test('a split button chevron is 1rem at full strength', () => {
  const caret = declarationsFor(
    css,
    '.cinder-button-group .cinder-dropdown-trigger .cinder-dropdown-trigger__caret',
  );
  expect(caret.get('inline-size')).toBe('1rem');
  expect(caret.get('block-size')).toBe('1rem');
  expect(caret.get('opacity')).toBe('1');
});
