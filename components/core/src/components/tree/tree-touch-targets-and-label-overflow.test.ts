import { setupHappyDom } from '@lostgradient/testing';
/// <reference lib="dom" />

import { describe, expect, test } from 'bun:test';
import { treeItem, treeItemsSnippet } from './tree-test-helpers.ts';

setupHappyDom();
const { render } = await import('@testing-library/svelte');
const { default: Tree } = await import('./tree.svelte');

describe('Tree touch targets and label overflow', () => {
  const LONG_LABEL =
    'Quarterly financial reports and supporting appendices for the audit committee';

  test('each item row carries the touch-target row class', () => {
    const { container } = render(Tree, {
      props: {
        'aria-label': 'T',
        children: treeItemsSnippet([{ id: 'a', label: 'Alpha' }]),
      },
    });
    const item = treeItem(container, 'Alpha');
    expect(item?.querySelector('.cinder-tree-item__row')).not.toBeNull();
  });

  test('the visible label carries the overflow/truncation class', () => {
    const { container } = render(Tree, {
      props: {
        'aria-label': 'T',
        children: treeItemsSnippet([{ id: 'a', label: LONG_LABEL }]),
      },
    });
    const item = treeItem(container, LONG_LABEL);
    const label = item?.querySelector<HTMLElement>('.cinder-tree-item__label');
    expect(label).not.toBeNull();
    // Visible label is aria-hidden so the truncated text is never announced.
    expect(label?.getAttribute('aria-hidden')).toBe('true');
  });

  test('the full label text remains available to assistive tech regardless of visual truncation', () => {
    const { container } = render(Tree, {
      props: {
        'aria-label': 'T',
        children: treeItemsSnippet([{ id: 'a', label: LONG_LABEL }]),
      },
    });
    // The visually-hidden label span (which labels the treeitem) holds the
    // complete, untruncated text.
    const srLabel = [...container.querySelectorAll<HTMLElement>('.cinder-sr-only')].find(
      (element) => element.textContent === LONG_LABEL,
    );
    expect(srLabel).not.toBeUndefined();
    const item = treeItem(container, LONG_LABEL);
    expect(item?.getAttribute('aria-labelledby')).toBe(srLabel?.id);
  });
});

describe('Tree row controls', () => {
  test('a checkbox carries the row label as its name, though it is hidden from the tree', () => {
    const { container } = render(Tree, {
      props: {
        'aria-label': 'T',
        selectionMode: 'multiple',
        checkboxSelection: true,
        children: treeItemsSnippet([{ id: 'a', label: 'Alpha' }]),
      },
    });
    const item = treeItem(container, 'Alpha');
    const checkbox = item?.querySelector<HTMLInputElement>('.cinder-tree-item__checkbox');
    const labelId = checkbox?.getAttribute('aria-labelledby') ?? '';
    expect(labelId).not.toBe('');
    expect(container.querySelector(`[id="${labelId}"]`)?.textContent).toContain('Alpha');
  });

  test('the disclosure button is 24px square and a selectable row shows the pointer', async () => {
    const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-tree-item__disclosure,'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('inline-size: 1.5rem');
    expect(body).toContain('block-size: 1.5rem');
    expect(css).toMatch(
      /\[data-cinder-disabled\]\) > \.cinder-tree-item__row \{\s*cursor: pointer/,
    );
  });
});
