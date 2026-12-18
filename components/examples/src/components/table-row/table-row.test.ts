/// <reference lib="dom" />
import { describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Wrapper } =
  await import('@lostgradient/cinder/test/fixtures/table-fixture.svelte');
const { default: InvalidSelectionFixture } =
  await import('@lostgradient/table/test/fixtures/table-row-invalid-selection-fixture.svelte');

const columns = [{ key: 'name', label: 'Name' }];
const rows = [{ id: '1', cells: ['Alice'] }];

describe('TableRow', () => {
  test('renders a semantic <tr> with the cinder row class', () => {
    const { container } = render(Wrapper, { columns, rows });
    const bodyRow = container.querySelector('tbody tr');
    expect(bodyRow).not.toBeNull();
    expect(bodyRow?.classList.contains('cinder-table__row')).toBe(true);
  });

  test('renders its cell children inside the row', () => {
    const { container } = render(Wrapper, { columns, rows });
    const bodyRow = container.querySelector('tbody tr');
    expect(bodyRow?.querySelector('td')?.textContent).toContain('Alice');
  });

  test('selectable body rows render a per-row selection checkbox with an accessible name', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const bodyRow = container.querySelector('tbody tr');
    const checkbox = bodyRow?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.getAttribute('aria-label')).toBe('Select Alice');
  });

  test('selection boxes are Cinder Checkboxes, never the browser default, in the header and the rows', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes.length).toBeGreaterThan(1);
    for (const box of boxes) {
      expect(box.classList.contains('cinder-checkbox')).toBe(true);
      expect(box.classList.contains('cinder-table__selection-checkbox')).toBe(true);
    }
    // The Checkbox forwards a press on its own hit area, so a wrapping label would toggle twice.
    expect(container.querySelector('label.cinder-table__selection-hit')).toBeNull();
  });

  test('a selection-disabled row renders a disabled checkbox cell instead of an active control', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: [{ id: '1', cells: ['Alice'], selectionDisabled: true }],
      selectable: true,
    });
    const bodyRow = container.querySelector('tbody tr');
    const checkbox = bodyRow?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.disabled).toBe(true);
    expect(checkbox?.checked).toBe(false);
    expect(checkbox?.closest('.cinder-table__selection-hit')).toBeNull();
  });

  test('an attached row is marked, and a row without it is not (cinder#1635)', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: [
        { id: '1', cells: ['Alice'] },
        { id: '2', cells: ['Partial data for Alice'], attached: true },
      ],
    });
    const [first, second] = container.querySelectorAll('tbody tr');
    expect(first?.hasAttribute('data-cinder-attached')).toBe(false);
    expect(second?.hasAttribute('data-cinder-attached')).toBe(true);
  });

  test('in a selectable table an attached row needs no selection props and keeps the column with an empty cell (cinder#1635)', () => {
    const { container } = render(Wrapper, {
      columns,
      selectable: true,
      rows: [
        { id: '1', cells: ['Alice'] },
        { id: '2', cells: ['Partial data for Alice'], attached: true },
      ],
    });
    const [first, second] = container.querySelectorAll('tbody tr');
    expect(first?.querySelector('input[type="checkbox"]')?.getAttribute('aria-label')).toBe(
      'Select Alice',
    );
    const selectionCell = second?.querySelector('.cinder-table__cell--selection');
    expect(selectionCell).not.toBeNull();
    expect(selectionCell?.childElementCount).toBe(0);
    expect(second?.querySelectorAll('td')).toHaveLength(first?.querySelectorAll('td').length ?? 0);
  });

  test('throws when a selectable body row supplies only part of the selection-prop trio', () => {
    expect(() => render(InvalidSelectionFixture, { partialTrio: true })).toThrow(/must supply/);
  });

  test('warns when a selectable TableRow renders outside TableHeader or TableBody', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(InvalidSelectionFixture, { noSectionWrapper: true });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/rendered outside TableHeader or TableBody/),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('TableRow selected state (round 4)', () => {
  test('a selected row is marked, so its tint and bar draw, and an unselected row is not', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: [
        { id: '1', cells: ['Alice'] },
        { id: '2', cells: ['Bob'] },
      ],
      selectable: true,
      selectedIds: new Set(['1']),
    });
    const [first, second] = container.querySelectorAll('tbody tr');
    expect(first?.hasAttribute('data-cinder-selected')).toBe(true);
    expect(second?.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('the stylesheet tints and bars a selected row like the current one, and keeps a disabled box a box', async () => {
    const css = await Bun.file(
      new URL('../../../../table/src/components/table/table.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-table__row:is\(\[data-cinder-open\], \[data-cinder-current\], \[data-cinder-selected\]\)\s+> :first-child \{[^}]*box-shadow: inset/s,
    );
    const disabled = css.indexOf('.cinder-checkbox:disabled:not(:checked):not(:indeterminate) {');
    const body = css.slice(disabled, css.indexOf('}', disabled));
    expect(body).toContain('background: var(--cinder-fill-disabled);');
    expect(body).toContain('border-style: solid;');
  });
});
