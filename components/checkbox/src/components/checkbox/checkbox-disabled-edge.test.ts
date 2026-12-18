/**
 * Loupe round three: an empty disabled checkbox in the dark theme read like an enabled one (a dark
 * fill and a light edge), so a disabled row checkbox looked live until a click failed. The empty
 * disabled box takes a dashed edge, which does not depend on the theme. happy-dom has no layout
 * engine, so the stylesheet is pinned.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./checkbox.css', import.meta.url), 'utf8');

describe('Checkbox disabled edge', () => {
  test('an empty disabled box is dashed, native and indicator alike', () => {
    for (const selector of [
      '.cinder-checkbox:disabled:not(:checked):not(:indeterminate)',
      ".cinder-checkbox[aria-disabled='true']:not(:checked):not(:indeterminate)",
      '.cinder-checkbox--indicator[data-cinder-disabled]:not([data-cinder-checked])',
    ]) {
      expect(declarationsFor(css, selector).get('border-style')).toBe('dashed');
      expect(declarationsFor(css, selector).get('border-color')).toBe(
        'var(--cinder-border-control)',
      );
    }
  });
});
