/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Wrapper } =
  await import('@lostgradient/cinder/test/fixtures/table-fixture.svelte');
const { default: EmptyTableCellFixture } =
  await import('@lostgradient/table/test/fixtures/empty-table-cell-fixture.svelte');
const { default: DetailFixture } =
  await import('@lostgradient/table/test/fixtures/table-cell-detail-fixture.svelte');

const columns = [{ key: 'name', label: 'Name' }];
const rows = [{ id: '1', cells: ['Alice'] }];

describe('TableCell', () => {
  test('renders a semantic <td> with the cinder cell class', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cell = container.querySelector('tbody td');
    expect(cell).not.toBeNull();
    expect(cell?.classList.contains('cinder-table__cell')).toBe(true);
  });

  test('renders the provided cell content', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cell = container.querySelector('tbody td');
    expect(cell?.textContent).toContain('Alice');
  });

  test('default alignment is reflected via the data-cinder-align attribute', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cell = container.querySelector('tbody td');
    expect(cell?.getAttribute('data-cinder-align')).toBe('left');
  });

  test('forwards native td attributes (colspan, id, data-*) to the rendered <td>', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      cellProps: { colspan: 2, id: 'cell-1', 'data-testid': 'my-cell' },
    });
    const cell = container.querySelector('tbody td');
    expect(cell?.getAttribute('colspan')).toBe('2');
    expect(cell?.getAttribute('id')).toBe('cell-1');
    expect(cell?.getAttribute('data-testid')).toBe('my-cell');
  });

  test('bespoke align prop controls data-cinder-align and the cinder class is always present', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      cellProps: { align: 'right' },
    });
    const cell = container.querySelector('tbody td');
    expect(cell?.getAttribute('data-cinder-align')).toBe('right');
    expect(cell?.classList.contains('cinder-table__cell')).toBe(true);
  });

  test('component-owned data-cinder-align cannot be clobbered via the rest spread', () => {
    // `{...rest}` is spread BEFORE the explicit data-cinder-align binding, so the
    // component's value (derived from `align`, default 'left') always wins — even
    // though `data-cinder-align` is a raw data-* attribute the type can't exclude.
    const { container } = render(Wrapper, {
      columns,
      rows,
      cellProps: { 'data-cinder-align': 'right' } as never,
    });
    const cell = container.querySelector('tbody td');
    expect(cell?.getAttribute('data-cinder-align')).toBe('left');
  });

  test('rendering with as="th" scopes the header cell to its row', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      cellProps: { as: 'th' },
    });
    const cell = container.querySelector('tbody th');
    expect(cell?.getAttribute('scope')).toBe('row');
    expect(cell?.hasAttribute('data-cinder-weight')).toBe(false);
  });

  test('marks a row header with regular weight when requested', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      cellProps: { as: 'th', weight: 'regular' },
    });
    const cell = container.querySelector('tbody th[scope="row"]');
    expect(cell?.getAttribute('data-cinder-weight')).toBe('regular');
  });
});

describe('TableCell — empty children', () => {
  test('renders an empty <td> without throwing when no children are provided', () => {
    // children is now optional (children?: Snippet) so empty <td> cells used in
    // spanning layouts are a valid, non-throwing state. The optional-chain guard
    // at the render site ({@render children?.()}) ensures undefined children is a
    // safe no-op rather than a runtime throw.
    const { container } = render(EmptyTableCellFixture, {});
    const cell = container.querySelector('tbody td');
    expect(cell).not.toBeNull();
    expect(cell?.classList.contains('cinder-table__cell')).toBe(true);
    expect(cell?.textContent?.trim()).toBe('');
  });
});

describe('TableCell detail', () => {
  test('draws the detail after the cell content, in a span of its own', () => {
    const { container } = render(DetailFixture, {});
    const cell = container.querySelector('tbody td');
    const detail = cell?.querySelector(':scope > .cinder-table__cell-detail');
    expect(detail?.textContent).toBe('lookup-order');
    expect(cell?.lastElementChild).toBe(detail ?? null);
    expect(cell?.textContent?.trim().startsWith('Lookup order')).toBe(true);
  });

  test('draws no detail span when the cell has none', () => {
    const { container } = render(DetailFixture, {});
    const cells = container.querySelectorAll('tbody tr:nth-child(2) td');
    expect(cells[0]?.querySelector('.cinder-table__cell-detail')).toBeNull();
    // No stray whitespace after the content: a cell's text is what was written.
    expect(cells[0]?.textContent).toBe('Issue refund');
  });
});
