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

import { expect, test } from 'bun:test';

import { disabledFades } from './disabled-opacity.test-support.ts';

test('the matcher catches the shapes it exists for', () => {
  for (const css of [
    '.a:disabled { opacity: 0.6; }',
    ".a[aria-disabled='true'] .b { opacity: .5; }",
    '.a[data-cinder-disabled] { opacity: var(--cinder-opacity-disabled); }',
    '.a--disabled { opacity: 0.4 }',
    '.a { opacity: var(--cinder-opacity-disabled); }',
  ]) {
    expect(disabledFades(css), css).toHaveLength(1);
  }
});

test('the matcher leaves alone what is not a disabled fade', () => {
  for (const css of [
    '.a:disabled { color: var(--cinder-text-disabled); }',
    '.a:not(:disabled):hover { opacity: 0.9; }',
    ".a:not([aria-disabled='true']) { opacity: 0.8; }",
    '.a[forced-colors] .b:disabled { opacity: 1; }',
    '.a:disabled { opacity: 0; }',
    '@keyframes disabled-pulse { 50% { opacity: 0.3; } }',
    '.a { opacity: 0.55; }',
    ':root { --cinder-opacity-disabled: 0.55; }',
  ]) {
    expect(disabledFades(css), css).toEqual([]);
  }
});
