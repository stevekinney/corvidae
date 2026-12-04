/**
 * `::before` and `::after` on an `<input>`, `<select>`, or `<textarea>` are not
 * reliably rendered: they are replaced elements, Firefox drops the pseudo
 * element, and DOM-to-image capture loses it. A checkmark or dash drawn that
 * way disappears. Glyphs belong on a sibling indicator element (Checkbox's
 * `.cinder-checkbox-field__indicator`) or in a `background-image`.
 */

import { expect, test } from 'bun:test';

import { PSEUDO_ON_REPLACED } from './no-pseudo-on-replaced-inputs.test-support.ts';

test('the pattern catches the shapes it exists for', () => {
  for (const selector of [
    "input[type='checkbox']:checked::after",
    '.cinder-checkbox:indeterminate::before',
    'label > input::after',
  ]) {
    expect(selector.match(PSEUDO_ON_REPLACED), selector).not.toBeNull();
  }
  for (const selector of [
    '.cinder-checkbox:checked + .cinder-checkbox-field__indicator',
    '.cinder-checkbox-field::after',
    '.cinder-input-group::before',
  ]) {
    expect(selector.match(PSEUDO_ON_REPLACED), selector).toBeNull();
  }
});
