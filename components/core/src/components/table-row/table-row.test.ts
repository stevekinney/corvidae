/// <reference lib="dom" />
import { describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Wrapper } = await import('../../test/fixtures/table-fixture.svelte');
const { default: InvalidSelectionFixture } =
  await import('../../test/fixtures/table-row-invalid-selection-fixture.svelte');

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
