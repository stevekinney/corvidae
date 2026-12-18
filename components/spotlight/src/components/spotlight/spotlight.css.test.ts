/**
 * Round two of the design audit: a badge inside the headline was a speck beside 32px type, with a
 * height fixed by a rem line height that clipped its label at a larger text size. Asserted against
 * the stylesheet.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./spotlight.css', import.meta.url);

describe('Spotlight stylesheet', () => {
  test('a badge in the headline reads at the small body size with a text-relative line height', () => {
    const badge = declarationsFor(stylesheet, '.cinder-spotlight__value .cinder-badge');
    expect(badge.get('font-size')).toBe('var(--cinder-text-sm)');
    expect(badge.get('line-height')).toBe('1.25');
  });

  test('the headline carries no gradient fill', () => {
    const value = declarationsFor(stylesheet, '.cinder-spotlight__value');
    expect(value.get('color')).toBe('var(--cinder-accent-text)');
    expect(value.has('background-image')).toBe(false);
    expect(value.has('background-clip')).toBe(false);
  });
});
