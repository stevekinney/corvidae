/**
 * Round two of the design audit: a wide list kept its chevron a screen away from its title, and its
 * row focus ring had square corners. Asserted against the stylesheet, since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./job-listing.css', import.meta.url);

describe('JobListing stylesheet', () => {
  test('the list has a readable maximum inline size', () => {
    expect(declarationsFor(stylesheet, '.cinder-job-listing').get('max-inline-size')).toBe('48rem');
  });

  test('the row focus ring is rounded like the other controls', () => {
    const cover = declarationsFor(stylesheet, '.cinder-job-listing__link::after');
    expect(cover.get('border-radius')).toBe('var(--cinder-radius-md)');
  });
});

describe('JobListing header slot', () => {
  test('is inset by the rows own padding so it shares their left edge', () => {
    const intro = declarationsFor(stylesheet, '.cinder-job-listing__intro');
    const item = declarationsFor(stylesheet, '.cinder-job-listing__item');
    expect(intro.get('padding-inline')).toBe('var(--cinder-space-4)');
    expect(intro.get('padding-inline')).toBe(item.get('padding-inline'));
  });
});
