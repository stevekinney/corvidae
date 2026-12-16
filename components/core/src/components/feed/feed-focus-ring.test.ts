/**
 * The ring of a focused feed log wraps the whole rounded card, not the square viewport inside it.
 * happy-dom computes no styles from stylesheets, so the rules are pinned against the CSS source.
 */
import { expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = await Bun.file(new URL('./feed.css', import.meta.url)).text();

test('the card carries the focus ring while its viewport has focus', () => {
  const card = declarationsFor(
    css,
    '.cinder-feed-log:has(.cinder-feed-log__viewport:focus-visible)',
  );
  expect(card.get('box-shadow')).toBe('var(--_cinder-focus-ring-shadow)');
  expect(card.get('border-color')).toBe('transparent');
});

test('the viewport draws no ring of its own', () => {
  expect(declarationsFor(css, '.cinder-feed-log__viewport:focus-visible').size).toBe(0);
});
