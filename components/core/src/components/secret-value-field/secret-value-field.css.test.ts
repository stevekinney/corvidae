/**
 * Round two of the design audit: a revealed secret ended in an ellipsis that hid the rest of it,
 * and a bare field stretched across a wide form. Asserted against the stylesheet.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '../../test/css-declarations.test-support.ts';

const stylesheet = new URL('./secret-value-field.css', import.meta.url);

describe('SecretValueField stylesheet', () => {
  test('a revealed value wraps at any character instead of ending in an ellipsis', () => {
    const revealed = declarationsFor(
      stylesheet,
      '.cinder-secret-value-field[data-cinder-revealed] .cinder-secret-value-field__value',
    );
    expect(revealed.get('white-space')).toBe('normal');
    expect(revealed.get('overflow-wrap')).toBe('anywhere');
    expect(revealed.get('text-overflow')).toBe('clip');
  });

  test('a bare field is bounded, not stretched across a wide form', () => {
    expect(declarationsFor(stylesheet, '.cinder-secret-value-field').get('max-inline-size')).toBe(
      '32rem',
    );
  });
});
