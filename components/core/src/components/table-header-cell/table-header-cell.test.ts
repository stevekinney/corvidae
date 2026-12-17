/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/table-header-cell-fixture.svelte');

describe('TableHeaderCell', () => {
  test('reserves sortable header space for adjacent actions', () => {
    const componentCss = readFileSync(new URL('./table-header-cell.css', import.meta.url), 'utf8');
    const tableCss = readFileSync(new URL('../table/table.css', import.meta.url), 'utf8');
    const sortButtonRule = tableCss.split('.cinder-table__sort-button {')[1]?.split('}')[0];

    expect(componentCss).toMatch(/\.cinder-table__header-content\s*\{[\s\S]*display:\s*flex;/);
    expect(componentCss).toMatch(/\.cinder-table__header-actions\s*\{[\s\S]*flex:\s*0\s+0\s+auto;/);
    expect(sortButtonRule).toContain('flex: 1 1 auto;');
    expect(sortButtonRule).toContain('min-width: 0;');
  });

  // COR-2769: `sizing` reaches the header cell as an attribute only when it is set.
  test.each(['content', 'fill'] as const)('sizing="%s" marks the header cell', (sizing) => {
    const { container } = render(Fixture, { headerCellProps: { sizing } });
    expect(container.querySelector('th')?.getAttribute('data-cinder-sizing')).toBe(sizing);
  });

  test.each(['sm', 'md', 'lg'] as const)('hideBelow="%s" marks the header', (hideBelow) => {
    const { container } = render(Fixture, { headerCellProps: { hideBelow } });
    expect(container.querySelector('th')?.getAttribute('data-cinder-hide-below')).toBe(hideBelow);
  });

  test.each(['table', 'stacked'] as const)('showOnly="%s" marks the header', (showOnly) => {
    const { container } = render(Fixture, { headerCellProps: { showOnly } });
    expect(container.querySelector('th')?.getAttribute('data-cinder-show-only')).toBe(showOnly);
  });

  test('omits both visibility attributes by default and on spanning headers', () => {
    const ordinary = render(Fixture, {});
    const spanning = render(Fixture, {
      headerCellProps: { colspan: 2, hideBelow: 'md', showOnly: 'table' },
    });
    for (const { container } of [ordinary, spanning]) {
      expect(container.querySelector('th')?.getAttribute('data-cinder-hide-below')).toBeNull();
      expect(container.querySelector('th')?.getAttribute('data-cinder-show-only')).toBeNull();
    }
  });

  // COR-2771: the label is required, so an untyped caller that leaves it out fails at once.
  test('a header cell without a label throws', () => {
    expect(() =>
      render(Fixture, { headerCellProps: { label: undefined as unknown as string } }),
    ).toThrow('Table.HeaderCell requires a label');
  });

  test('a header cell carries its label for the stacked cells under it', () => {
    const { container } = render(Fixture, {});
    expect(container.querySelector('th')?.getAttribute('data-cinder-label')).toBe('Commits');
    expect(container.querySelector('tbody td')?.getAttribute('data-cinder-stack-label')).toBe(
      'Commits',
    );
  });

  test('a header cell without sizing carries no sizing attribute', () => {
    const { container } = render(Fixture, {});
    expect(container.querySelector('th')?.hasAttribute('data-cinder-sizing')).toBe(false);
  });

  test('align defaults to left', () => {
    const { container } = render(Fixture, {});
    expect(container.querySelector('th')?.getAttribute('data-cinder-align')).toBe('left');
  });

  test('a header with no align takes the alignment its column cells declare', async () => {
    const { flushSync } = await import('svelte');
    const { container } = render(Fixture, { cellAlign: 'right' });
    flushSync();
    expect(container.querySelector('th')?.getAttribute('data-cinder-align')).toBe('right');
  });

  test('an explicit header align wins over its column cells', async () => {
    const { flushSync } = await import('svelte');
    const { container } = render(Fixture, { cellAlign: 'right', align: 'left' });
    flushSync();
    expect(container.querySelector('th')?.getAttribute('data-cinder-align')).toBe('left');
  });

  test('align="right" reflects on the header cell', () => {
    const { container } = render(Fixture, { align: 'right' });
    expect(container.querySelector('th')?.getAttribute('data-cinder-align')).toBe('right');
  });

  test('align="right" reflects on sortable header cells', () => {
    const { container } = render(Fixture, { align: 'right', sortable: true });
    const headerCell = container.querySelector('th');
    expect(headerCell?.getAttribute('data-cinder-align')).toBe('right');
    expect(headerCell?.querySelector('.cinder-table__sort-button')).not.toBeNull();
  });

  test('keeps non-sortable center and right headers aligned with their cells', () => {
    const componentCss = readFileSync(new URL('./table-header-cell.css', import.meta.url), 'utf8');
    expect(componentCss).toMatch(
      /data-cinder-align='center'[^}]*header-content[\s\S]*justify-content:\s*center/,
    );
    expect(componentCss).toMatch(
      /data-cinder-align='right'[^}]*header-content[\s\S]*justify-content:\s*flex-end/,
    );
  });

  test('forwards native th attributes (colspan, id, data-*) to the rendered <th>', () => {
    const { container } = render(Fixture, {
      headerCellProps: { colspan: 2, id: 'header-1', 'data-testid': 'my-header' },
    });
    const headerCell = container.querySelector('th');
    expect(headerCell?.getAttribute('colspan')).toBe('2');
    expect(headerCell?.getAttribute('id')).toBe('header-1');
    expect(headerCell?.getAttribute('data-testid')).toBe('my-header');
  });

  test('component-computed aria-sort cannot be clobbered by rest spread', () => {
    // aria-sort is a derived value computed from table context — it is placed AFTER
    // the {...rest} spread on the <th>, so the component's value always wins.
    const { container } = render(Fixture, {
      sortable: true,
      // `aria-sort` is Omit-ted from the prop type (component-owned), so the props
      // object is cast to inject it the way an untyped JS consumer could.
      headerCellProps: {
        // Attempt to override the computed aria-sort via rest
        'aria-sort': 'descending',
      } as never,
    });
    const headerCell = container.querySelector('th');
    // aria-sort is computed from table context (no sort active → 'none' for a sortable col).
    // The component's explicit binding comes after the spread, so it cannot be overridden.
    expect(headerCell?.getAttribute('aria-sort')).toBe('none');
    // The cinder class must always be present.
    expect(headerCell?.classList.contains('cinder-table__header-cell')).toBe(true);
  });

  // Round 4: a sorted column at a scroll edge had its caret under the fade.
  test('sorting a column scrolls its header into view, clear of the scroll fade', async () => {
    const { fireEvent } = await import('@testing-library/svelte');
    const calls: unknown[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) {
      calls.push([this.tagName, options]);
    } as typeof HTMLElement.prototype.scrollIntoView;
    try {
      const { container } = render(Fixture, { sortable: true });
      await fireEvent.click(container.querySelector('button.cinder-table__sort-button')!);
      expect(calls).toEqual([['TH', { inline: 'nearest', block: 'nearest' }]]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
    const tableCss = readFileSync(new URL('../table/table.css', import.meta.url), 'utf8');
    expect(tableCss).toContain('scroll-margin-inline: var(--cinder-space-4);');
  });
});
