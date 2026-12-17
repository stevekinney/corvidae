/// <reference lib="dom" />
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { createRawSnippet, flushSync } from 'svelte';
import type { SkeletonProps } from './skeleton.types.ts';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Skeleton } = await import('./skeleton.svelte');
const { default: StatusPlaceHarness } = await import('./skeleton-status-place-harness.test.svelte');

const skeletonCss = await Bun.file(new URL('./skeleton.css', import.meta.url)).text();

describe('Skeleton', () => {
  test('renders a named table loading status and decorative bars in the real cells', () => {
    const props = {
      variant: 'table',
      label: 'Loading namespaces',
      columns: [
        { label: 'Namespace', align: 'start' },
        { label: 'Runs', align: 'end' },
      ],
      selectable: true,
      rows: 2,
    } satisfies SkeletonProps;
    // @ts-expect-error Column alignment is logical start or end.
    void (['center'] satisfies NonNullable<SkeletonProps['columns']>[number]['align'][]);
    // @ts-expect-error A column requires its label as text.
    void ([{ align: 'end' }] satisfies NonNullable<SkeletonProps['columns']>);
    // @ts-expect-error Selection is enabled with a boolean.
    void ('single' satisfies SkeletonProps['selectable']);

    const { container, getByRole } = render(Skeleton, { props });
    const status = getByRole('status', { name: props.label });
    expect(status.querySelector('.cinder-table')).not.toBeNull();
    expect(
      Array.from(status.querySelectorAll('thead [data-cinder-label]'), (cell) =>
        cell.textContent?.trim(),
      ),
    ).toEqual(['Namespace', 'Runs']);
    expect(
      status.querySelector('thead [data-cinder-label="Runs"]')?.getAttribute('data-cinder-align'),
    ).toBe('right');
    expect(status.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(
      status.querySelectorAll('tbody td > .cinder-skeleton-table-line > [aria-hidden="true"]'),
    ).toHaveLength(4);
    expect(container.querySelector('.cinder-table-scroll')?.hasAttribute('inert')).toBe(true);
    expect(status.querySelectorAll('tbody .cinder-table__cell--selection')).toHaveLength(2);
  });

  test.each([
    [0, 1],
    [21, 20],
  ])('clamps table rows from %s to %s', (rows, expected) => {
    const { container } = render(Skeleton, {
      props: { variant: 'table', columns: [{ label: 'Namespace' }], rows },
    });
    expect(container.querySelectorAll('tbody tr')).toHaveLength(expected);
    expect(container.querySelector('.cinder-table__cell--selection')).toBeNull();
  });

  test('renders without errors', () => {
    const { container } = render(Skeleton);
    expect(container.querySelector('.cinder-skeleton')).not.toBeNull();
  });

  test('has root class cinder-skeleton', () => {
    const { container } = render(Skeleton);
    const element = container.querySelector('.cinder-skeleton');
    expect(element).not.toBeNull();
    expect(element?.classList.contains('cinder-skeleton')).toBe(true);
  });

  test('applies class prop alongside root class', () => {
    const { container } = render(Skeleton, { props: { class: 'my-custom-class' } });
    const element = container.querySelector('.cinder-skeleton');
    expect(element).not.toBeNull();
    expect(element?.classList.contains('cinder-skeleton')).toBe(true);
    expect(element?.classList.contains('my-custom-class')).toBe(true);
  });

  test('applies width style when width prop is provided', () => {
    const { container } = render(Skeleton, { props: { width: '200px' } });
    const element = container.querySelector('.cinder-skeleton');
    expect(element).not.toBeNull();
    expect(element?.getAttribute('style')).toContain('width: 200px');
  });

  test('applies height style when height prop is provided', () => {
    const { container } = render(Skeleton, { props: { height: '20px' } });
    const element = container.querySelector('.cinder-skeleton');
    expect(element).not.toBeNull();
    expect(element?.getAttribute('style')).toContain('height: 20px');
  });

  test('a hold sizes the bar with hidden and inert content', () => {
    const holds = createRawSnippet(() => ({
      render: () => '<button type="button">Check the activity</button>',
    }));
    const { container } = render(Skeleton, { props: { holds } });
    const bar = container.querySelector<HTMLElement>('.cinder-skeleton[data-cinder-holds]');
    const content = bar?.querySelector('.cinder-skeleton-held-content');
    expect(content?.textContent).toBe('Check the activity');
    expect(content?.getAttribute('aria-hidden')).toBe('true');
    expect(content?.hasAttribute('inert')).toBe(true);
    expect(bar?.style.height).toBe('');
    const sizing = declarationsFor(skeletonCss, '.cinder-skeleton[data-cinder-holds]');
    expect(sizing.get('height')).toBe('auto');
    expect(sizing.get('width')).toBe('fit-content');
    expect(sizing.get('max-inline-size')).toBe('100%');
    expect(declarationsFor(skeletonCss, '.cinder-skeleton-held-content').get('visibility')).toBe(
      'hidden',
    );
  });

  test('explicit dimensions still style the bar when it holds content', () => {
    const holds = createRawSnippet(() => ({ render: () => '<span>Activity</span>' }));
    const { container } = render(Skeleton, {
      props: { holds, width: '200px', height: '20px' },
    });
    const bar = container.querySelector<HTMLElement>('.cinder-skeleton[data-cinder-holds]');
    expect(bar?.style.width).toBe('200px');
    expect(bar?.style.height).toBe('20px');
  });

  test('applies border-radius style when radius prop is provided', () => {
    const { container } = render(Skeleton, { props: { radius: '8px' } });
    const element = container.querySelector('.cinder-skeleton');
    expect(element).not.toBeNull();
    expect(element?.getAttribute('style')).toContain('border-radius: 8px');
  });

  test('no console errors on render', () => {
    const originalError = console.error;
    const errors: unknown[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      render(Skeleton);
      expect(errors).toHaveLength(0);
    } finally {
      console.error = originalError;
    }
  });

  test('shimmer halves the fill alpha instead of a lightness lift or an srgb white mix', () => {
    // The fill is a step of the border ink, which is white in dark mode, so a lightness lift
    // would not show there; half the alpha shows in both schemes.
    expect(skeletonCss).toMatch(
      /oklch\(from var\(--cinder-skeleton-background\) l c h \/ calc\(alpha \* 0\.5\)\)\s+50%/,
    );
    expect(skeletonCss).not.toContain('calc(l + ');
    expect(skeletonCss).not.toContain('color-mix(in srgb');
    expect(skeletonCss).not.toContain('white 40%');
  });

  test('reduced motion falls back to the skeleton background token', () => {
    const reducedMotionBlock = skeletonCss.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.cinder-skeleton\s*\{[\s\S]*?\}\s*\}/,
    )?.[0];

    expect(reducedMotionBlock).toContain('animation: none');
    expect(reducedMotionBlock).toContain('background: var(--cinder-skeleton-background);');
  });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Skeleton lines and variant', () => {
  test('custom placeholders own their gap and built-in groups keep the spacing token', () => {
    expect(
      declarationsFor(skeletonCss, ".cinder-skeleton-group[data-cinder-variant='custom']").get(
        'gap',
      ),
    ).toBe('0');
    expect(declarationsFor(skeletonCss, '.cinder-skeleton-group').get('gap')).toBe(
      'var(--cinder-space-3)',
    );
  });

  test('a single bar stays a bare block with no group wrapper', () => {
    const { container } = render(Skeleton, { props: { lines: 1 } });
    expect(container.querySelector('.cinder-skeleton-group')).toBeNull();
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(1);
  });

  test('lines renders that many bars inside one aria-hidden wrapper', () => {
    const { container } = render(Skeleton, { props: { lines: 3 } });
    const group = container.querySelector('.cinder-skeleton-group');
    expect(group?.getAttribute('data-cinder-variant')).toBe('row');
    expect(group?.querySelector('.cinder-skeleton-lines')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(3);
  });

  test('only the last bar of a group is marked short, and a width prop opts out', () => {
    const { container } = render(Skeleton, { props: { lines: 3 } });
    const bars = [...container.querySelectorAll('.cinder-skeleton')];
    expect(bars.map((bar) => bar.hasAttribute('data-cinder-last'))).toEqual([false, false, true]);
    cleanup();
    const wide = render(Skeleton, { props: { lines: 3, width: '100%' } });
    expect(wide.container.querySelector('[data-cinder-last]')).toBeNull();
  });

  test('clamps lines to a whole number between 1 and 20', () => {
    expect(
      render(Skeleton, { props: { lines: 99 } }).container.querySelectorAll('.cinder-skeleton'),
    ).toHaveLength(20);
    cleanup();
    expect(
      render(Skeleton, { props: { lines: 0 } }).container.querySelectorAll('.cinder-skeleton'),
    ).toHaveLength(1);
    cleanup();
    expect(
      render(Skeleton, { props: { lines: Number.NaN } }).container.querySelectorAll(
        '.cinder-skeleton',
      ),
    ).toHaveLength(1);
    cleanup();
    expect(
      render(Skeleton, { props: { lines: 2.9 } }).container.querySelectorAll('.cinder-skeleton'),
    ).toHaveLength(2);
  });

  test('variant card adds a heading bar above the lines', () => {
    const { container } = render(Skeleton, { props: { variant: 'card', lines: 2 } });
    const group = container.querySelector('.cinder-skeleton-group');
    expect(group?.getAttribute('data-cinder-variant')).toBe('card');
    expect(group?.querySelector('.cinder-skeleton-heading')).not.toBeNull();
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(3);
  });

  test('an unknown variant falls back to row', () => {
    const { container } = render(Skeleton, { props: { variant: 'bogus' as never, lines: 2 } });
    expect(
      container.querySelector('.cinder-skeleton-group')?.getAttribute('data-cinder-variant'),
    ).toBe('row');
  });

  test('applies the class prop to the group root', () => {
    const { container } = render(Skeleton, { props: { lines: 2, class: 'my-group' } });
    expect(container.querySelector('.cinder-skeleton-group')?.classList.contains('my-group')).toBe(
      true,
    );
  });
});

describe('Skeleton table selection placeholders', () => {
  test('dims the selection checkboxes of a loading table like disabled ones', async () => {
    const css = await Bun.file(new URL('./skeleton.css', import.meta.url)).text();
    expect(css).toMatch(
      /\[data-cinder-variant='table'\]\s*\.cinder-table__selection-checkbox\s*\{\s*filter: grayscale\(0\.6\)/,
    );
  });

  test('dims the live select-all box in the header, where greyscale does nothing to a dark outline', async () => {
    const css = await Bun.file(new URL('./skeleton.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-table__header-cell--selection\s*\.cinder-table__selection-checkbox\s*\{\s*background: var\(--cinder-control-background-disabled\);\s*border-color: var\(--cinder-control-border-disabled\);\s*border-style: dashed;/,
    );
    // A disabled state takes colour tokens, never an opacity fade.
    expect(css).not.toContain('opacity: var(--cinder-opacity-disabled)');
  });

  test('the card placeholder wears the loaded Card surface', async () => {
    const css = await Bun.file(new URL('./skeleton.css', import.meta.url)).text();
    expect(css).toMatch(
      /\[data-cinder-variant='card'\] > \.cinder-skeleton-lines \{[^}]*background: var\(--cinder-surface-raised\)/,
    );
  });
});

describe('Skeleton loading timing', () => {
  function mountUnderFakeTimers(props: Record<string, unknown>) {
    jest.useFakeTimers();
    const result = render(Skeleton, { props });
    flushSync();
    return result;
  }

  function advance(milliseconds: number) {
    jest.advanceTimersByTime(milliseconds);
    flushSync();
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  test('renders nothing until delay elapses, then the skeleton appears at 300 ms', () => {
    const { container } = mountUnderFakeTimers({ delay: 300, lines: 2 });
    expect(container.querySelector('.cinder-skeleton')).toBeNull();
    advance(299);
    expect(container.querySelector('.cinder-skeleton')).toBeNull();
    advance(1);
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(2);
  });

  test('a single delayed block also waits for the delay', () => {
    const { container } = mountUnderFakeTimers({ delay: 300 });
    expect(container.querySelector('.cinder-skeleton')).toBeNull();
    advance(300);
    expect(container.querySelector('.cinder-skeleton')).not.toBeNull();
  });

  test('without delay the skeleton renders on the first pass', () => {
    const { container } = mountUnderFakeTimers({ lines: 2 });
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(2);
  });

  test('shows Still loading with Cancel at 10 s, not before', () => {
    const onCancel = jest.fn();
    const { container, getByRole } = mountUnderFakeTimers({
      delay: 300,
      stillLoadingAfter: 10_000,
      onCancel,
      lines: 3,
    });
    advance(300);
    const status = container.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent?.trim()).toBe('');
    // :empty keeps the live region from adding a gap row to the group before it has text.
    expect(container.querySelector('.cinder-skeleton-status:empty')).not.toBeNull();
    expect(container.querySelector('button')).toBeNull();
    advance(9_699);
    expect(status?.textContent?.trim()).toBe('');
    advance(1);
    expect(status?.textContent).toContain('Still loading. This is taking longer than usual.');
    expect(container.querySelectorAll('.cinder-skeleton')).toHaveLength(3);
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test('the Still loading status leads every group, before the placeholders (COR-2329)', () => {
    const placeholder = createRawSnippet(() => ({
      render: () => '<div class="page-placeholder">Needs attention</div>',
    }));
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['lines', { lines: 3 }, '.cinder-skeleton-lines'],
      ['list', { variant: 'list' }, '.cinder-skeleton-list'],
      ['grouped', { variant: 'grouped', action: true }, '.cinder-skeleton-grouped'],
      ['children', { children: placeholder }, '.page-placeholder'],
    ];
    for (const [name, props, placeholderSelector] of cases) {
      const { container } = mountUnderFakeTimers({ stillLoadingAfter: 10_000, ...props });
      advance(10_000);
      const status = container.querySelector('.cinder-skeleton-status');
      const first = container.querySelector(placeholderSelector);
      expect(status?.textContent, name).toContain('Still loading.');
      expect(first, name).not.toBeNull();
      expect(
        status!.compareDocumentPosition(first!) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${name}: the status comes first`,
      ).toBeTruthy();
      cleanup();
    }
    // Nothing centres the line under the placeholders any more: it starts at the inline start.
    expect(skeletonCss).not.toMatch(/> \.cinder-skeleton-status \{\s*justify-content: center/);
  });

  // COR-2489: in the bars, card and form placeholders the line was inserted above the bars when it
  // appeared, so everything under the placeholder moved down by a line and a gap.
  describe('the line holds its place in a bars, card or form placeholder', () => {
    /** Every rule as [selector with collapsed whitespace, declarations]. */
    const rules = (() => {
      const found: Array<[string, Map<string, string>]> = [];
      parse(skeletonCss).walkRules((rule) => {
        const declarations = new Map<string, string>();
        rule.each((node) => {
          if (node.type === 'decl') declarations.set(node.prop, node.value);
        });
        for (const selector of rule.selectors) {
          found.push([selector.replace(/\s+/g, ' '), declarations]);
        }
      });
      return found;
    })();
    /** The declarations of every rule whose selector names `variant` and ends with `tail`. */
    const forVariant = (variant: string, tail: string) =>
      rules
        .filter(
          ([selector]) =>
            selector.includes(`[data-cinder-variant='${variant}']`) &&
            selector.endsWith(tail.replace(/\s+/g, ' ')),
        )
        .map(([, declarations]) => declarations);

    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['bars', 'row', { lines: 3 }],
      ['card', 'card', { variant: 'card', lines: 2 }],
      ['form', 'form', { variant: 'form', rows: 2 }],
    ];

    for (const [name, variant, props] of cases) {
      test(`${name}: the line and the bars share one cell, and the bars give way to it`, () => {
        const { container } = mountUnderFakeTimers({ stillLoadingAfter: 10_000, ...props });
        const group = container.querySelector('.cinder-skeleton-group');
        expect(group?.getAttribute('data-cinder-variant')).toBe(variant);
        advance(10_000);
        expect(container.querySelector('.cinder-skeleton-status')?.textContent).toContain(
          'Still loading.',
        );

        // The group is one grid cell holding the line over the placeholder, so its height is the
        // placeholder's whether or not the line shows.
        expect(forVariant(variant, '').some((rule) => rule.get('display') === 'grid')).toBe(true);
        expect(
          forVariant(variant, '> :is(.cinder-skeleton-status, .cinder-skeleton-lines)').some(
            (rule) => rule.get('grid-area') === '1 / 1',
          ),
        ).toBe(true);
        const line = forVariant(variant, '> .cinder-skeleton-status');
        expect(line.some((rule) => rule.get('align-self') === 'start')).toBe(true);
        expect(
          forVariant(
            variant,
            ':has(> .cinder-skeleton-status:not(:empty)) > .cinder-skeleton-lines > .cinder-skeleton',
          ).some((rule) => rule.get('visibility') === 'hidden'),
        ).toBe(true);
        cleanup();
      });
    }

    test('a timed single bar keeps its held caption when the status appears', () => {
      const holds = createRawSnippet(() => ({ render: () => '<span>Pending activity</span>' }));
      const { container, getByRole } = mountUnderFakeTimers({ holds, stillLoadingAfter: 10_000 });
      const bar = container.querySelector<HTMLElement>('.cinder-skeleton[data-cinder-holds]');
      expect(bar?.textContent).toBe('Pending activity');
      expect(bar?.style.height).toBe('');

      const status = getByRole('status');
      advance(9_999);
      expect(status.textContent?.trim()).toBe('');
      advance(1);
      expect(status.textContent).toContain('Still loading.');
      expect(container.querySelector('.cinder-skeleton[data-cinder-holds]')).toBe(bar);
      expect(bar?.textContent).toBe('Pending activity');
      expect(bar?.parentElement).toBe(status.parentElement);

      const heldBar = '> .cinder-skeleton[data-cinder-holds]';
      expect(
        forVariant('row', heldBar).some(
          (rule) => rule.get('grid-area') === '1 / 1' && rule.get('align-self') === 'start',
        ),
      ).toBe(true);
      expect(
        forVariant('row', `:has(> .cinder-skeleton-status:not(:empty)) ${heldBar}`).some(
          (rule) => rule.get('visibility') === 'hidden' && !rule.has('display'),
        ),
      ).toBe(true);
    });

    test('a card keeps its surface, with the line inside its padding and border', () => {
      const line = declarationsFor(
        skeletonCss,
        ".cinder-skeleton-group[data-cinder-variant='card'] > .cinder-skeleton-status",
      );
      expect(line.get('padding')).toBe('calc(var(--cinder-density-pad-card) + 1px)');
      const surface = declarationsFor(
        skeletonCss,
        ".cinder-skeleton-group[data-cinder-variant='card'] > .cinder-skeleton-lines",
      );
      expect(surface.get('padding')).toBe('var(--cinder-density-pad-card)');
      expect(surface.get('border')).toBe(
        'var(--cinder-border-width) solid var(--cinder-border-muted)',
      );
    });
  });

  test('the Still loading status is outside the aria-hidden placeholder', () => {
    const { container } = mountUnderFakeTimers({ stillLoadingAfter: 10_000 });
    advance(10_000);
    const status = container.querySelector('[role="status"]');
    expect(status?.closest('[aria-hidden="true"]')).toBeNull();
  });

  test('omits Cancel when onCancel is not set and honours custom labels', () => {
    const { container } = mountUnderFakeTimers({
      stillLoadingAfter: 10_000,
      stillLoadingLabel: 'Taking a while',
    });
    advance(10_000);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Taking a while');
    expect(container.querySelector('button')).toBeNull();
    cleanup();
    const labelled = mountUnderFakeTimers({
      stillLoadingAfter: 10_000,
      onCancel: () => {},
      cancelLabel: 'Stop',
    });
    advance(10_000);
    expect(labelled.getByRole('button', { name: 'Stop' })).not.toBeNull();
  });

  test('never shows the status when stillLoadingAfter is omitted', () => {
    const { container } = mountUnderFakeTimers({ delay: 300, lines: 2 });
    advance(60_000);
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  test('treats a non-finite stillLoadingAfter as never', () => {
    const { container } = mountUnderFakeTimers({ stillLoadingAfter: Number.NaN, delay: 300 });
    advance(60_000);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.cinder-skeleton')).not.toBeNull();
  });

  test('a stillLoadingAfter of zero shows the status as soon as the skeleton appears', () => {
    const { container } = mountUnderFakeTimers({ stillLoadingAfter: 0 });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Still loading. This is taking longer than usual.',
    );
  });

  test('clears both timers on unmount', () => {
    const { unmount } = mountUnderFakeTimers({ delay: 300, stillLoadingAfter: 10_000 });
    expect(jest.getTimerCount()).toBe(2);
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('Skeleton list variant', () => {
  test('draws the default three rows with a reserved status column, two text bars and a time bar', () => {
    const { container } = render(Skeleton, { props: { variant: 'list' } });
    const group = container.querySelector('.cinder-skeleton-group');
    expect(group?.getAttribute('data-cinder-variant')).toBe('list');
    const rows = [...container.querySelectorAll('.cinder-skeleton-row')];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.querySelectorAll('.cinder-skeleton-row-status .cinder-skeleton')).toHaveLength(1);
      // Title and line two, each its own StackedListItem cell holding one bar.
      expect(
        row.querySelectorAll(
          '.cinder-skeleton-row-text > .cinder-stacked-list-item__title .cinder-skeleton',
        ),
      ).toHaveLength(1);
      expect(
        row.querySelectorAll(
          '.cinder-skeleton-row-text > .cinder-stacked-list-item__line-two .cinder-skeleton',
        ),
      ).toHaveLength(1);
      expect(row.querySelectorAll('.cinder-skeleton-row-time .cinder-skeleton')).toHaveLength(1);
      expect(row.querySelector('.cinder-stacked-list-item__detail')).toBeNull();
    }
  });

  test('a row is a StackedListItem row in its own classes, so it takes the real row layout', () => {
    const { container } = render(Skeleton, { props: { variant: 'list', rows: 1 } });
    const row = container.querySelector('.cinder-skeleton-row');
    for (const name of [
      'cinder-stacked-list-item',
      'cinder-stacked-list-item--lines',
      'cinder-stacked-list-item--status-leading',
      'cinder-stacked-list-item--status-column',
    ]) {
      expect(row?.classList.contains(name)).toBe(true);
    }
    expect(row?.querySelector(':scope > .cinder-stacked-list-item__layout')).not.toBeNull();
    expect(
      row?.querySelector('.cinder-stacked-list-item__status .cinder-status-dot'),
    ).not.toBeNull();
  });

  test('detailLine adds a third bar in the row detail line, and is off by default', () => {
    const plain = render(Skeleton, { props: { variant: 'list', rows: 2 } });
    expect(plain.container.querySelector('.cinder-stacked-list-item__detail')).toBeNull();
    cleanup();
    const three = render(Skeleton, { props: { variant: 'list', rows: 2, detailLine: true } });
    const details = three.container.querySelectorAll('.cinder-stacked-list-item__detail');
    expect(details).toHaveLength(2);
    for (const detail of details)
      expect(detail.querySelectorAll('.cinder-skeleton')).toHaveLength(1);
  });

  test('draws no leading circle, avatar or spinner', () => {
    const { container } = render(Skeleton, { props: { variant: 'list', label: 'Loading agents' } });
    expect(container.querySelector('.cinder-spinner')).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    for (const bar of container.querySelectorAll('.cinder-skeleton')) {
      expect(bar.getAttribute('style') ?? '').not.toContain('50%');
    }
  });

  test('the rows sit inside an aria-hidden wrapper', () => {
    const { container } = render(Skeleton, { props: { variant: 'list' } });
    expect(container.querySelector('.cinder-skeleton-list')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
  });

  test('rows is a whole number clamped between 1 and 20', () => {
    const count = (rows: number) => {
      const result = render(Skeleton, { props: { variant: 'list', rows } });
      const total = result.container.querySelectorAll('.cinder-skeleton-row').length;
      cleanup();
      return total;
    };
    expect(count(5)).toBe(5);
    expect(count(99)).toBe(20);
    expect(count(0)).toBe(1);
    expect(count(2.9)).toBe(2);
    expect(count(Number.NaN)).toBe(3);
  });

  test('dayBand adds a ruled placeholder with one bar above the rows', () => {
    const plain = render(Skeleton, { props: { variant: 'list' } });
    expect(plain.container.querySelector('.cinder-skeleton-day-band')).toBeNull();
    cleanup();
    const banded = render(Skeleton, { props: { variant: 'list', dayBand: true } });
    const band = banded.container.querySelector('.cinder-skeleton-day-band');
    expect(band?.querySelectorAll('.cinder-skeleton')).toHaveLength(1);
    expect(band?.nextElementSibling?.classList.contains('cinder-skeleton-row')).toBe(true);
  });

  test('dayBandLabel and dayBandDetail draw the real day band text in place of the bar (row 52z)', () => {
    const { container } = render(Skeleton, {
      props: {
        variant: 'list',
        dayBand: true,
        dayBandLabel: 'Today, Monday, Nov 2',
        dayBandDetail: 'Central time',
      },
    });
    const band = container.querySelector('.cinder-skeleton-day-band');
    expect(band?.classList.contains('cinder-group-label')).toBe(true);
    expect(band?.querySelector('.cinder-skeleton-day-label')?.textContent).toBe(
      'Today, Monday, Nov 2',
    );
    expect(band?.querySelector('.cinder-skeleton-day-detail')?.textContent).toBe('Central time');
    // The text stands for itself: no bar is drawn beside it.
    expect(band?.querySelectorAll('.cinder-skeleton')).toHaveLength(0);
    expect(band?.nextElementSibling?.classList.contains('cinder-skeleton-row')).toBe(true);
  });

  test('a day band label alone draws the band, and a band with no label keeps its bar', () => {
    const labelled = render(Skeleton, {
      props: { variant: 'list', dayBandLabel: 'Friday, Oct 30' },
    });
    const band = labelled.container.querySelector('.cinder-skeleton-day-band');
    expect(band?.querySelector('.cinder-skeleton-day-label')?.textContent).toBe('Friday, Oct 30');
    expect(band?.querySelector('.cinder-skeleton-day-detail')).toBeNull();
    cleanup();
    const bare = render(Skeleton, { props: { variant: 'list', dayBand: true } });
    expect(bare.container.querySelector('.cinder-skeleton-day-label')).toBeNull();
    expect(
      bare.container.querySelectorAll('.cinder-skeleton-day-band .cinder-skeleton'),
    ).toHaveLength(1);
  });

  test('statusColumn keeps the shared status column by default, and drops it for rows with no status', () => {
    const kept = render(Skeleton, { props: { variant: 'list', rows: 2 } });
    expect(
      kept.container.querySelector('.cinder-skeleton-row[data-cinder-status-column]'),
    ).toBeNull();
    cleanup();
    const dropped = render(Skeleton, {
      props: { variant: 'list', rows: 2, statusMarker: 'dot', statusColumn: false },
    });
    const rows = dropped.container.querySelectorAll('.cinder-skeleton-row');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.getAttribute('data-cinder-status-column')).toBe('none');
  });

  test('framed is off by default, as the loaded list draws none, and draws the frame when asked', () => {
    const flat = render(Skeleton, { props: { variant: 'list', rows: 1 } });
    expect(flat.container.querySelector('.cinder-skeleton-list[data-cinder-framed]')).toBeNull();
    cleanup();
    const framed = render(Skeleton, { props: { variant: 'list', rows: 1, framed: true } });
    expect(
      framed.container.querySelector('.cinder-skeleton-list[data-cinder-framed]'),
    ).not.toBeNull();
    // The border, radius and surface are the opt-in's alone: the bare list rule draws none.
    expect(skeletonCss).toMatch(
      /\.cinder-skeleton-list\[data-cinder-framed\]\s*\{[^}]*border: var\(--cinder-border-width\) solid[^}]*border-radius/,
    );
    expect(skeletonCss).not.toMatch(/\.cinder-skeleton-list\s*\{[^}]*border/);
    // No divider between rows: the loaded rows have none.
    expect(skeletonCss).not.toMatch(/\.cinder-skeleton-row \+ \.cinder-skeleton-row/);
  });

  test('statusMarker is a bar by default, and a dot in the same column when asked', () => {
    const plain = render(Skeleton, { props: { variant: 'list', rows: 2 } });
    for (const bar of plain.container.querySelectorAll('.cinder-skeleton-status-bar')) {
      expect(bar.hasAttribute('data-cinder-marker')).toBe(false);
    }
    cleanup();
    const dotted = render(Skeleton, { props: { variant: 'list', rows: 2, statusMarker: 'dot' } });
    const dots = dotted.container.querySelectorAll(
      '.cinder-skeleton-row-status .cinder-status-dot > .cinder-skeleton-status-bar[data-cinder-marker="dot"]',
    );
    expect(dots).toHaveLength(2);
    const rule = declarationsFor(
      skeletonCss,
      ".cinder-skeleton-status-bar[data-cinder-marker='dot']",
    );
    expect(rule.get('width')).toBe('0.5rem');
    expect(rule.get('border-radius')).toBe('var(--cinder-radius-full)');
  });

  test('label is announced through a visually hidden polite status outside the hidden rows', () => {
    const { container } = render(Skeleton, { props: { variant: 'list', label: 'Loading agents' } });
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe('Loading agents');
    expect(status?.closest('[aria-hidden="true"]')).toBeNull();
    expect(container.querySelector('.cinder-skeleton-group')?.getAttribute('aria-busy')).toBe(
      'true',
    );
  });

  test('without label there is no status until the slow-loading line is asked for', () => {
    const { container } = render(Skeleton, { props: { variant: 'list' } });
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  test('label also names the other grouped variants', () => {
    const { container } = render(Skeleton, { props: { lines: 3, label: 'Loading notes' } });
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading notes');
  });

  test('applies the class prop to the group root', () => {
    const { container } = render(Skeleton, { props: { variant: 'list', class: 'my-list' } });
    expect(container.querySelector('.cinder-skeleton-group')?.classList.contains('my-list')).toBe(
      true,
    );
  });

  test('the phone form is the row own, from its StackedListItem classes, not a copy of it here', () => {
    expect(skeletonCss).toContain("@import '../stacked-list-item/stacked-list-item.css';");
    expect(skeletonCss).toContain("@import '../status-dot/status-dot.css';");
    // No container query, grid or column of the placeholder's own is left to drift from the row's.
    expect(skeletonCss).not.toMatch(/@container cinder-skeleton \(/);
    expect(skeletonCss).not.toMatch(/\.cinder-skeleton-row\s*\{[^}]*grid-template/);
  });
});

// COR-2329: Home's lists are grouped lists, so their placeholder takes the grouped list's shape.
describe('Skeleton grouped variant', () => {
  test('draws the default three rows of two text bars on one hidden surface', () => {
    const { container } = render(Skeleton, { props: { variant: 'grouped' } });
    const group = container.querySelector('.cinder-skeleton-group');
    expect(group?.getAttribute('data-cinder-variant')).toBe('grouped');
    expect(group?.getAttribute('aria-busy')).toBe('true');
    const surface = container.querySelector('.cinder-skeleton-grouped');
    expect(surface?.getAttribute('aria-hidden')).toBe('true');
    const rows = [...container.querySelectorAll('.cinder-skeleton-grouped-row')];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      // A title line and a subtitle line, each holding one bar.
      const lines = [...row.querySelectorAll('.cinder-skeleton-grouped-text > *')];
      expect(lines.map((line) => line.className)).toEqual([
        'cinder-skeleton-grouped-line cinder-skeleton-grouped-line--title',
        'cinder-skeleton-grouped-line cinder-skeleton-grouped-line--subtitle',
      ]);
      expect(lines.map((line) => line.querySelectorAll('.cinder-skeleton').length)).toEqual([1, 1]);
      expect(row.querySelector('.cinder-skeleton-action-bar')).toBeNull();
    }
    expect(container.querySelector('.cinder-skeleton-list')).toBeNull();
  });

  test('action adds a button block to each row, and rows is clamped', () => {
    const { container } = render(Skeleton, {
      props: { variant: 'grouped', rows: 2, action: true, label: 'Loading reviews' },
    });
    const rows = [...container.querySelectorAll('.cinder-skeleton-grouped-row')];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.classList.contains('cinder-skeleton-grouped-row--action')).toBe(true);
      expect(row.querySelectorAll('.cinder-skeleton-action-bar')).toHaveLength(1);
    }
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading reviews');
    cleanup();
    const many = render(Skeleton, { props: { variant: 'grouped', rows: 99 } });
    expect(many.container.querySelectorAll('.cinder-skeleton-grouped-row')).toHaveLength(20);
  });

  test('action is ignored by the list variant', () => {
    const { container } = render(Skeleton, { props: { variant: 'list', action: true } });
    expect(container.querySelector('.cinder-skeleton-action-bar')).toBeNull();
  });

  test('the surface matches the grouped list, and a narrow row puts the button block under the text', () => {
    const css = skeletonCss.replace(/\s+/g, ' ');
    // Each bar's line box is the real row's: the title at base size and snug leading.
    expect(css).toMatch(/\.cinder-skeleton-grouped-line \{[^}]*block-size: 1lh;/);
    expect(css).toMatch(
      /\.cinder-skeleton-grouped-line--title \{ font-size: var\(--cinder-text-base\); line-height: var\(--cinder-leading-snug, 1\.35\); \}/,
    );
    expect(css).toMatch(
      /\.cinder-skeleton-grouped-line--subtitle \{ font-size: var\(--cinder-text-sm\); \}/,
    );
    expect(css).toMatch(
      /\.cinder-skeleton-grouped \{[^}]*border-radius: var\(--cinder-radius-surface\);[^}]*background: var\(--cinder-surface-raised\);/,
    );
    // Only forced colours draw an edge; the surface carries tone, not a border.
    expect(css).not.toMatch(/\.cinder-skeleton-grouped \{ overflow: hidden;[^}]*border:/);
    expect(css).toMatch(
      /\.cinder-skeleton-grouped-content \{[^}]*border-block-end: var\(--cinder-border-width\) solid var\(--cinder-border-faint\)/,
    );
    // COR-2489: the button block is a Button's painted height, never the 44px coarse control height
    // a Button is not drawn at, so the placeholder row is as tall as the loaded row on a phone.
    expect(css).toMatch(
      /\.cinder-skeleton-action-bar \{[^}]*block-size: var\(--_cinder-painted-height-sm\)/,
    );
    expect(css).not.toMatch(/\.cinder-skeleton-action-bar \{[^}]*--cinder-button-height-sm/);
    const button = readFileSync(new URL('../button/button.css', import.meta.url), 'utf8');
    expect(button).toContain('min-height: var(--_cinder-painted-height-sm);');
    // The row measures its own width at GroupedListItem's threshold, never the viewport's.
    expect(css).toMatch(
      /@container cinder-skeleton-grouped-row \(width < 26rem\) \{ \.cinder-skeleton-grouped-row--action > \.cinder-skeleton-grouped-content \{ flex-wrap: wrap; \}/,
    );
    expect(css).not.toMatch(/@media \(width/);
  });

  // COR-2489: on a phone the slow-load line cut its Cancel to "Ca...".
  test('the slow-load line wraps its words and never shrinks Cancel', () => {
    const label = declarationsFor(skeletonCss, '.cinder-skeleton-status-label');
    expect(label.get('flex')).toBe('1 1 0');
    expect(label.get('min-inline-size')).toBe('0');
    const cancel = declarationsFor(skeletonCss, '.cinder-skeleton-status > .cinder-button');
    expect(cancel.get('flex')).toBe('none');
  });

  // COR-2489: the Runs list's slow-load line was painted over its day band's words.
  test('a list that leads with a day band places the slow-load line under the band', () => {
    const flat = skeletonCss.replace(/\s+/g, ' ');
    expect(flat).toContain(
      ".cinder-skeleton-group[data-cinder-variant='list']:has( > .cinder-skeleton-list > .cinder-skeleton-day-band:first-child ) > .cinder-skeleton-status { margin-block-start: calc( var(--cinder-text-xs) * var(--cinder-leading-normal) + 2 * var(--cinder-space-2) + var(--cinder-border-width) );",
    );
    // The band is that tall: its padding, one xs line box (its bar sits in one) and its rule.
    const band = declarationsFor(skeletonCss, '.cinder-skeleton-day-band');
    expect(band.get('padding-block')).toBe('var(--cinder-space-2)');
    expect(band.get('border-block-end')).toBe(
      'var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
  });
});

describe('Skeleton list variant timing', () => {
  function mountUnderFakeTimers(props: Record<string, unknown>) {
    jest.useFakeTimers();
    const result = render(Skeleton, { props });
    flushSync();
    return result;
  }

  function advance(milliseconds: number) {
    jest.advanceTimersByTime(milliseconds);
    flushSync();
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  test('nothing is drawn or announced for 300 ms, then the rows and the label appear', () => {
    const { container } = mountUnderFakeTimers({
      variant: 'list',
      label: 'Loading runs',
      delay: 300,
    });
    expect(container.querySelector('.cinder-skeleton')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('');
    expect(container.querySelector('.cinder-skeleton-group')?.hasAttribute('aria-busy')).toBe(
      false,
    );
    advance(299);
    expect(container.querySelector('.cinder-skeleton')).toBeNull();
    advance(1);
    expect(container.querySelectorAll('.cinder-skeleton-row')).toHaveLength(3);
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading runs');
  });

  test('after 10 s the shared line and a ghost Cancel show above the rows, not as a banner', () => {
    const onCancel = jest.fn();
    const { container, getByRole } = mountUnderFakeTimers({
      variant: 'list',
      delay: 300,
      stillLoadingAfter: 10_000,
      stillLoadingLabel: 'Still loading runs. This is taking longer than usual.',
      onCancel,
    });
    advance(9_999);
    expect(container.querySelector('.cinder-skeleton-status')?.textContent?.trim()).toBe('');
    advance(1);
    const status = container.querySelector('.cinder-skeleton-status');
    expect(status?.textContent).toContain('Still loading runs. This is taking longer than usual.');
    expect(status?.nextElementSibling?.classList.contains('cinder-skeleton-list')).toBe(true);
    expect(container.querySelector('[role="alert"], .cinder-banner')).toBeNull();
    const cancel = getByRole('button', { name: 'Cancel' });
    expect(cancel.classList.contains('cinder-button')).toBe(true);
    expect(cancel.classList.contains('button-variant-ghost')).toBe(true);
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test('without onCancel the slow-loading line has no button', () => {
    const { container } = mountUnderFakeTimers({ variant: 'list', stillLoadingAfter: 10_000 });
    advance(10_000);
    expect(container.querySelector('.cinder-skeleton-status')?.textContent).toContain(
      'Still loading. This is taking longer than usual.',
    );
    expect(container.querySelector('button')).toBeNull();
  });

  test('unmount clears both timers', () => {
    const { unmount } = mountUnderFakeTimers({
      variant: 'list',
      delay: 300,
      stillLoadingAfter: 10_000,
    });
    expect(jest.getTimerCount()).toBe(2);
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('the slow-loading line starts at the inline start over a list or a page’s own placeholder', () => {
    expect(skeletonCss).not.toMatch(
      /\[data-cinder-variant='(custom|list|grouped)'\] > \.cinder-skeleton-status\s*\{[^}]*justify-content/,
    );
  });

  describe('children', () => {
    function placeholder() {
      return createRawSnippet(() => ({
        render: () =>
          '<div><p data-real-text>Needs you</p><div class="cinder-skeleton" aria-hidden="true"></div></div>',
      }));
    }

    test('are the page’s own placeholder, drawn instead of the bars and not hidden from assistive technology', () => {
      const { container } = mountUnderFakeTimers({ children: placeholder() });
      const group = container.querySelector('.cinder-skeleton-group');
      expect(group?.getAttribute('data-cinder-variant')).toBe('custom');
      expect(group?.getAttribute('aria-busy')).toBe('true');
      expect(container.querySelector('.cinder-skeleton-lines')).toBeNull();
      expect(
        container.querySelector('[data-real-text]')?.closest('[aria-hidden="true"]'),
      ).toBeNull();
    });

    test('wait for the delay, and the status line leads them at stillLoadingAfter with Cancel', () => {
      const onCancel = jest.fn();
      const { container, getByRole } = mountUnderFakeTimers({
        children: placeholder(),
        delay: 300,
        stillLoadingAfter: 10_000,
        stillLoadingLabel: 'Still loading Home. This is taking longer than usual.',
        onCancel,
      });
      expect(container.querySelector('[data-real-text]')).toBeNull();
      advance(300);
      expect(container.querySelector('[data-real-text]')).not.toBeNull();
      advance(9_699);
      expect(container.textContent).not.toContain('Still loading Home.');
      advance(1);
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        'Still loading Home. This is taking longer than usual.',
      );
      // The status comes before the placeholder (COR-2329: under a page of placeholders it was
      // drawn below the fold).
      const group = container.querySelector('.cinder-skeleton-group');
      expect(group?.firstElementChild?.getAttribute('role')).toBe('status');
      expect(group?.lastElementChild?.getAttribute('role')).not.toBe('status');
      getByRole('button', { name: 'Cancel' }).click();
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    // COR-2329 round two: a line inserted above the page moved it 40px when it appeared and again
    // when the data arrived. The block marked `holdsStatusLine` takes the line in its own place.
    test('a block that holds the line takes it in its place, and the group draws none above', () => {
      const onCancel = jest.fn();
      jest.useFakeTimers();
      const { container, getByRole } = render(StatusPlaceHarness, { props: { onCancel } });
      flushSync();
      const place = container.querySelector('.cinder-skeleton-status-place');
      expect(place?.getAttribute('style')).toMatch(/^block-size: 2\.2rem;?$/);
      // The live region is the block's, in the DOM from the first pass, empty until 10 s.
      const statuses = container.querySelectorAll('[role="status"]');
      expect(statuses).toHaveLength(1);
      expect(place?.contains(statuses[0] ?? null)).toBe(true);
      expect(statuses[0]?.textContent?.trim()).toBe('');
      expect(place?.querySelector('.cinder-skeleton')?.getAttribute('style')).toMatch(
        /^width: 11rem; height: 2\.2rem;?$/,
      );
      // The real text before it is not displaced: the group's first element is the page's own.
      const group = container.querySelector('.cinder-skeleton-group');
      expect(group?.firstElementChild?.hasAttribute('data-real-text')).toBe(true);
      jest.advanceTimersByTime(10_000);
      flushSync();
      expect(statuses[0]?.textContent).toContain(
        'Still loading Home. This is taking longer than usual.',
      );
      expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
      getByRole('button', { name: 'Cancel' }).click();
      expect(onCancel).toHaveBeenCalledTimes(1);
      // The bar gives way to the line in the same box.
      expect(skeletonCss).toMatch(
        /\.cinder-skeleton-status-place:has\(> \.cinder-skeleton-status:not\(:empty\)\) > \.cinder-skeleton \{\s*display: none;/,
      );
    });

    test('a block that holds the line, with no group showing one, is the plain block it always was', () => {
      const held = render(Skeleton, {
        props: { width: '11rem', height: '2.2rem', holdsStatusLine: true },
      }).container.innerHTML;
      cleanup();
      const plain = render(Skeleton, { props: { width: '11rem', height: '2.2rem' } }).container
        .innerHTML;
      expect(held).toBe(plain);
    });
  });
});

describe('Skeleton grouped and list status line (COR-2329)', () => {
  test('lies over the first row, whose bars give way, instead of pushing the rows down', () => {
    const flat = skeletonCss.replace(/\s+/g, ' ');
    expect(flat).toMatch(
      /\.cinder-skeleton-group:is\(\[data-cinder-variant='grouped'\], \[data-cinder-variant='list'\]\) \{ display: grid;/,
    );
    expect(flat).toMatch(
      /> :is\(\.cinder-skeleton-status, \.cinder-skeleton-grouped, \.cinder-skeleton-list\) \{ grid-area: 1 \/ 1; \}/,
    );
    expect(flat).toMatch(/\.cinder-skeleton-grouped-row:first-child \.cinder-skeleton,/);
  });
});

describe('Skeleton form variant', () => {
  test('draws a label bar over a control bar for each of `rows` fields, and no list rows', () => {
    const { container } = render(Skeleton, { props: { variant: 'form', rows: 2 } });
    const group = container.querySelector('.cinder-skeleton-group');
    expect(group?.getAttribute('data-cinder-variant')).toBe('form');
    expect(container.querySelectorAll('.cinder-skeleton-field-label')).toHaveLength(2);
    expect(container.querySelectorAll('.cinder-skeleton-field-control')).toHaveLength(2);
    expect(container.querySelector('.cinder-skeleton-row')).toBeNull();
    const bars = [...(container.querySelector('.cinder-skeleton-lines')?.children ?? [])];
    expect(bars.map((bar) => bar.className.split(' ').at(-1))).toEqual([
      'cinder-skeleton-field-label',
      'cinder-skeleton-field-control',
      'cinder-skeleton-field-label',
      'cinder-skeleton-field-control',
    ]);
  });

  test('keeps its own Still loading status with Cancel', () => {
    const { container } = render(Skeleton, {
      props: { variant: 'form', stillLoadingAfter: 0, onCancel: () => undefined },
    });
    expect(container.querySelector('.cinder-skeleton-status-label')?.textContent).toContain(
      'Still loading',
    );
    expect(container.querySelector('.cinder-skeleton-status button')?.textContent).toContain(
      'Cancel',
    );
  });
});

describe('Skeleton list variant inline inset', () => {
  test('the day band and the status line read the DataList inline inset, so a list run edge to edge keeps its gutter', () => {
    const inset = 'var(--cinder-data-list-inline-inset, var(--cinder-space-3-5))';
    expect(declarationsFor(skeletonCss, '.cinder-skeleton-day-band').get('padding-inline')).toBe(
      inset,
    );
    expect(
      declarationsFor(
        skeletonCss,
        ".cinder-skeleton-group[data-cinder-variant='list'] > .cinder-skeleton-status",
      ).get('padding-inline'),
    ).toBe(inset);
  });
});
