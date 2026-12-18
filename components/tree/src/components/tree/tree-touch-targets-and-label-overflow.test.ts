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

describe('Tree rows share one full-width highlight and a truncated label carries its words', () => {
  test('depth is padding inside each row, so a nested row fills the tree width', async () => {
    const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
    const children = css.slice(css.indexOf('.cinder-tree-item__children {'));
    expect(children.slice(0, children.indexOf('}'))).toContain('padding-inline-start: 0');
    expect(css).toContain('var(--_cinder-tree-depth, 0)');
    const { container } = render(Tree, {
      props: {
        'aria-label': 'T',
        children: treeItemsSnippet([
          { id: 'a', label: 'Alpha', branch: true, children: [{ id: 'b', label: 'Beta' }] },
        ]),
        expandedIds: ['a'],
      },
    });
    const rows = [...container.querySelectorAll<HTMLElement>('.cinder-tree-item__row')];
    expect(rows.map((row) => row.style.getPropertyValue('--_cinder-tree-depth'))).toEqual([
      '0',
      '1',
    ]);
  });

  test('the virtualized focus marker only draws while the tree holds focus', async () => {
    const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
    expect(css).toContain('.cinder-tree:focus-within .cinder-tree-item[data-cinder-focused]');
    expect(css).not.toMatch(/^\s*\.cinder-tree-item\[data-cinder-focused\] > /m);
  });
});

describe('Tree disclosure chevron answers a pointer', () => {
  test('it has a hover and a pressed fill', async () => {
    const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
    expect(css).toMatch(
      /@media \(hover: hover\) \{\s*\.cinder-tree-item__disclosure:hover \{\s*background: var\(--cinder-surface-hover\)/,
    );
    expect(css).toMatch(
      /\.cinder-tree-item__disclosure:active \{\s*background: var\(--cinder-surface-pressed\)/,
    );
  });
});
