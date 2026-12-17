import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: DiffLine } = await import('./diff-line.svelte');

describe('DiffLine CSS contract', () => {
  test('modified gutter rules use the info foreground token', async () => {
    const source = await Bun.file(new URL('./diff-line.svelte', import.meta.url)).text();
    const modifiedGutterBlocks =
      source.match(/\.diff-line-modified(?:-final|-original)? \.diff-gutter\s*\{[^}]*\}/g) ?? [];

    // The original view's modified row is the removed side, so it takes the removed red instead.
    expect(modifiedGutterBlocks.length).toBe(3);
    for (const block of modifiedGutterBlocks.filter(
      (candidate) => !candidate.includes('-original'),
    )) {
      expect(block).toContain('color: var(--cinder-status-info-text)');
      expect(block).not.toContain('color: var(--cinder-status-info-background)');
    }
  });

  test('the original view tints every removed row the removed red, modified or not', async () => {
    const source = await Bun.file(new URL('./diff-line.svelte', import.meta.url)).text();
    for (const selector of ['.diff-line-removed-original', '.diff-line-modified-original']) {
      const text = new RegExp(`\\${selector} \\.diff-text \\{[^}]*\\}`).exec(source)?.[0] ?? '';
      expect(text).toContain('background: var(--cinder-status-danger-background)');
    }
  });

  test('the add-comment cell sits at the row start and carries its row tint, so a band spans the full width', async () => {
    const source = await Bun.file(new URL('./diff-line.svelte', import.meta.url)).text();
    const control = /\.diff-annotation-control \{[^}]*\}/.exec(source)?.[0] ?? '';
    expect(control).toContain('order: -1');
    expect(source).toContain('.diff-row:has(> .diff-line-added) > .diff-annotation-control');
    expect(source).toContain('.diff-row:has(> .diff-line-removed) > .diff-annotation-control');
  });

  test('a modified line drawn as a removed row and an added row keeps the red and green tints', async () => {
    const source = await Bun.file(new URL('./diff-line.svelte', import.meta.url)).text();
    // Both rows also carry the modified class, whose blue tint is declared first: without these
    // rules after it, removed and added rows were the same colour.
    expect(source).toContain('.diff-line-modified.diff-line-removed .diff-text {');
    expect(source).toContain('.diff-line-modified.diff-line-added .diff-text {');
    expect(source.indexOf('.diff-line-modified.diff-line-removed .diff-text')).toBeGreaterThan(
      source.indexOf('.diff-line-modified .diff-text {'),
    );
  });

  test('the active change is an edge bar and a tint, not an outline that stops short', async () => {
    const source = await Bun.file(new URL('./diff-line.svelte', import.meta.url)).text();
    const rule = /\.diff-line\[data-selected='true'\] \{[^}]*\}/.exec(source)?.[0] ?? '';
    expect(rule).not.toContain('outline');
    expect(source).toContain(".diff-line[data-selected='true']::before");
  });

  test('modified unified lines render paired removed and added rows', () => {
    const { container, getByRole } = render(DiffLine, {
      diff: {
        type: 'modified',
        oldText: 'old value',
        newText: 'new value',
        wordChanges: [
          { type: 'removed', text: 'old' },
          { type: 'added', text: 'new' },
          { type: 'same', text: ' value' },
        ],
      },
      viewMode: 'unified',
    });

    const rows = Array.from(container.querySelectorAll('.diff-line'));
    const removedRow = rows[0];
    const addedRow = rows[1];
    if (!(removedRow instanceof HTMLElement) || !(addedRow instanceof HTMLElement)) {
      throw new Error('Expected modified unified rows to render as elements.');
    }
    expect(rows).toHaveLength(2);
    expect(removedRow.classList.contains('diff-line-removed')).toBe(true);
    expect(addedRow.classList.contains('diff-line-added')).toBe(true);
    expect(removedRow.querySelector('.diff-gutter')?.textContent).toBe('-');
    expect(addedRow.querySelector('.diff-gutter')?.textContent).toBe('+');
    expect(removedRow.textContent).toContain('old value');
    expect(addedRow.textContent).toContain('new value');
    expect(getByRole('group', { name: 'Removed line: old value' })).toBe(removedRow);
    expect(getByRole('group', { name: 'Added line: new value' })).toBe(addedRow);
    expect(container.innerHTML).not.toContain('word-');
  });

  test('side modes keep non-color gutter symbols for changed rows', () => {
    const modifiedFinal = render(DiffLine, {
      diff: {
        type: 'modified',
        oldText: 'old value',
        newText: 'new value',
        wordChanges: [],
      },
      viewMode: 'final',
    });
    expect(modifiedFinal.container.querySelector('.diff-gutter')?.textContent).toBe('+');
    const modifiedFinalRow = modifiedFinal.container.querySelector('.diff-line');
    if (!(modifiedFinalRow instanceof HTMLElement)) {
      throw new Error('Expected modified final row to render as an element.');
    }
    expect(modifiedFinal.getByRole('group', { name: 'Modified line: new value' })).toBe(
      modifiedFinalRow,
    );

    const modifiedOriginal = render(DiffLine, {
      diff: {
        type: 'modified',
        oldText: 'old value',
        newText: 'new value',
        wordChanges: [],
      },
      viewMode: 'original',
    });
    expect(modifiedOriginal.container.querySelector('.diff-gutter')?.textContent).toBe('-');
    const modifiedOriginalRow = modifiedOriginal.container.querySelector('.diff-line');
    if (!(modifiedOriginalRow instanceof HTMLElement)) {
      throw new Error('Expected modified original row to render as an element.');
    }
    expect(modifiedOriginal.getByRole('group', { name: 'Modified line: old value' })).toBe(
      modifiedOriginalRow,
    );

    const removedOriginal = render(DiffLine, {
      diff: {
        type: 'removed',
        text: 'removed value',
      },
      viewMode: 'original',
    });
    expect(removedOriginal.container.querySelector('.diff-gutter')?.textContent).toBe('-');
    const removedOriginalRow = removedOriginal.container.querySelector('.diff-line');
    if (!(removedOriginalRow instanceof HTMLElement)) {
      throw new Error('Expected removed original row to render as an element.');
    }
    expect(removedOriginal.getByRole('group', { name: 'Removed line: removed value' })).toBe(
      removedOriginalRow,
    );
  });
});

describe('annotation cell at rest', () => {
  test('hides its glyph, not the cell, so the row tint reaches the viewer edge', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./diff-line.svelte', import.meta.url), 'utf8');
    const rule = /\n {2}\.diff-annotation-control \{([^}]*)\}/.exec(source);
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toContain('color: transparent;');
    expect(rule?.[1]).not.toContain('opacity');
    expect(rule?.[1]).toContain('min-inline-size: 1.5rem;');
  });
});
