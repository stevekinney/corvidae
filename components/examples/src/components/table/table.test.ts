/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { parse } from 'postcss';
import { tick } from 'svelte';

import {
  declarationsFor,
  stripCinderComponentsLayer,
} from '@lostgradient/component-tooling/test/css.ts';
import { stackDeclarations } from '@lostgradient/table/components/table/table-stack.test-support.ts';
import { lengthToPixels } from '@lostgradient/table/components/table/table.length.ts';
import type { TableScrollContainerProps } from '@lostgradient/table/components/table/table.types.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
const { default: Wrapper } =
  await import('@lostgradient/cinder/test/fixtures/table-fixture.svelte');
const { stubCutLayout } = await import('@lostgradient/foundation/_internal/cut-layout-stub.ts');

// Strip the @layer wrapper: happy-dom does not apply layer-nested rules to
// getComputedStyle or expose them as top-level CSSStyleRules.
const tableCss = stripCinderComponentsLayer(
  await Bun.file(
    new URL('../../../../table/src/components/table/table.css', import.meta.url),
  ).text(),
);

const columns = [
  { key: 'name', label: 'Name', sortable: true },
  { key: 'age', label: 'Age', sortable: true },
  { key: 'role', label: 'Role' },
];
const rows = [
  { id: '1', cells: ['Alice', '30', 'Engineer'] },
  { id: '2', cells: ['Bob', '25', 'Designer'] },
];

function unsafeScrollContainerProps(props: Record<string, unknown>): TableScrollContainerProps {
  return props;
}

test('marks only the current row as current', () => {
  const { container } = render(Wrapper, {
    columns,
    rows: [{ ...rows[0]!, current: true }, rows[1]!],
  });
  const [current, sibling] = container.querySelectorAll('tbody tr');
  expect(current?.getAttribute('aria-current')).toBe('true');
  expect(current?.hasAttribute('data-cinder-current')).toBe(true);
  expect(sibling?.hasAttribute('aria-current')).toBe(false);
  expect(sibling?.hasAttribute('data-cinder-current')).toBe(false);
});

test('open and current rows keep their accent tint on hover', () => {
  const row =
    '.cinder-table .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected])';
  const tint = 'color-mix(in oklch, var(--cinder-accent-solid), transparent 82%)';
  expect(declarationsFor(tableCss, row).get('background')).toBe(tint);
  expect(declarationsFor(tableCss, `${row}:hover`).get('background')).toBe(tint);
});

describe('Table attached rows (cinder#1635)', () => {
  test('a row followed by an attached row draws no divider, and the attached row draws the one under the pair', () => {
    // Every body cell draws the divider; the rule for a row followed by an attached row takes it
    // away. happy-dom cannot resolve the divider's `var()` shorthand, so the test reads which cells
    // each rule selects and what the rule declares.
    const divider = '.cinder-table__cell';
    const noDivider =
      '.cinder-table__body .cinder-table__row:has(+ .cinder-table__row[data-cinder-attached]) > .cinder-table__cell';
    expect(declarationsFor(tableCss, divider).get('border-bottom')).toBe(
      'var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
    expect(declarationsFor(tableCss, noDivider).get('border-bottom')).toBe('0');
    const { container } = render(Wrapper, {
      columns: [{ key: 'name', label: 'Name' }],
      rows: [
        { id: '1', cells: ['Alice'] },
        { id: '2', cells: ['Partial data for Alice'], attached: true },
        { id: '3', cells: ['Bob'] },
        { id: '4', cells: ['Carol'] },
      ],
    });
    const cells = [...container.querySelectorAll('tbody tr > td')];
    expect(cells.map((cell) => cell.matches(divider))).toEqual([true, true, true, true]);
    // Only the row before the attached one loses its divider; the note draws the pair's.
    expect(cells.map((cell) => cell.matches(noDivider))).toEqual([true, false, false, false]);
  });

  test('hovering either row of a pair tints both, and an open or current row lends its tint to its attached row', () => {
    const hover = 'var(--_cinder-table-row-hover)';
    const tint = 'color-mix(in oklch, var(--cinder-accent-solid), transparent 82%)';
    expect(
      declarationsFor(
        tableCss,
        '.cinder-table__body .cinder-table__row:not([data-cinder-open], [data-cinder-current], [data-cinder-selected]):has( + .cinder-table__row[data-cinder-attached]:hover )',
      ).get('background'),
    ).toBe(hover);
    expect(
      declarationsFor(
        tableCss,
        '.cinder-table__body .cinder-table__row:hover:not( [data-cinder-open], [data-cinder-current], [data-cinder-selected] ) + .cinder-table__row[data-cinder-attached]',
      ).get('background'),
    ).toBe(hover);
    const pair =
      '.cinder-table .cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected]) + .cinder-table__row[data-cinder-attached]';
    expect(declarationsFor(tableCss, pair).get('background')).toBe(tint);
    expect(declarationsFor(tableCss, `${pair}:hover`).get('background')).toBe(tint);
  });

  test('the stacked forms drop the divider between a row and its attached row too', () => {
    for (const form of ['control', 'card'] as const) {
      expect(
        stackDeclarations(
          tableCss,
          form,
          ' .cinder-table__body .cinder-table__row:has(+ .cinder-table__row[data-cinder-attached])',
        ).get('border-bottom'),
      ).toBe('0');
    }
  });

  test('the card form, which tints a row on its ::after, tints the pair together too', () => {
    const background = (suffix: string, media?: string) =>
      stackDeclarations(tableCss, 'card', ` .cinder-table__body ${suffix}`, media).get(
        'background',
      );
    expect(
      background(
        '.cinder-table__row:not([data-cinder-open], [data-cinder-current], [data-cinder-selected]):has(+ .cinder-table__row[data-cinder-attached]:hover)::after',
        '(hover: hover)',
      ),
    ).toBe('var(--_cinder-table-row-hover)');
    expect(
      background(
        '.cinder-table__row:hover:not([data-cinder-open], [data-cinder-current], [data-cinder-selected]) + .cinder-table__row[data-cinder-attached]::after',
        '(hover: hover)',
      ),
    ).toBe('var(--_cinder-table-row-hover)');
    expect(
      background(
        '.cinder-table__row:is([data-cinder-open], [data-cinder-current], [data-cinder-selected]) + .cinder-table__row[data-cinder-attached]::after',
      ),
    ).toBe('color-mix(in oklch, var(--cinder-accent-solid), transparent 82%)');
  });
});

describe('Table column visibility', () => {
  test('body cells take visibility from their column, except across a span', () => {
    const { container } = render(Wrapper, {
      columns: [
        { key: 'sm', label: 'Small', hideBelow: 'sm' },
        { key: 'md', label: 'Medium', hideBelow: 'md', showOnly: 'table' },
        { key: 'lg', label: 'Large', hideBelow: 'lg', showOnly: 'stacked' },
        { key: 'default', label: 'Default' },
      ],
      rows: [{ id: '1', cells: ['1', '2', '3', '4'] }],
    });
    const cells = Array.from(container.querySelectorAll('tbody tr > td'));
    expect(cells.map((cell) => cell.getAttribute('data-cinder-hide-below'))).toEqual([
      'sm',
      'md',
      'lg',
      null,
    ]);
    expect(cells.map((cell) => cell.getAttribute('data-cinder-show-only'))).toEqual([
      null,
      'table',
      'stacked',
      null,
    ]);

    const spanning = render(Wrapper, {
      columns: [{ key: 'first', label: 'First', hideBelow: 'sm', showOnly: 'table' }],
      rows: [{ id: '1', cells: ['Spanning value'] }],
      cellProps: { colspan: 2 },
    });
    const span = spanning.container.querySelector('td[colspan="2"]');
    expect(span?.getAttribute('data-cinder-hide-below')).toBeNull();
    expect(span?.getAttribute('data-cinder-show-only')).toBeNull();
  });

  test.each([
    ['sm', '40rem'],
    ['md', '56rem'],
    ['lg', '72rem'],
  ])('hides %s columns below %s of the scroll box', (size, length) => {
    const css = parse(tableCss);
    const query = css.nodes.find(
      (node) =>
        node.type === 'atrule' &&
        node.name === 'container' &&
        node.params === `cinder-table-columns not (min-width: ${length})`,
    );
    expect(
      declarationsFor(
        query?.toString() ?? '',
        `:where(.cinder-table > :is(thead, tbody) > tr > [data-cinder-hide-below='${size}'])`,
      ).get('display'),
    ).toBe('none');
    expect(
      declarationsFor(
        tableCss,
        '.cinder-table-scroll:has(> .cinder-table > .cinder-table__header [data-cinder-hide-below])',
      ).get('container'),
    ).toBe('cinder-table-columns / inline-size');
  });

  test('the card restores its headers and fields and hides table-only cells', () => {
    expect(
      declarationsFor(
        tableCss,
        ":where(.cinder-table > :is(thead, tbody) > tr > [data-cinder-show-only='stacked'])",
      ).get('display'),
    ).toBe('none');
    expect(
      stackDeclarations(
        tableCss,
        'card',
        " > .cinder-table__header > .cinder-table__row > :is([data-cinder-hide-below], [data-cinder-show-only='stacked'])",
      ).get('display'),
    ).toBe('table-cell');
    expect(
      stackDeclarations(tableCss, 'card', ' .cinder-table__body .cinder-table__cell').get(
        'display',
      ),
    ).toBe('flex');
    expect(
      stackDeclarations(
        tableCss,
        'card',
        " > :is(thead, tbody) > tr > [data-cinder-show-only='table']",
      ).get('display'),
    ).toBe('none');
    expect(
      stackDeclarations(
        tableCss,
        'card',
        ' .cinder-table__body .cinder-table__cell[data-cinder-stack-label]::before',
      ).get('content'),
    ).toBe('attr(data-cinder-stack-label)');
  });
});

describe('Table frameless', () => {
  test('frameless marks the table and its scroll wrapper, and is off by default', () => {
    const framed = render(Wrapper, { columns, rows });
    expect(framed.container.querySelector('[data-cinder-frameless]')).toBeNull();
    framed.unmount();
    const bare = render(Wrapper, { columns, rows, frameless: true });
    expect(bare.container.querySelectorAll('[data-cinder-frameless]').length).toBe(2);
  });

  test('a header cell never wraps, so a table that does not fit scrolls sideways', async () => {
    const css = await Bun.file(
      new URL('../../../../table/src/components/table/table.css', import.meta.url),
    ).text();
    const block = css.match(/\.cinder-table__header-cell\s*\{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('white-space: nowrap');
    expect(block).not.toContain('balance');
  });
});

describe('Table semantics', () => {
  test('renders semantic <table>, <thead>, <tbody> elements', () => {
    const { container } = render(Wrapper, { columns, rows });
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelector('thead')).not.toBeNull();
    expect(container.querySelector('tbody')).not.toBeNull();
  });

  test('renders a <caption> when the caption prop is supplied', () => {
    const { container } = render(Wrapper, { columns, rows, caption: 'Team' });
    const caption = container.querySelector('caption');
    expect(caption).not.toBeNull();
    expect(caption?.textContent?.trim()).toBe('Team');
  });

  test('omits whitespace-only captions before rendering or measuring', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      caption: '   ',
      stickyHeader: true,
    });
    const table = container.querySelector('table');
    expect(table?.querySelector('caption')).toBeNull();
    expect(table?.style.getPropertyValue('--cinder-table-caption-height')).toBe('');
  });

  test('renders one row per data row plus a header row', () => {
    const { container } = render(Wrapper, { columns, rows });
    const headerRows = container.querySelectorAll('thead tr');
    const bodyRows = container.querySelectorAll('tbody tr');
    expect(headerRows.length).toBe(1);
    expect(bodyRows.length).toBe(2);
  });

  test('scrollable=false renders the table without a scroll wrapper', () => {
    const { container } = render(Wrapper, { columns, rows, scrollable: false });
    expect(container.querySelector('.cinder-table-scroll')).toBeNull();
  });

  test('scrollable=true wraps the composed table in the public scroll container', () => {
    const { container } = render(Wrapper, { columns, rows, scrollable: true });
    const wrapper = container.querySelector('.cinder-table-scroll');
    const table = container.querySelector('table');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.tagName).toBe('DIV');
    expect(wrapper?.querySelector('table')).toBe(table);
    expect(table?.parentElement).toBe(requiredInstance(wrapper, HTMLElement));
    expect(table?.querySelector('thead')).not.toBeNull();
    expect(table?.querySelector('tbody')).not.toBeNull();
  });

  test('scrollable=true makes the generated scroll wrapper a named focusable region by default', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      caption: 'Contributors',
    });
    const wrapper = requiredInstance(container.querySelector('.cinder-table-scroll'), HTMLElement);
    expect(wrapper?.getAttribute('role')).toBe('region');
    expect(wrapper?.getAttribute('aria-label')).toBe('Contributors table scroll area');
    expect(wrapper?.getAttribute('tabindex')).toBe('0');
    expect(wrapper.tabIndex).toBe(0);
  });

  test('scrollable=true without a caption keeps the wrapper focusable without a duplicate region name', () => {
    const { container } = render(Wrapper, { columns, rows, scrollable: true });
    const wrapper = requiredInstance(container.querySelector('.cinder-table-scroll'), HTMLElement);
    expect(wrapper?.hasAttribute('role')).toBe(false);
    expect(wrapper?.hasAttribute('aria-label')).toBe(false);
    expect(wrapper?.hasAttribute('aria-labelledby')).toBe(false);
    expect(wrapper?.getAttribute('tabindex')).toBe('0');
    expect(wrapper.tabIndex).toBe(0);
  });

  test('the scroll wrapper contains absolutely positioned descendants, so a hidden label in a cell cannot widen the page', () => {
    expect(tableCss).toMatch(/\.cinder-table-scroll\s*\{[^}]*position:\s*relative;/);
  });

  test('scrollContainerProps forwards attributes to the generated scroll wrapper', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      scrollContainerProps: {
        'aria-label': 'Scrollable contributors',
        class: 'custom-table-scroll',
        role: 'group',
        tabindex: -1,
      },
    });
    const wrapper = requiredInstance(container.querySelector('.cinder-table-scroll'), HTMLElement);
    expect(wrapper?.getAttribute('aria-label')).toBe('Scrollable contributors');
    expect(wrapper?.getAttribute('role')).toBe('group');
    expect(wrapper?.classList.contains('cinder-table-scroll')).toBe(true);
    expect(wrapper?.classList.contains('custom-table-scroll')).toBe(true);
    expect(wrapper?.getAttribute('tabindex')).toBe('-1');
    expect(wrapper.tabIndex).toBe(-1);
  });

  test('scrollContainerProps normalizes empty ARIA names before falling back to the caption', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      caption: '  Quarterly revenue  ',
      scrollContainerProps: {
        'aria-label': '   ',
        'aria-labelledby': '',
      },
    });
    const wrapper = container.querySelector('.cinder-table-scroll');
    expect(wrapper?.getAttribute('aria-label')).toBe('Quarterly revenue table scroll area');
    expect(wrapper?.hasAttribute('aria-labelledby')).toBe(false);
  });

  test('scrollContainerProps normalizes empty roles before using the default named-region role', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      caption: 'Contributors',
      scrollContainerProps: {
        role: '  ',
      },
    });
    const wrapper = container.querySelector('.cinder-table-scroll');
    expect(wrapper?.getAttribute('role')).toBe('region');
  });

  test('scrollContainerProps normalizes invalid tabindex values before using the default', () => {
    const { container, rerender } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      scrollContainerProps: unsafeScrollContainerProps({
        tabindex: '  ',
      }),
    });
    const wrapper = () =>
      requiredInstance(container.querySelector('.cinder-table-scroll'), HTMLElement);
    expect(wrapper().getAttribute('tabindex')).toBe('0');
    expect(wrapper().tabIndex).toBe(0);

    rerender({
      columns,
      rows,
      scrollable: true,
      scrollContainerProps: unsafeScrollContainerProps({
        tabindex: 'later',
      }),
    });
    expect(wrapper().getAttribute('tabindex')).toBe('0');
    expect(wrapper().tabIndex).toBe(0);

    rerender({
      columns,
      rows,
      scrollable: true,
      scrollContainerProps: unsafeScrollContainerProps({
        tabindex: ' -1 ',
      }),
    });
    expect(wrapper().getAttribute('tabindex')).toBe('-1');
    expect(wrapper().tabIndex).toBe(-1);
  });

  test('scrollContainerProps honors non-empty aria-labelledby over the default label', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      caption: 'Contributors',
      scrollContainerProps: {
        'aria-labelledby': 'table-scroll-label',
      },
    });
    const wrapper = container.querySelector('.cinder-table-scroll');
    expect(wrapper?.getAttribute('aria-labelledby')).toBe('table-scroll-label');
    expect(wrapper?.hasAttribute('aria-label')).toBe(false);
  });

  test('scrollable=true keeps Table props on the table element', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      caption: 'Scrollable team',
      stickyHeader: true,
    });
    const table = container.querySelector('table');
    expect(table?.getAttribute('data-cinder-sticky-header')).toBe('true');
    expect(table?.querySelector('caption')?.textContent?.trim()).toBe('Scrollable team');
  });

  test('stickyHeader with scrollable lets callers configure the generated sticky scroll container', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: true,
      stickyHeader: true,
      scrollContainerProps: {
        'aria-label': 'Scrollable sticky table',
        style: 'max-block-size: 20rem; overflow-y: auto;',
      },
    });
    const wrapper = requiredInstance(container.querySelector('.cinder-table-scroll'), HTMLElement);
    const table = container.querySelector('table');
    expect(wrapper.getAttribute('aria-label')).toBe('Scrollable sticky table');
    expect(wrapper.getAttribute('style')).toContain('max-block-size: 20rem');
    expect(wrapper.getAttribute('style')).toContain('overflow-y: auto');
    expect(table?.getAttribute('data-cinder-sticky-header')).toBe('true');
    expect(table?.parentElement).toBe(wrapper);
  });

  test('scrollContainerProps are ignored when scrollable=false', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      scrollable: false,
      scrollContainerProps: {
        'aria-label': 'Unused scroll wrapper',
      },
    });
    expect(container.querySelector('.cinder-table-scroll')).toBeNull();
    expect(container.querySelector('table')?.getAttribute('aria-label')).toBeNull();
  });

  test('non-sortable header cells render plain text without an inner button', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cells = Array.from(container.querySelectorAll('thead th'));
    const roleCell = cells[2];
    expect(roleCell?.querySelector('button')).toBeNull();
    expect(roleCell?.getAttribute('aria-sort')).toBeNull();
  });
});

describe('Table sort behavior', () => {
  test('sortable header cells render a button inside the th', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.querySelector('button')).not.toBeNull();
    expect(cells[1]?.querySelector('button')).not.toBeNull();
  });

  test('sortable header cells render a double-chevron SVG indicator', () => {
    const { container } = render(Wrapper, { columns, rows });
    const indicator = container.querySelector('.cinder-table__sort-indicator');
    const chevrons = indicator?.querySelectorAll('svg polyline');
    expect(indicator?.querySelector('svg')).not.toBeNull();
    expect(chevrons?.length).toBe(2);
    // CIN-127: flat ends 6 viewBox units apart (y=5 and y=11), not 4. Round caps
    // at stroke-width 2 eat 1 unit off each side of the gap, so a 4-unit spread
    // left the two marks visually touching at the 12px render size.
    expect(chevrons?.[0]?.getAttribute('points')).toBe('4 5 8 1 12 5');
    expect(chevrons?.[1]?.getAttribute('points')).toBe('4 11 8 15 12 11');
    const upEnd = 5;
    const downEnd = 11;
    const capOverhangPerSide = 1;
    expect(downEnd - upEnd - capOverhangPerSide * 2).toBeGreaterThanOrEqual(4);
  });

  test('sortable header cells default to aria-sort="none"', () => {
    const { container } = render(Wrapper, { columns, rows });
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.getAttribute('aria-sort')).toBe('none');
    expect(cells[1]?.getAttribute('aria-sort')).toBe('none');
  });

  test('aria-sort reflects the bound sort state', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      sort: { column: 'name', direction: 'ascending' },
    });
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.getAttribute('aria-sort')).toBe('ascending');
    expect(cells[1]?.getAttribute('aria-sort')).toBe('none');
  });

  test('clicking a sortable header sets sort to ascending for that column', async () => {
    const { container } = render(Wrapper, { columns, rows });
    const button = requiredInstance(container.querySelector('thead th button'), HTMLButtonElement);
    expect(button).not.toBeNull();
    await fireEvent.click(button);
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.getAttribute('aria-sort')).toBe('ascending');
  });

  test('clicking the same header again toggles to descending', async () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      sort: { column: 'name', direction: 'ascending' },
    });
    const button = requiredInstance(container.querySelector('thead th button'), HTMLButtonElement);
    await fireEvent.click(button);
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.getAttribute('aria-sort')).toBe('descending');
  });

  test('clicking a different sortable header switches column with ascending', async () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      sort: { column: 'name', direction: 'descending' },
    });
    const buttons = Array.from(container.querySelectorAll('thead th button'));
    await fireEvent.click(requiredInstance(buttons[1], HTMLButtonElement));
    const cells = Array.from(container.querySelectorAll('thead th'));
    expect(cells[0]?.getAttribute('aria-sort')).toBe('none');
    expect(cells[1]?.getAttribute('aria-sort')).toBe('ascending');
  });
});

describe('Table fit', () => {
  test('fit marks the table, and a table leaves it off by default', () => {
    const fitted = render(Wrapper, { columns, rows, fit: true });
    expect(fitted.container.querySelector('table')?.getAttribute('data-cinder-fit')).toBe('true');
    const ordinary = render(Wrapper, { columns, rows });
    expect(ordinary.container.querySelector('table')?.hasAttribute('data-cinder-fit')).toBe(false);
  });

  test('a fitted table drops the scroll box minimum that sizes an ordinary table to its content', () => {
    expect(tableCss).toMatch(
      /\.cinder-table-scroll > \.cinder-table\s*\{[^}]*min-inline-size:\s*max-content;/,
    );
    expect(tableCss).toMatch(
      /\.cinder-table-scroll > \.cinder-table\[data-cinder-fit\]\s*\{[^}]*min-inline-size:\s*0;/,
    );
    expect(tableCss).toMatch(
      /\.cinder-table\[data-cinder-fit\] \.cinder-table__cell-text\s*\{[^}]*max-inline-size:\s*100%;/,
    );
  });
});

describe('Table sticky header', () => {
  test('stickyHeader=true sets the data attribute on the table', () => {
    const { container } = render(Wrapper, { columns, rows, stickyHeader: true });
    expect(container.querySelector('table')?.hasAttribute('data-cinder-sticky-header')).toBe(true);
  });

  test('stickyHeader=false omits the data attribute', () => {
    const { container } = render(Wrapper, { columns, rows });
    expect(container.querySelector('table')?.hasAttribute('data-cinder-sticky-header')).toBe(false);
  });

  test('stickyHeader=true with caption renders a native <caption> inside the table (not a hoisted div)', () => {
    const { container } = render(Wrapper, { columns, rows, stickyHeader: true, caption: 'Sticky' });
    // A real <caption> is the accessible name source; the sticky case must NOT
    // downgrade to an external aria-labelledby'd div (lost table-caption semantics).
    const caption = container.querySelector('caption');
    expect(caption).not.toBeNull();
    expect(caption?.textContent?.trim()).toBe('Sticky');
    // The caption lives in the table subtree.
    expect(caption?.closest('table')).not.toBeNull();
    // No hoisted div, no external label.
    expect(container.querySelector('.cinder-table__caption--hoisted')).toBeNull();
    expect(container.querySelector('table')?.hasAttribute('aria-labelledby')).toBe(false);
  });

  test('stickyHeader=false with caption renders the same native <caption> (one code path)', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      stickyHeader: false,
      caption: 'Native',
    });
    expect(container.querySelector('caption')?.textContent?.trim()).toBe('Native');
    expect(container.querySelector('.cinder-table__caption--hoisted')).toBeNull();
    expect(container.querySelector('table')?.hasAttribute('aria-labelledby')).toBe(false);
  });

  test('stickyHeader=true without caption renders no caption at all', () => {
    const { container } = render(Wrapper, { columns, rows, stickyHeader: true });
    expect(container.querySelector('.cinder-table__caption--hoisted')).toBeNull();
    expect(container.querySelector('caption')).toBeNull();
  });
});

// A wrapped, multi-line caption is taller than `1lh`, so the prior hard-coded
// sticky offset (`calc(space-3 + space-2 + 1lh)`) would let the pinned header
// overlap the caption's lower lines. The fix measures the caption's real
// border-box height with a ResizeObserver and feeds it to the sticky `top` via
// the `--cinder-table-caption-height` custom property. happy-dom has no layout
// engine, so the visual non-overlap is a Playwright concern — here we verify the
// measurement WIRING (observer entry → custom property), which is the part that
// regresses in JS. The hard-coded-to-variable swap in the CSS is asserted below.
describe('Table sticky-header caption measurement', () => {
  /** Captures the ResizeObserver callback the table registers so the test can
   *  drive it with a synthetic entry carrying a known border-box height. */
  class CapturingResizeObserver implements ResizeObserver {
    static lastCallback: ResizeObserverCallback | null = null;
    static lastObserver: CapturingResizeObserver | null = null;
    readonly observed: Element[] = [];
    constructor(callback: ResizeObserverCallback) {
      CapturingResizeObserver.lastCallback = callback;
      CapturingResizeObserver.lastObserver = this;
    }
    observe(target: Element): void {
      this.observed.push(target);
    }
    unobserve(): void {}
    disconnect(): void {}
  }

  async function withResizeObserver(run: () => void | Promise<void>): Promise<void> {
    const original = globalThis.ResizeObserver;
    CapturingResizeObserver.lastCallback = null;
    CapturingResizeObserver.lastObserver = null;
    globalThis.ResizeObserver = CapturingResizeObserver;
    try {
      await run();
    } finally {
      globalThis.ResizeObserver = original;
    }
  }

  test('writes the measured caption border-box height into --cinder-table-caption-height', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Wrapper, {
        columns,
        rows,
        stickyHeader: true,
        caption: 'A caption long enough to wrap onto several lines in a narrow table',
      });
      // Let the attachment's $effect run so the observer is constructed and the
      // <caption> is observed.
      await tick();
      const table = requiredInstance(container.querySelector('table'), HTMLTableElement);
      const caption = requiredInstance(container.querySelector('caption'), HTMLTableCaptionElement);

      // The attachment observed the real <caption> element.
      expect(CapturingResizeObserver.lastObserver?.observed).toContain(caption);
      // Before any measurement the custom property reads 0px (the CSS fallback).
      expect(table.style.getPropertyValue('--cinder-table-caption-height')).toBe('0px');

      // Drive the observer with a synthetic two-line caption height.
      const entry = {
        target: caption,
        borderBoxSize: [{ blockSize: 60, inlineSize: 200 }],
        contentRect: { height: 60 },
      } as unknown as ResizeObserverEntry;
      CapturingResizeObserver.lastCallback?.([entry], CapturingResizeObserver.lastObserver!);
      // The callback updates the captionHeight $state; flush so the style: binding
      // writes the new custom-property value to the DOM.
      await tick();

      expect(table.style.getPropertyValue('--cinder-table-caption-height')).toBe('60px');
    });
  });

  test('falls back to contentRect.height when borderBoxSize is unavailable', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Wrapper, {
        columns,
        rows,
        stickyHeader: true,
        caption: 'Wraps',
      });
      await tick();
      const table = requiredInstance(container.querySelector('table'), HTMLTableElement);
      const caption = requiredInstance(container.querySelector('caption'), HTMLTableCaptionElement);

      const entry = {
        target: caption,
        borderBoxSize: [],
        contentRect: { height: 42 },
      } as unknown as ResizeObserverEntry;
      CapturingResizeObserver.lastCallback?.([entry], CapturingResizeObserver.lastObserver!);
      await tick();

      expect(table.style.getPropertyValue('--cinder-table-caption-height')).toBe('42px');
    });
  });

  test('a caption-less table does not emit the custom property', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Wrapper, { columns, rows, stickyHeader: true });
      await tick();
      const table = requiredInstance(container.querySelector('table'), HTMLTableElement);
      // No caption → the `caption ? ... : undefined` guard omits the property.
      expect(table.style.getPropertyValue('--cinder-table-caption-height')).toBe('');
    });
  });

  test('a non-sticky captioned table does not observe the caption (no wasted observer)', async () => {
    // captionHeight is only consumed by the sticky-header offset, so the
    // observer is gated on `stickyHeader`. A common non-sticky captioned table
    // must not run a ResizeObserver.
    await withResizeObserver(async () => {
      render(Wrapper, { columns, rows, stickyHeader: false, caption: 'Plain caption' });
      await tick();
      // The `enabled: () => stickyHeader` gate skips the caption. The scroll box watches itself for
      // the fade, but nothing watches the caption.
      const observed = Array.from(CapturingResizeObserver.lastObserver?.observed ?? []);
      expect(observed.some((element) => element.tagName === 'CAPTION')).toBe(false);
    });
  });
});

describe('Table density', () => {
  test('density defaults to "comfortable" and sets data-cinder-density', () => {
    const { container } = render(Wrapper, { columns, rows });
    const table = container.querySelector('table');
    expect(table?.getAttribute('data-cinder-density')).toBe('comfortable');
  });

  test('density="condensed" sets data-cinder-density="condensed"', () => {
    const { container } = render(Wrapper, { columns, rows, density: 'condensed' });
    expect(container.querySelector('table')?.getAttribute('data-cinder-density')).toBe('condensed');
  });

  test('density="spacious" sets data-cinder-density="spacious"', () => {
    const { container } = render(Wrapper, { columns, rows, density: 'spacious' });
    expect(container.querySelector('table')?.getAttribute('data-cinder-density')).toBe('spacious');
  });
});

describe('Table verticalAlign (cinder#1633)', () => {
  test('is middle by default and writes nothing, so a default table renders as before', () => {
    const { container } = render(Wrapper, { columns, rows });
    expect(container.querySelector('table')?.hasAttribute('data-cinder-vertical-align')).toBe(
      false,
    );
    expect(container.querySelector('tbody td')?.hasAttribute('data-cinder-vertical-align')).toBe(
      false,
    );
  });

  test('verticalAlign="top" marks the table, and a cell can set its own value', () => {
    const top = render(Wrapper, { columns, rows, verticalAlign: 'top' });
    expect(top.container.querySelector('table')?.getAttribute('data-cinder-vertical-align')).toBe(
      'top',
    );
    cleanup();
    const override = render(Wrapper, {
      columns,
      rows,
      verticalAlign: 'top',
      cellProps: { verticalAlign: 'middle' },
    });
    expect(
      override.container.querySelector('tbody td')?.getAttribute('data-cinder-vertical-align'),
    ).toBe('middle');
  });

  test('a top table aligns its body cells to the top, after the selection and fit-control cells centre theirs, and a cell overrides it', () => {
    const rules: { selector: string; value: string }[] = [];
    parse(tableCss).walkRules((rule) => {
      rule.walkDecls('vertical-align', (declaration) => {
        for (const selector of rule.selectors) rules.push({ selector, value: declaration.value });
      });
    });
    const at = (selector: string) => rules.findIndex((rule) => rule.selector === selector);
    const tableTop = at(".cinder-table[data-cinder-vertical-align='top'] .cinder-table__cell");
    const cellTop = at(".cinder-table .cinder-table__cell[data-cinder-vertical-align='top']");
    const cellMiddle = at(".cinder-table .cinder-table__cell[data-cinder-vertical-align='middle']");
    expect(rules[tableTop]?.value).toBe('top');
    expect(rules[cellTop]?.value).toBe('top');
    expect(rules[cellMiddle]?.value).toBe('middle');
    // Equal specificity (0,3,0): source order decides, so a cell's `middle` beats the table's `top`.
    expect(cellMiddle).toBeGreaterThan(tableTop);
    for (const selector of [
      '.cinder-table[data-cinder-selectable] .cinder-table__cell--selection',
      ".cinder-table__cell[data-cinder-controls='fit']",
    ]) {
      expect(at(selector)).toBeGreaterThanOrEqual(0);
      expect(at(selector)).toBeLessThan(tableTop);
    }
  });
});

describe('Table selection — structure', () => {
  test('selectable=true adds data-cinder-selectable to the table element', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    expect(container.querySelector('table')?.hasAttribute('data-cinder-selectable')).toBe(true);
  });

  test('selectable=false omits data-cinder-selectable', () => {
    const { container } = render(Wrapper, { columns, rows });
    expect(container.querySelector('table')?.hasAttribute('data-cinder-selectable')).toBe(false);
  });

  test('header row has a leading <th> with the select-all checkbox', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const headerCells = Array.from(container.querySelectorAll('thead tr th'));
    // First cell is the selection <th>; it contains a checkbox
    expect(headerCells[0]?.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  test('each body row has a leading <td> containing a checkbox', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    for (const row of bodyRows) {
      const firstCell = row.querySelector('td');
      expect(firstCell?.querySelector('input[type="checkbox"]')).not.toBeNull();
    }
  });

  test('column count is equal across header and body rows when selectable', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const headerCellCount = container.querySelectorAll('thead tr th').length;
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    for (const row of bodyRows) {
      const cellCount = row.querySelectorAll('th, td').length;
      expect(cellCount).toBe(headerCellCount);
    }
  });

  test('selectable header requires controlled select-all state', () => {
    expect(() =>
      render(Wrapper, {
        columns,
        rows,
        selectable: true,
        includeHeaderSelectionState: false,
      }),
    ).toThrow(/`allSelected`, `someSelected`, and `onSelectAll` are required/);
  });

  test('selectable header requires a select-all handler', () => {
    expect(() =>
      render(Wrapper, {
        columns,
        rows,
        selectable: true,
        includeHeaderSelectionHandler: false,
      }),
    ).toThrow(/`allSelected`, `someSelected`, and `onSelectAll` are required/);
  });

  test('selectable header throws when multiple header rows would duplicate select-all controls', () => {
    expect(() =>
      render(Wrapper, {
        columns,
        rows,
        selectable: true,
        renderSecondHeaderRow: true,
      }),
    ).toThrow(/supports exactly one TableRow inside TableHeader/);
  });
});

describe('Table selection — row checkbox behavior', () => {
  test('body row checkbox is unchecked when the row is not selected', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set<string>(),
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = requiredInstance(
      bodyRows[0]?.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(checkbox?.checked).toBe(false);
  });

  test('body row checkbox is checked when the row is selected', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1']),
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = requiredInstance(
      bodyRows[0]?.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(checkbox?.checked).toBe(true);
  });

  test('clicking a body checkbox fires onSelectedIds with the row added', async () => {
    let received: Set<string> | undefined;
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set<string>(),
      onSelectedIds: (next: Set<string>) => {
        received = next;
      },
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = requiredInstance(
      bodyRows[0]?.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    await fireEvent.click(checkbox);
    expect(received?.has('1')).toBe(true);
  });

  test('clicking a checked body checkbox fires onSelectedIds with the row removed', async () => {
    let received: Set<string> | undefined;
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1']),
      onSelectedIds: (next: Set<string>) => {
        received = next;
      },
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = requiredInstance(
      bodyRows[0]?.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    await fireEvent.click(checkbox);
    expect(received?.has('1')).toBe(false);
  });

  test('body rows do not carry aria-selected (plain table, not grid)', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1']),
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    // aria-selected is not valid on <tr> in a plain <table> (only in grid/treegrid)
    for (const row of bodyRows) {
      expect(row.hasAttribute('aria-selected')).toBe(false);
    }
  });
});

describe('Table selection — select-all checkbox', () => {
  test('select-all checkbox has the correct aria-label', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: true });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(selectAll?.getAttribute('aria-label')).toBe('Select all rows');
  });

  test('select-all checkbox is unchecked when no rows are selected', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set<string>(),
    });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(selectAll?.checked).toBe(false);
  });

  test('select-all checkbox is checked when all rows are selected', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1', '2']),
    });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(selectAll?.checked).toBe(true);
  });

  test('select-all checkbox is indeterminate when some rows are selected', () => {
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1']),
    });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    // indeterminate is a DOM property, not an attribute — checked via the property
    expect(selectAll?.indeterminate).toBe(true);
  });

  test('clicking select-all fires onSelectedIds with all rows', async () => {
    let received: Set<string> | undefined;
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set<string>(),
      onSelectedIds: (next: Set<string>) => {
        received = next;
      },
    });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    await fireEvent.click(selectAll);
    expect(received?.has('1')).toBe(true);
    expect(received?.has('2')).toBe(true);
  });

  test('clicking select-all when all selected fires onSelectedIds with empty set', async () => {
    let received: Set<string> | undefined;
    const { container } = render(Wrapper, {
      columns,
      rows,
      selectable: true,
      selectedIds: new Set(['1', '2']),
      onSelectedIds: (next: Set<string>) => {
        received = next;
      },
    });
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    await fireEvent.click(selectAll);
    expect(received?.size).toBe(0);
  });
});

describe('Table selection — selectionDisabled rows', () => {
  const rowsWithDisabled = [
    { id: '1', cells: ['Alice', '30', 'Engineer'] },
    { id: '2', cells: ['Bob', '25', 'Designer'], selectionDisabled: true as const },
  ];

  test('selectionDisabled row renders a leading <td> with a disabled checkbox', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    // Row 1 (index 0): active checkbox
    expect(bodyRows[0]?.querySelector('td input[type="checkbox"]')).not.toBeNull();
    // Row 2 (index 1): disabled checkbox
    const disabledRow = bodyRows[1];
    const firstCell = disabledRow?.querySelector('td');
    const checkbox = firstCell?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox).not.toBeNull();
    expect(checkbox?.disabled).toBe(true);
  });

  test('selectionDisabled row checkbox carries an accessible name on the input', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = bodyRows[1]?.querySelector('td input[type="checkbox"]');
    expect(checkbox?.getAttribute('aria-label')).toBe('Selection not allowed for this row');
  });

  test('selectionDisabled row has no aria-selected attribute', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    expect(bodyRows[1]?.hasAttribute('aria-selected')).toBe(false);
  });

  test('selectionDisabled row checkbox has the disabled attribute', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = bodyRows[1]?.querySelector('td input[type="checkbox"]');
    expect(checkbox?.hasAttribute('disabled')).toBe(true);
  });

  test('clicking the selectionDisabled checkbox does not fire onSelectedIds', async () => {
    const onSelectedIdsSpy = mock((_nextSelectedIds: Set<string>) => {});
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
      onSelectedIds: onSelectedIdsSpy,
    });
    const bodyRows = Array.from(container.querySelectorAll('tbody tr'));
    const checkbox = requiredInstance(
      bodyRows[1]?.querySelector('td input[type="checkbox"]'),
      HTMLInputElement,
    );
    await fireEvent.click(checkbox);
    expect(onSelectedIdsSpy).not.toHaveBeenCalled();
  });

  test('selectionDisabled rows are excluded from select-all calculation', () => {
    const { container } = render(Wrapper, {
      columns,
      rows: rowsWithDisabled,
      selectable: true,
      // Only the selectable row (id='1') is selected
      selectedIds: new Set(['1']),
    });
    // allSelected should be true (only id='1' is selectable and it's selected)
    const selectAll = requiredInstance(
      container.querySelector('thead tr input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(selectAll?.checked).toBe(true);
    expect(selectAll?.indeterminate).toBe(false);
  });
});

describe('Table selection — non-selectable table', () => {
  test('non-selectable table renders without a leading selection column', () => {
    const { container } = render(Wrapper, { columns, rows, selectable: false });
    const headerCellCount = container.querySelectorAll('thead tr th').length;
    expect(headerCellCount).toBe(columns.length);
  });
});

describe('CSS rule assertions — sort indicator and focus ring', () => {
  function findRule(sheet: CSSStyleSheet, selector: string): CSSStyleRule | undefined {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSStyleRule && rule.selectorText === selector) {
          return rule;
        }
      }
    } catch {
      // cross-origin or inaccessible sheet
    }
    return undefined;
  }

  function findRuleContaining(
    sheet: CSSStyleSheet,
    ...selectorParts: string[]
  ): CSSStyleRule | undefined {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        if (
          rule instanceof CSSStyleRule &&
          selectorParts.every((selectorPart) => rule.selectorText.includes(selectorPart))
        ) {
          return rule;
        }
      }
    } catch {
      // cross-origin or inaccessible sheet
    }
    return undefined;
  }

  function injectTableCssAndFind(selector: string): CSSStyleRule | undefined {
    const style = document.createElement('style');
    style.textContent = tableCss;
    document.head.appendChild(style);
    let rule: CSSStyleRule | undefined;
    try {
      rule = findRule(style.sheet as CSSStyleSheet, selector);
    } finally {
      document.head.removeChild(style);
    }
    return rule;
  }

  function injectTableCssAndFindContaining(...selectorParts: string[]): CSSStyleRule | undefined {
    const style = document.createElement('style');
    style.textContent = tableCss;
    document.head.appendChild(style);
    let rule: CSSStyleRule | undefined;
    try {
      rule = findRuleContaining(style.sheet as CSSStyleSheet, ...selectorParts);
    } finally {
      document.head.removeChild(style);
    }
    return rule;
  }

  test('the unsorted indicator uses the header foreground with a subtle default', () => {
    const rule = injectTableCssAndFind('.cinder-table__sort-indicator');
    expect(rule?.style.color).toBe(
      'var(--cinder-table-header-foreground, var(--cinder-text-subtle))',
    );
  });

  test('the active sort indicator follows the sorted header foreground', () => {
    const rule = injectTableCssAndFindContaining(
      ".cinder-table__sort-indicator[data-cinder-direction='ascending']",
      ".cinder-table__sort-indicator[data-cinder-direction='descending']",
    );
    expect(rule?.style.color).toBe(
      'var(--cinder-table-header-sorted-foreground, var(--cinder-text-default))',
    );
  });

  test('a sorted column shows one chevron: the direction, with the other half of the glyph gone', () => {
    // A 0.4 opacity on the idle half read the same as the unsorted double chevron at 16px, so the
    // sorted direction was a 4px difference nobody saw.
    const rule = injectTableCssAndFindContaining(
      ".cinder-table__sort-indicator[data-cinder-direction='ascending'] .cinder-table__sort-chevron-down",
      ".cinder-table__sort-indicator[data-cinder-direction='descending'] .cinder-table__sort-chevron-up",
    );
    expect(rule?.style.opacity).toBe('0');
  });

  test('.cinder-table__sort-button declares position: relative', () => {
    const rule = injectTableCssAndFind('.cinder-table__sort-button');
    expect(rule?.style.position).toBe('relative');
  });

  test('scroll wrapper owns horizontal overflow without changing table semantics', () => {
    const wrapperRule = injectTableCssAndFind('.cinder-table-scroll');
    // The scroll wrapper owns horizontal overflow and the frame; the table inside it grows to
    // its intrinsic width and draws no border of its own.
    const tableRule = injectTableCssAndFind('.cinder-table-scroll > .cinder-table');
    expect(wrapperRule?.style.overflowX).toBe('auto');
    expect(wrapperRule?.style.borderRadius).toBe('var(--cinder-radius-surface)');
    // Its width is its container's, never its table's (2026-11-28 review).
    expect(wrapperRule?.style.contain).toBe('inline-size');
    // max-content (COR-2311): a table that does not fit scrolls sideways instead of crushing columns.
    expect(tableRule?.style.minInlineSize).toBe('max-content');
    const headerRule = injectTableCssAndFind('.cinder-table__header-cell');
    expect(headerRule?.style.whiteSpace).toBe('nowrap');
  });

  test('scroll wrapper focus-visible state declares a visible focus ring', () => {
    const rule = injectTableCssAndFind('.cinder-table-scroll:focus-visible');
    expect(rule?.style.outlineColor).toBe('transparent');
    expect(rule?.style.outlineStyle).toBe('solid');
    expect(rule?.style.outlineWidth).toBe('var(--cinder-ring-width)');
    expect(rule?.style.boxShadow).toBe('var(--_cinder-focus-ring-shadow)');
  });

  test('scroll wrapper focus-visible forced-colors fallback uses system colors', () => {
    expect(tableCss).toContain('@media (forced-colors: active)');
    expect(tableCss).toContain('.cinder-table-scroll:focus-visible');
    expect(tableCss).toContain('outline: var(--cinder-ring-width) solid ButtonText');
    expect(tableCss).toContain('outline-offset: 3px');
    expect(tableCss).toContain('box-shadow: none');
  });

  test('sticky header offsets its top by the measured caption height only when a caption is present', () => {
    // The native <caption> renders above the table border box; the sticky thead
    // must pin below it (not over it). The offset is scoped with :has(caption) so
    // a caption-less sticky table keeps top: 0. The offset is the caption's
    // MEASURED border-box height (--cinder-table-caption-height, set by a
    // ResizeObserver in table.svelte), not a hard-coded `1lh` — so a wrapped,
    // multi-line caption no longer overlaps the pinned header.
    //
    // Assert against the raw source: happy-dom's CSSOM drops a `top` whose value
    // is a var() (it serializes to ""), so style.top is unreadable here even
    // though the declaration is valid in real browsers. The presence of the rule
    // confirms the :has(caption) selector parsed; the source check confirms the
    // measured-height variable is the value.
    const rule = injectTableCssAndFind(
      '.cinder-table[data-cinder-sticky-header]:has(caption) .cinder-table__header',
    );
    expect(rule).not.toBeNull();
    expect(tableCss).toContain(
      '.cinder-table[data-cinder-sticky-header]:has(caption) .cinder-table__header',
    );
    expect(tableCss).toContain('top: var(--cinder-table-caption-height, 0px)');
    // Guard against a regression to the line-height assumption: the sticky-offset
    // declaration must not resolve to a `1lh`-based calc. (The explanatory CSS
    // comment may still mention `1lh` in prose, so match the declaration, not a
    // bare substring.)
    expect(tableCss).not.toContain(
      'top: calc(var(--cinder-space-3) + var(--cinder-space-2) + 1lh)',
    );
  });

  test('right-aligned sortable headers justify the sort button content to the end', () => {
    const rule = injectTableCssAndFind(
      ".cinder-table__header-cell[data-cinder-align='right'] .cinder-table__sort-button",
    );
    expect(rule?.style.justifyContent).toBe('flex-end');
  });

  test('center-aligned sortable headers center the sort button content', () => {
    const rule = injectTableCssAndFind(
      ".cinder-table__header-cell[data-cinder-align='center'] .cinder-table__sort-button",
    );
    expect(rule?.style.justifyContent).toBe('center');
  });

  test('.cinder-table__sort-button:focus-visible declares z-index: 2', () => {
    const rule = injectTableCssAndFind('.cinder-table__sort-button:focus-visible');
    expect(rule?.style.zIndex).toBe('2');
  });
});

describe('Table data display', () => {
  // happy-dom has no layout engine, so a rendered width cannot be measured.
  // These tests assert the contract that produces the layout instead: the
  // markup that marks a cell, and the CSS the table ships for that marker.
  const longValue = 'storage/'.concat('segment-'.repeat(250)); // about 2,000 characters
  let restoreLayout: () => void = () => {};
  beforeEach(() => {
    restoreLayout = stubCutLayout(true);
  });
  afterEach(() => restoreLayout());

  test('a truncating cell whose value is not cut has no tab stop and no tooltip', async () => {
    restoreLayout();
    restoreLayout = stubCutLayout(false);
    const { default: ColumnsFixture } =
      await import('@lostgradient/table/test/fixtures/table-columns-fixture.svelte');
    const { container } = render(ColumnsFixture, { values: ['short', 'brief'] });
    const texts = Array.from(container.querySelectorAll<HTMLElement>('.cinder-table__cell-text'));
    expect(texts).toHaveLength(2);
    expect(texts.every((element) => !element.hasAttribute('tabindex'))).toBe(true);
    await fireEvent.focus(texts[0] as HTMLElement);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  test('converts table lengths relative to the document and cell font sizes', () => {
    const element = document.createElement('div');
    document.body.append(element);
    document.documentElement.style.fontSize = '20px';
    element.style.fontSize = '12px';
    expect(lengthToPixels('0', element)).toBe(0);
    expect(lengthToPixels('2px', element)).toBe(2);
    expect(lengthToPixels('2rem', element)).toBe(40);
    expect(lengthToPixels('2em', element)).toBe(24);
    expect(lengthToPixels('2vw', element)).toBeUndefined();
    element.remove();
    document.documentElement.style.removeProperty('font-size');
  });

  function ruleBody(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(tableCss);
    return match?.[1] ?? '';
  }

  test('a 2,000 px value in a truncating column does not widen the table', async () => {
    const { default: ColumnsFixture } =
      await import('@lostgradient/table/test/fixtures/table-columns-fixture.svelte');
    const { container } = render(ColumnsFixture, { values: [longValue, 'short'] });
    expect(longValue.length).toBeGreaterThan(1900);

    const cells = Array.from(container.querySelectorAll('td[data-cinder-truncate]'));
    expect(cells).toHaveLength(2);
    const text = requiredInstance(cells[0]?.querySelector('.cinder-table__cell-text'), HTMLElement);
    // The full text is in the DOM and in a tooltip a focus opens, so nothing is lost when it is clipped.
    expect(text.hasAttribute('title')).toBe(false);
    await waitFor(() => expect(text.getAttribute('tabindex')).toBe('0'));
    expect(text.textContent?.trim()).toBe(longValue);
    await fireEvent.focus(text);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longValue),
    );
    // The tooltip's panel is not part of the cell, so the cell's text is not read twice.
    expect(cells[0]?.textContent?.trim()).toBe(longValue);

    // The CSS contract that keeps the column from growing with its content.
    const rule = ruleBody('.cinder-table__cell-text');
    expect(rule).toMatch(/max-inline-size:\s*var\(--_cinder-table-truncate-size\)/);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/display:\s*block/);
    expect(ruleBody('.cinder-table')).toMatch(/--_cinder-table-truncate-size:\s*28rem/);
  });

  // COR-2808: both clips reach past their boxes, so the touch reach Cinder draws outside a link or
  // a button in a cut cell is not cut with them. The text never paints past its box, which its
  // ellipsis ends. The span is a line high and ends at its content, so its margin is the larger
  // (the reach beyond a 13px icon); the cell holds the reach in its padding, so 10px is enough.
  test('the cut text and the fit cell clip with a margin, so a control keeps its touch reach', () => {
    const span = declarationsFor(tableCss, '.cinder-table__cell-text');
    expect(span.get('overflow')).toBe('clip');
    expect(span.get('overflow-clip-margin')).toBe('16px');
    expect(span.get('text-overflow')).toBe('ellipsis');
    expect(span.get('white-space')).toBe('nowrap');
    expect(span.get('display')).toBe('block');
    expect(span.get('min-inline-size')).toBe('0');
    expect(span.get('max-inline-size')).toBe('var(--_cinder-table-truncate-size)');
    expect([...span.values()]).not.toContain('hidden');

    const cell = declarationsFor(tableCss, '.cinder-table[data-cinder-fit] .cinder-table__cell');
    expect(cell.get('overflow')).toBe('clip');
    expect(cell.get('overflow-clip-margin')).toBe('10px');
    expect(cell.has('overflow-wrap')).toBe(false);
    expect(
      declarationsFor(
        tableCss,
        '.cinder-table[data-cinder-fit] :is(.cinder-table__cell, .cinder-table__header-cell)',
      ).get('overflow-wrap'),
    ).toBe('break-word');
  });

  test('an explicit title on a truncating cell wins over the rendered text', async () => {
    const { default: ColumnsFixture } =
      await import('@lostgradient/table/test/fixtures/table-columns-fixture.svelte');
    const { container } = render(ColumnsFixture, { values: ['one', 'two'], explicitTitles: true });
    const texts = Array.from(container.querySelectorAll<HTMLElement>('.cinder-table__cell-text'));
    await fireEvent.focus(texts[1] as HTMLElement);
    await waitFor(() => {
      const tooltip = document.getElementById(texts[1]?.getAttribute('aria-describedby') ?? '');
      expect(tooltip?.textContent?.trim()).toBe('Key 2');
    });
    // No native title on the text or the cell, so the full text is announced once.
    expect(texts.every((element) => !element.hasAttribute('title'))).toBe(true);
    expect(container.querySelector('td[data-cinder-truncate]')?.getAttribute('title')).toBeNull();
  });

  test('a truncating cell wrapping a link is one tab stop: the link opens the full text', async () => {
    const { default: Fixture } =
      await import('@lostgradient/table/components/table/table-cell-link.fixture.svelte');
    const { container } = render(Fixture, { value: longValue });
    const text = container.querySelector('.cinder-table__cell-text') as HTMLElement;
    const link = text.querySelector('a') as HTMLElement;
    expect(link).not.toBeNull();
    expect(text.hasAttribute('tabindex')).toBe(false);
    await waitFor(() => expect(link.hasAttribute('aria-describedby')).toBe(true));
    await fireEvent.focus(link);
    await waitFor(() => {
      const tooltip = document.getElementById(link.getAttribute('aria-describedby') ?? '');
      expect(tooltip?.textContent?.trim()).toBe(longValue);
    });
  });

  test('controls in one table column share one width', async () => {
    const { default: ColumnsFixture } =
      await import('@lostgradient/table/test/fixtures/table-columns-fixture.svelte');
    const { container } = render(ColumnsFixture, { values: ['a', 'b', 'c'] });

    // Every cell in the column is marked, and the control is its direct child.
    const cells = Array.from(container.querySelectorAll('td[data-cinder-controls]'));
    expect(cells).toHaveLength(3);
    for (const cell of cells) expect(cell.firstElementChild?.tagName).toBe('INPUT');

    // The controls differ in content length, so only the rule can make them equal.
    const widths = Array.from(container.querySelectorAll('input')).map(
      (input) => input.value.length,
    );
    expect(new Set(widths).size).toBe(3);

    const fill = ruleBody('.cinder-table__cell[data-cinder-controls] > *');
    expect(fill).toMatch(/inline-size:\s*100%/);
    expect(fill).toMatch(/max-inline-size:\s*100%/);
    expect(ruleBody('.cinder-table__cell[data-cinder-controls]')).toMatch(
      /min-inline-size:\s*var\(--_cinder-table-controls-size\)/,
    );
  });

  test('a stacked card sets its controls to 44px so a select is as tall as its row (row 40a)', () => {
    // COR-2771: the stacked forms are a container query, not a script-set attribute.
    expect(
      stackDeclarations(
        tableCss,
        'control',
        ' .cinder-table__body .cinder-table__cell[data-cinder-controls] :is(.cinder-select, .cinder-input, .cinder-button)',
      ).get('min-block-size'),
    ).toBe('2.75rem');
  });

  test('the table is framed with a quiet header and a caption kept for screen readers', () => {
    const frame = ruleBody('.cinder-table');
    // The GroupedList's surface (2026-11-28 review): the raised fill, no border, its radius.
    expect(frame).toMatch(/border:\s*0;/);
    expect(frame).toMatch(/border-radius:\s*var\(--cinder-radius-surface\)/);
    expect(frame).toMatch(/--_cinder-table-fill:\s*var\(--cinder-surface-raised\)/);
    expect(frame).toMatch(/border-collapse:\s*separate/);
    // The header sits on the table's own fill instead of a filled bar (table-fill.test.ts).
    expect(ruleBody('.cinder-table__header')).toMatch(/background:\s*var\(--_cinder-table-fill\)/);
    expect(ruleBody('.cinder-table__header')).not.toContain('surface-inset');

    // The caption is clipped to a zero-height box, not removed from the tree.
    const caption = ruleBody('.cinder-table__caption');
    expect(caption).toMatch(/block-size:\s*0/);
    expect(caption).toMatch(/overflow:\s*hidden/);
    expect(caption).not.toMatch(/display:\s*none/);
    expect(caption).not.toMatch(/visibility:\s*hidden/);
  });

  test('a captioned table still exposes its caption to assistive technology', async () => {
    const { default: ColumnsFixture } =
      await import('@lostgradient/table/test/fixtures/table-columns-fixture.svelte');
    const { container } = render(ColumnsFixture, { values: ['a'] });
    expect(container.querySelector('caption.cinder-table__caption')?.textContent?.trim()).toBe(
      'Stored values',
    );
  });
});
