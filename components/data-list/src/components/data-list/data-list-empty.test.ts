/**
 * An EmptyState inside a DataList is one row's worth of "nothing here": it keeps a shallow, even
 * padding and the list's own block padding steps aside. happy-dom computes no styles from
 * stylesheets, so the rules are pinned against the CSS source.
 */
import { expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = await Bun.file(new URL('./data-list.css', import.meta.url)).text();

test('the list drops its own block padding around an EmptyState', () => {
  const rule = declarationsFor(css, '.cinder-data-list-empty:has(> .cinder-empty-state)');
  expect(rule.get('padding-block')).toBe('0');
});

test('an EmptyState in the list is shallow and even, on a phone too', () => {
  for (const selector of [
    '.cinder-data-list-empty > .cinder-empty-state',
    '.cinder-data-list-empty > .cinder-empty-state[data-cinder-phone]',
  ]) {
    expect(declarationsFor(css, selector).get('padding-block')).toBe('var(--cinder-space-6)');
  }
});
