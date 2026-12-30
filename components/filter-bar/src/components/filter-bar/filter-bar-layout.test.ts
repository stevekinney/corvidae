/// <reference lib="dom" />
/**
 * COR-2012 (B04, rows 04l 10e 10f 10g): the bar picks its layout from the viewport (phone under
 * 640px, tablet under 1024px) and steps down further when its own width cannot hold the wider form.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

// A controllable `matchMedia`, installed before the first query is read.
type Listener = (event: Event) => void;
const listeners = new Set<Listener>();
let viewportWidth = 1440;
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => {
    const limit = Number(/width < (\d+)px/.exec(query)?.[1] ?? 0);
    return {
      media: query,
      get matches() {
        return viewportWidth < limit;
      },
      addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
      addListener: (listener: Listener) => listeners.add(listener),
      removeListener: (listener: Listener) => listeners.delete(listener),
    };
  },
});

afterAll(() => {
  if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  else Reflect.deleteProperty(window, 'matchMedia');
});

// A ResizeObserver whose reports the test controls, so the bar's own width can be set.
const observers = new Set<(width: number) => void>();
const originalResizeObserver = globalThis.ResizeObserver;
class FakeResizeObserver {
  private readonly reports = new Set<(width: number) => void>();
  constructor(private readonly callback: (entries: unknown[], observer: unknown) => void) {}
  observe(): void {
    const report = (width: number): void => this.callback([{ contentRect: { width } }], this);
    this.reports.add(report);
    observers.add(report);
  }
  unobserve(): void {}
  // Only this observer's own reports go: another control's observer (the segments') disconnecting
  // when a form unmounts it must not silence the bar's.
  disconnect(): void {
    for (const report of this.reports) observers.delete(report);
    this.reports.clear();
  }
}
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  writable: true,
  value: FakeResizeObserver,
});

afterAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: originalResizeObserver,
  });
});

// happy-dom lays nothing out, so the row reports what a browser would: its own width, and controls
// whose far edge is what the drawn form's controls need. `scrollWidth` is a decoy as wide as the
// row plus a hit area drawn past the last control: the bar must never read it as a need.
let barWidth = 0;
let needs: Record<string, number> = { wide: 0, medium: 0, narrow: 0 };
const HIT_AREA_OVERHANG = 7;
const ownClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
const ownScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
const ownRect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect');
function isRow(element: Element): boolean {
  return element.classList.contains('cinder-filter-bar__row');
}
function drawnForm(element: Element): string {
  return element.closest('.cinder-filter-bar')?.getAttribute('data-cinder-layout') ?? 'wide';
}
function rect(left: number, right: number): DOMRect {
  return DOMRect.fromRect({ x: left, y: 0, width: right - left, height: 32 });
}
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get(this: HTMLElement) {
    return isRow(this) ? barWidth : 0;
  },
});
Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
  configurable: true,
  get(this: HTMLElement) {
    return isRow(this) ? barWidth + HIT_AREA_OVERHANG : 0;
  },
});
Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
  configurable: true,
  value(this: Element) {
    if (isRow(this)) return rect(0, barWidth);
    const row = this.parentElement?.closest('.cinder-filter-bar__row');
    // A test that names no `search-folded` need draws that form as wide as `wide`, so the bar steps
    // through it to `medium` as it did before the form existed.
    // A medium form with chips folded into its Filter menu needs what the test names for
    // `medium:<folded>`, or what the medium form needs when the test names none.
    if (row) {
      const form = drawnForm(row);
      const folded = row.closest('.cinder-filter-bar')?.getAttribute('data-cinder-folded');
      const foldedNeed =
        folded === null || folded === undefined ? undefined : needs[`${form}:${folded}`];
      return rect(
        0,
        foldedNeed ?? needs[form] ?? (form === 'search-folded' ? (needs['wide'] ?? 0) : 0),
      );
    }
    return rect(0, 0);
  },
});

afterAll(() => {
  if (ownClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', ownClientWidth);
  else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  if (ownScrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', ownScrollWidth);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
  if (ownRect) Object.defineProperty(Element.prototype, 'getBoundingClientRect', ownRect);
});

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { flushSync } = await import('svelte');
const { default: FilterBar } = await import('./filter-bar.svelte');
const { atRuleDeclarationsFor, declarationsFor } =
  await import('@lostgradient/component-tooling/test/css.ts');

function setViewport(width: number): void {
  viewportWidth = width;
  for (const listener of listeners) listener(new Event('change'));
  flushSync();
}

function setBarWidth(width: number): void {
  barWidth = width;
  for (const report of observers) report(width);
  flushSync();
}

afterEach(() => {
  cleanup();
  observers.clear();
  barWidth = 0;
  needs = { wide: 0, medium: 0, narrow: 0 };
  setViewport(1440);
});

const SEGMENTS = [
  { value: 'all', label: 'All', count: 19 },
  { value: 'waiting', label: 'Waiting on you', count: 2 },
  { value: 'running', label: 'Running', count: 0 },
  { value: 'done', label: 'Done', count: 15 },
  { value: 'failed', label: 'Failed', count: 1 },
  { value: 'canceled', label: 'Canceled', count: 1 },
];

const FACETS = [
  {
    type: 'choice' as const,
    key: 'startedBy',
    label: 'Started by',
    options: [{ value: 'chats', label: 'Chats' }],
  },
  {
    type: 'choice' as const,
    key: 'agent',
    label: 'Agent',
    multiple: false,
    options: [{ value: 'tool-runner', label: 'Tool runner' }],
  },
];

function layoutOf(container: HTMLElement): string | null {
  return container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-layout') ?? null;
}

describe('FilterBar layout by viewport', () => {
  test('a desktop viewport draws the wide form', () => {
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    expect(layoutOf(container)).toBe('wide');
    expect(container.querySelector('[role="radiogroup"]')).not.toBeNull();
  });

  test('a tablet viewport draws the medium form', () => {
    setViewport(768);
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    expect(layoutOf(container)).toBe('medium');
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    expect(container.querySelector('.cinder-select__prefix')?.textContent).toBe('Status:');
  });

  test('a phone viewport draws the narrow form, and crossing 640 switches it live', () => {
    setViewport(700);
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    expect(layoutOf(container)).toBe('medium');
    setViewport(375);
    expect(layoutOf(container)).toBe('narrow');
    expect(container.querySelector('.cinder-filter-bar__menu-button')).not.toBeNull();
    expect(container.querySelector('.cinder-filter-bar__chip')).toBeNull();
    setViewport(1280);
    expect(layoutOf(container)).toBe('wide');
  });

  test('a filter the page already shows is counted on Filter and drawn as no chip', () => {
    setViewport(375);
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
      appliedFilters: [
        {
          key: 'attributes',
          label: 'Search attributes',
          value: '2 conditions',
          count: 2,
          chipVisible: false,
        },
        { key: 'updated', label: 'Updated', value: 'Last 24 hours' },
      ],
    });
    expect(container.querySelector('.cinder-filter-bar__menu-count')?.textContent).toBe('3');
    const chips = container.querySelector('.cinder-filter-bar__applied');
    expect(chips?.textContent).toContain('Updated');
    expect(chips?.textContent).not.toContain('Search attributes');
  });

  test('a forced layout wins over the viewport', () => {
    setViewport(375);
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      layout: 'wide',
    });
    expect(layoutOf(container)).toBe('wide');
  });

  test('a bar of selects and search never collapses', () => {
    setViewport(375);
    const { container } = render(FilterBar, {
      facets: [
        { type: 'select', key: 'kind', label: 'Kind', options: [{ value: 'fact', label: 'Fact' }] },
      ],
    });
    expect(layoutOf(container)).toBe('wide');
    expect(container.querySelector('.cinder-filter-bar__menu-button')).toBeNull();
  });
});

const AGENT_APPLIED = [{ key: 'agent', value: 'tool-runner', label: 'Agent' }];

describe('FilterBar layout by its measured width', () => {
  test('a row that fits stays wide, however long its labels read', () => {
    // The Runs page at 1280 pixels: a 1042px bar whose controls, with an agent chip applied, need
    // 1021px. A text-length estimate put them at 1119px and folded the segments.
    needs = { wide: 1021, medium: 760, narrow: 300 };
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
      appliedFilters: AGENT_APPLIED,
    });
    setBarWidth(1042);
    expect(layoutOf(container)).toBe('wide');
    expect(container.querySelector('[role="radiogroup"]')).not.toBeNull();
  });

  test('a row that overflows steps down, and steps back up once the wider form fits', () => {
    needs = { wide: 1100, medium: 700, narrow: 300 };
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    expect(layoutOf(container)).toBe('wide');
    setBarWidth(1042);
    expect(layoutOf(container)).toBe('medium');
    setBarWidth(600);
    expect(layoutOf(container)).toBe('narrow');
    setBarWidth(800);
    expect(layoutOf(container)).toBe('medium');
    setBarWidth(1099);
    expect(layoutOf(container)).toBe('medium');
    setBarWidth(1100);
    expect(layoutOf(container)).toBe('wide');
  });

  test('a narrowing row folds the search to an icon button before the segments to a select', () => {
    needs = { wide: 1100, 'search-folded': 900, medium: 700, narrow: 300 };
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    const searchField = (): Element | null => container.querySelector('.cinder-filter-bar__search');
    const searchButton = (): Element | null =>
      container.querySelector('.cinder-filter-bar__search-button');
    const segmentsAsRadios = (): boolean => container.querySelector('[role="radiogroup"]') !== null;

    setBarWidth(1200);
    expect(layoutOf(container)).toBe('wide');
    expect(searchField()).not.toBeNull();
    expect(segmentsAsRadios()).toBe(true);

    // Too narrow for the wide form, wide enough for the segments: only the search folds.
    setBarWidth(1000);
    expect(layoutOf(container)).toBe('search-folded');
    expect(segmentsAsRadios()).toBe(true);
    expect(searchField()).toBeNull();
    expect(searchButton()).not.toBeNull();

    // Narrower still: now the segments fold too.
    setBarWidth(800);
    expect(layoutOf(container)).toBe('medium');
    expect(segmentsAsRadios()).toBe(false);
    expect(searchButton()).not.toBeNull();
  });

  test('a chip removed from a folded bar draws the wide form again when it now fits', async () => {
    needs = { wide: 1100, medium: 700, narrow: 300 };
    const { container, rerender } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
      appliedFilters: AGENT_APPLIED,
    });
    setBarWidth(1042);
    expect(layoutOf(container)).toBe('medium');
    needs = { wide: 980, medium: 600, narrow: 300 };
    await rerender({ appliedFilters: [] } as never);
    flushSync();
    expect(layoutOf(container)).toBe('wide');
  });

  test('a folded bar waits for focus to leave before it draws a wider form, so a new count does not remount the control in use', async () => {
    needs = { wide: 1100, medium: 700, narrow: 300 };
    const { container, rerender } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    setBarWidth(1042);
    expect(layoutOf(container)).toBe('medium');
    const select = container.querySelector<HTMLElement>(
      '.cinder-filter-bar__segments-select button',
    );
    if (select === null) throw new Error('The folded segments drew no select');
    select.focus();
    expect(document.activeElement).toBe(select);

    needs = { wide: 1000, medium: 700, narrow: 300 };
    await rerender({ segments: SEGMENTS.map((segment) => ({ ...segment, count: 0 })) } as never);
    flushSync();
    expect(layoutOf(container)).toBe('medium');
    expect(document.activeElement).toBe(select);

    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    flushSync();
    expect(layoutOf(container)).toBe('wide');
    outside.remove();
  });

  test('a bar with no layout to measure keeps the viewport’s form', () => {
    needs = { wide: 5000, medium: 5000, narrow: 5000 };
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    setBarWidth(0);
    expect(layoutOf(container)).toBe('wide');
  });

  test('a tablet bar that cannot hold its chips folds the unapplied ones into a Filter menu first, least used first, and keeps the applied ones in the row (52x)', () => {
    // The Runs page at 768 pixels filtered by an agent and an origin: the medium form needs 657px
    // of a 644px row; with + Workflow in the Filter menu it needs 596px.
    setViewport(768);
    needs = { wide: 1100, medium: 657, 'medium:1': 596, narrow: 300 };
    const facets = [
      ...FACETS.slice(0, 1),
      {
        type: 'choice' as const,
        key: 'workflow',
        label: 'Workflow',
        multiple: false,
        options: [{ value: 'release-notes', label: 'Release notes' }],
      },
      ...FACETS.slice(1),
    ];
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets,
      foldOrder: ['workflow', 'agent', 'startedBy'],
      appliedFilters: [{ key: 'startedBy', value: 'chats', label: 'Started by' }, ...AGENT_APPLIED],
    });
    setBarWidth(644);
    const bar = container.querySelector('.cinder-filter-bar');
    expect(layoutOf(container)).toBe('medium');
    expect(bar?.getAttribute('data-cinder-folded')).toBe('1');
    const chipText = [
      ...container.querySelectorAll('.cinder-filter-bar__row .cinder-filter-bar__chip'),
    ].map((chip) => chip.textContent?.replaceAll(/\s+/g, ' ').trim());
    expect(chipText.some((text) => text?.includes('Workflow'))).toBe(false);
    expect(
      [...container.querySelectorAll('.cinder-filter-bar__chip-remove')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(['Remove filter: Started by: Chats', 'Remove filter: Agent: Tool runner']);
    const menuButton = container.querySelector<HTMLButtonElement>(
      '.cinder-filter-bar__menu-button',
    );
    expect(menuButton?.getAttribute('aria-label')).toBe('Filter');
    menuButton?.click();
    flushSync();
    expect(
      [...document.querySelectorAll('.cinder-filter-bar__menu .cinder-filter-bar__menu-label')].map(
        (label) => label.textContent,
      ),
    ).toEqual(['Workflow']);
  });

  test('a folded toggle stays available to uncheck while the medium menu is open', async () => {
    setViewport(768);
    needs = { wide: 1100, medium: 657, 'medium:1': 596, narrow: 300 };
    const changes: string[] = [];
    const { container, rerender } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: [{ type: 'toggle', key: 'missed', label: 'Missed runs' }, ...FACETS],
      foldOrder: ['missed'],
      onFacetChange: (_key: string, value: string) => changes.push(value),
    });
    setBarWidth(644);
    expect(layoutOf(container)).toBe('medium');
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    const checkbox = document.querySelector<HTMLInputElement>(
      '.cinder-filter-bar__menu input[type="checkbox"]',
    )!;
    await fireEvent.click(checkbox);
    expect(changes).toEqual(['true']);
    await rerender({ appliedFilters: [{ key: 'missed', value: 'true', label: 'Missed runs' }] });
    expect(layoutOf(container)).toBe('medium');
    expect(checkbox.isConnected).toBe(true);
    expect(checkbox.checked).toBe(true);
    await fireEvent.click(checkbox);
    expect(changes).toEqual(['true', '']);
  });

  test('a tablet bar folds to narrow only once every unapplied chip is in the menu', () => {
    setViewport(768);
    needs = { wide: 1100, medium: 700, 'medium:1': 680, 'medium:2': 660, narrow: 300 };
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
      foldOrder: ['agent', 'startedBy'],
    });
    setBarWidth(670);
    expect(layoutOf(container)).toBe('medium');
    expect(container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-folded')).toBe(
      '2',
    );
    expect(container.querySelector('.cinder-filter-bar__row .cinder-filter-bar__chip')).toBeNull();
    setBarWidth(650);
    expect(layoutOf(container)).toBe('narrow');
    setBarWidth(690);
    expect(layoutOf(container)).toBe('medium');
    expect(container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-folded')).toBe(
      '1',
    );
  });

  test('the viewport still narrows a bar that fits', () => {
    setViewport(375);
    const { container } = render(FilterBar, {
      segments: SEGMENTS,
      segmentsLabel: 'Status',
      facets: FACETS,
    });
    setBarWidth(4000);
    expect(layoutOf(container)).toBe('narrow');
  });
});

describe('FilterBar first paint (COR-2772)', () => {
  const css = readFileSync(new URL('./filter-bar.css', import.meta.url), 'utf8');
  const row = '.cinder-filter-bar__row';
  const search = `${row} > .cinder-filter-bar__search`;
  const unmeasured = '.cinder-filter-bar:not([data-cinder-measured])';

  test('a bar the client has not measured wraps, and its search takes its own line instead of shrinking away', () => {
    expect(declarationsFor(css, `${unmeasured} ${row}`).get('flex-wrap')).toBe('wrap');
    const field = declarationsFor(css, `${unmeasured} ${search}`);
    expect(field.get('flex')).toBe('1 1 min(11rem, 100%)');
    expect(field.get('min-inline-size')).toBe('min(11rem, 100%)');
  });

  test('a bar with data-cinder-measured keeps one row and the search field’s own basis', () => {
    expect(declarationsFor(css, row).get('flex-wrap')).toBe('nowrap');
    const field = declarationsFor(css, search);
    expect(field.get('flex')).toBe('1 1 11rem');
    expect(field.get('min-inline-size')).toBe('0');
  });
});

test('the menu remove button shares the chip hit area only under a coarse pointer', () => {
  const css = readFileSync(new URL('./filter-bar.css', import.meta.url), 'utf8');
  const selector = '.cinder-filter-bar__chip-remove';
  const withoutCoarseRules = css.replace(
    /@media \(any-pointer: coarse\) \{(?:[^{}]|\{[^{}]*\})*\}/g,
    '',
  );
  const hitArea = declarationsFor(css, `${selector}::before`);
  expect(hitArea.get('content')).toBe("''");
  expect(hitArea.get('position')).toBe('absolute');
  expect(hitArea.get('inset-block')).toContain('var(--cinder-touch-target-min)');
  expect(declarationsFor(withoutCoarseRules, `${selector}::before`).size).toBe(0);
  expect(declarationsFor(withoutCoarseRules, `button${selector}::before`).size).toBe(0);
});

test('an applied chip changes colour under the pointer, like an unapplied one', () => {
  const css = readFileSync(new URL('./filter-bar.css', import.meta.url), 'utf8');
  const hover = declarationsFor(
    css,
    '.cinder-filter-bar__chip[data-cinder-applied]:not([data-cinder-disabled]):hover',
  );
  expect(hover.get('background')).toBe('var(--cinder-accent-soft-background-hover)');
});

test('a long applied value wraps beside its label, clear of the chip’s edges', () => {
  const css = readFileSync(new URL('./filter-bar.css', import.meta.url), 'utf8');
  const applied = '.cinder-filter-bar__applied';
  expect(declarationsFor(css, `${applied} .cinder-filter-bar__chip-label`).get('flex')).toBe(
    'none',
  );
  expect(
    declarationsFor(css, `${applied} .cinder-filter-bar__chip-trigger`).get('padding-block'),
  ).toBe('var(--cinder-space-1)');
});

test('the applied line holds the room its last chip remove control hit area hangs into on touch', () => {
  const css = readFileSync(new URL('./filter-bar.css', import.meta.url), 'utf8');
  expect(
    atRuleDeclarationsFor(css, 'media', '(any-pointer: coarse)', '.cinder-filter-bar__applied').get(
      'padding-inline-end',
    ),
  ).toBe('var(--cinder-space-4)');
});
