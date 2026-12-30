/// <reference lib="dom" />
/**
 * COR-2012 (B04, rows 04l 10e 10f 10g 45u 52l 52m 53i 53j 60c 60o 60x 70c 70d): the filter bar is
 * one row that never wraps. Wide it draws status segments, facet chips and a search field; medium
 * folds the segments into a "Status: All 19" select and the search into an icon button; narrow
 * keeps the select and a Filter menu.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { flushSync } = await import('svelte');
const { default: FilterBar } =
  await import('@lostgradient/filter-bar/components/filter-bar/filter-bar.svelte');
const { foldableFacetKeys, isCollapsible } =
  await import('@lostgradient/filter-bar/components/filter-bar/filter-bar.utilities.ts');
const { declarationsFor } = await import('@lostgradient/component-tooling/test/css.ts');

const filterBarCss = readFileSync(
  new URL('../../../../filter-bar/src/components/filter-bar/filter-bar.css', import.meta.url),
  'utf8',
);

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

// The Runs list from PageRuns: six status segments that add up to All 19.
const RUN_SEGMENTS = [
  { value: 'all', label: 'All', count: 19 },
  { value: 'waiting', label: 'Waiting on you', count: 2 },
  { value: 'running', label: 'Running', count: 0 },
  { value: 'done', label: 'Done', count: 15 },
  { value: 'failed', label: 'Failed', count: 1 },
  { value: 'canceled', label: 'Canceled', count: 1 },
];

const STARTED_BY = {
  type: 'choice' as const,
  key: 'startedBy',
  label: 'Started by',
  options: [
    { value: 'you', label: 'You', count: 0 },
    { value: 'chats', label: 'Chats', count: 5 },
    { value: 'schedules', label: 'Schedules', count: 4 },
    { value: 'goals', label: 'Goals', count: 8 },
    { value: 'interborough', label: 'Interborough', count: 2 },
    { value: 'workflows', label: 'Workflows', count: 0 },
    { value: 'agents', label: 'Agents', count: 0 },
  ],
};

const AGENT = {
  type: 'choice' as const,
  key: 'agent',
  label: 'Agent',
  multiple: false,
  options: [
    { value: 'assistant', label: 'Assistant' },
    { value: 'tool-runner', label: 'Tool runner' },
  ],
};

const WORKFLOW = {
  type: 'choice' as const,
  key: 'workflow',
  label: 'Workflow',
  options: [
    { value: 'release-notes', label: 'Release notes', count: 1 },
    { value: 'triage-inbox', label: 'Triage inbox', count: 2 },
    { value: 'order-refund', label: 'Order refund', count: 0 },
    { value: 'chat', label: 'Chat with an agent, internal', count: 6 },
    { value: 'goal', label: 'Goal attempts, internal', count: 8 },
    { value: 'tick', label: 'Schedule tick, internal', count: 2 },
  ],
};

const MISSED = {
  type: 'toggle' as const,
  key: 'missed',
  label: 'Missed runs',
  count: 1,
};

const KIND = {
  type: 'select' as const,
  key: 'kind',
  label: 'Kind',
  options: [
    { value: 'fact', label: 'Fact' },
    { value: 'how-to', label: 'How-to' },
  ],
};

const WRITER = {
  type: 'select' as const,
  key: 'writer',
  label: 'Written by',
  placeholder: 'Anyone',
  options: [
    { value: 'you', label: 'You' },
    { value: 'tool-runner', label: 'Tool runner' },
  ],
};

function textOf(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function optionTexts(): string[] {
  return [...document.querySelectorAll('[role="option"]')].map((option) => textOf(option));
}

function chipTrigger(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__chip-trigger'),
  ].find((candidate) => textOf(candidate).startsWith(label));
  if (!button) throw new Error(`no chip for ${label}`);
  return button;
}

describe('FilterBar structure', () => {
  test('is a labelled search landmark that rest attributes cannot override', () => {
    const { container } = render(FilterBar, {
      role: 'presentation',
      'aria-label': 'Run filters',
    } as never);
    const root = container.querySelector('.cinder-filter-bar');
    expect(root?.getAttribute('role')).toBe('search');
    expect(root?.getAttribute('aria-label')).toBe('Run filters');
  });

  test('merges a custom class', () => {
    const { container } = render(FilterBar, { class: 'custom-class' });
    const root = container.querySelector('.cinder-filter-bar');
    expect(root?.classList.contains('custom-class')).toBe(true);
  });

  test('draws one row and no second row of chips or a Clear all button', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      appliedFilters: [{ key: 'agent', value: 'tool-runner', label: 'Agent' }],
    });
    expect(container.querySelectorAll('.cinder-filter-bar__row')).toHaveLength(1);
    expect(container.querySelector('.cinder-filter-bar__chips')).toBeNull();
    expect(textOf(container)).not.toContain('Clear all');
    const rule = filterBarCss.match(/\.cinder-filter-bar__row \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('flex-wrap: nowrap');
  });

  // COR-2772: the server draws the wide form wrapped; the client marks the bar once its layout
  // effect has run, so the one-row declarations take over. The server markup is proven in
  // filter-bar.ssr.integration.test.ts.
  test('marks the root as measured once the client has run its layout, whatever the bar holds', () => {
    const auto = render(FilterBar, {
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
    });
    expect(
      auto.container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-measured'),
    ).toBe('');
    cleanup();

    const forced = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY],
    });
    expect(
      forced.container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-measured'),
    ).toBe('');
    cleanup();

    const nothingToFold = render(FilterBar, { facets: [KIND] });
    expect(
      nothingToFold.container
        .querySelector('.cinder-filter-bar')
        ?.getAttribute('data-cinder-measured'),
    ).toBe('');
  });

  test('omits the search field when searchVisible is false', () => {
    const { container } = render(FilterBar, { searchVisible: false, facets: [KIND] });
    expect(container.querySelector('.cinder-search-field')).toBeNull();
    expect(container.querySelector('.cinder-select')).not.toBeNull();
  });

  test('disables every control', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      disabled: true,
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, MISSED, KIND],
    });
    expect(
      container.querySelector<HTMLButtonElement>('.cinder-filter-bar__chip-trigger')?.disabled,
    ).toBe(true);
    expect(container.querySelector('.cinder-filter-bar__toggle')?.hasAttribute('disabled')).toBe(
      true,
    );
    expect(container.querySelector('.cinder-search-field input')?.hasAttribute('disabled')).toBe(
      true,
    );
    expect(container.querySelector('.cinder-filter-bar')?.hasAttribute('data-disabled')).toBe(true);
  });
});

describe('FilterBar wide layout (rows 10e 60c 70c)', () => {
  test('draws the segments with their counts in their accessible names, then the chips, then search', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      searchPlaceholder: 'Search runs',
    });

    const group = container.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('aria-labelledby')).toBeTruthy();
    const segments = [...container.querySelectorAll('[role="radio"]')].map((segment) =>
      textOf(segment),
    );
    expect(segments.map((text) => text.replace(/,\s*/, ', '))).toEqual([
      'All, 19',
      'Waiting on you, 2',
      'Running, 0',
      'Done, 15',
      'Failed, 1',
      'Canceled, 1',
    ]);
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      'All',
    );

    const order = [...container.querySelector('.cinder-filter-bar__row')!.children].map((child) =>
      child.classList.contains('cinder-filter-bar__chip')
        ? 'chip'
        : child.classList.contains('cinder-segmented-control-container')
          ? 'segments'
          : child.classList.contains('cinder-search-field')
            ? 'search'
            : 'other',
    );
    expect(order.filter((kind) => kind !== 'other')).toEqual([
      'segments',
      'chip',
      'chip',
      'search',
    ]);
    expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.placeholder).toBe(
      'Search runs',
    );
    expect(
      container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-search-position'),
    ).toBe('end');
  });

  test('choosing a segment reports its value and keeps it chosen when uncontrolled', async () => {
    const changes: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      onSegmentChange: (value: string) => changes.push(value),
    });
    await fireEvent.click(container.querySelector('[data-cinder-segment-value="failed"]')!);
    flushSync();
    expect(changes).toEqual(['failed']);
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      'Failed',
    );
  });

  test('a controlled segmentValue wins over a click until the consumer changes it', async () => {
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      segmentValue: 'failed',
    });
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      'Failed',
    );
    await rerender({ segmentValue: 'done' } as never);
    flushSync();
    expect(container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      'Done',
    );
  });

  test('a toggle chip sits beside the segments with a dot and a count, and is not a segment (rows 70c 70d)', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      segmentsLabel: 'Status',
      segments: [
        { value: 'all', label: 'All', count: 4 },
        { value: 'active', label: 'Active', count: 3 },
        { value: 'paused', label: 'Paused', count: 1 },
      ],
      facets: [
        MISSED,
        { type: 'choice', key: 'agent', label: 'Agent', options: [{ value: 'a', label: 'A' }] },
        {
          type: 'choice',
          key: 'workflow',
          label: 'Workflow',
          options: [{ value: 'w', label: 'W' }],
        },
      ],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });

    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(3);
    expect(container.querySelector('.cinder-search-field')).toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>('.cinder-filter-bar__toggle')!;
    expect(textOf(toggle)).toBe('Missed runs 1');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.querySelector('.cinder-filter-bar__dot')?.getAttribute('data-cinder-tone')).toBe(
      'warning',
    );

    const row = [...container.querySelector('.cinder-filter-bar__row')!.children];
    const labels = row.map((child) => textOf(child));
    expect(labels.findIndex((text) => text.startsWith('Missed runs'))).toBeLessThan(
      labels.findIndex((text) => text === 'Agent'),
    );
    expect(labels.findIndex((text) => text === 'Agent')).toBeLessThan(
      labels.findIndex((text) => text === 'Workflow'),
    );

    await fireEvent.click(toggle);
    expect(changes).toEqual([['missed', 'true']]);
  });

  test('an applied toggle is pressed and clicking it reports an empty value', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: [MISSED],
      appliedFilters: [{ key: 'missed', value: 'true', label: 'Missed runs' }],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });
    const toggle = container.querySelector<HTMLButtonElement>('.cinder-filter-bar__toggle')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(toggle);
    expect(changes).toEqual([['missed', '']]);
  });

  test('a toggle at zero still shows its count', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: [{ ...MISSED, count: 0 }],
    });
    expect(textOf(container.querySelector('.cinder-filter-bar__toggle'))).toBe('Missed runs 0');
  });
});

describe('FilterBar choice chips (rows 10e 52l 52m 53i 53j)', () => {
  test('a popover row whose option is marked code is drawn in the monospace face, and its count is not (cinder#1634)', async () => {
    expect(
      declarationsFor(
        filterBarCss,
        '.cinder-filter-bar__option[data-cinder-code] > :first-child',
      ).get('font-family'),
    ).toBe('var(--cinder-font-mono)');
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [
        {
          type: 'choice' as const,
          key: 'model',
          label: 'Model',
          options: [
            { value: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5', code: true, count: 3 },
            { value: 'other', label: 'Other models', count: 1 },
          ],
        },
      ],
    });
    await fireEvent.click(chipTrigger(container, 'Model'));
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );
    const rows = [...document.querySelectorAll('.cinder-filter-bar__option')];
    expect(rows.map((row) => row.hasAttribute('data-cinder-code'))).toEqual([true, false]);
    expect(rows[0]!.lastElementChild?.classList.contains('cinder-filter-bar__option-count')).toBe(
      true,
    );
  });

  test('an unapplied facet is a "+ Started by" add chip that opens a titled checkbox list with counts', async () => {
    const { container } = render(FilterBar, { layout: 'wide', facets: [STARTED_BY] });
    const trigger = chipTrigger(container, 'Started by');
    expect(trigger.closest('.cinder-filter-bar__chip')?.hasAttribute('data-cinder-applied')).toBe(
      false,
    );
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(trigger);
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(textOf(document.querySelector('.cinder-filter-bar__options-title'))).toBe('Started by');
    const rows = [...document.querySelectorAll('.cinder-filter-bar__option')].map((row) =>
      textOf(row),
    );
    expect(rows).toEqual([
      'You 0',
      'Chats 5',
      'Schedules 4',
      'Goals 8',
      'Interborough 2',
      'Workflows 0',
      'Agents 0',
    ]);
    // The first five add up to All 19, and every row's count describes its checkbox.
    const counts = [...document.querySelectorAll('.cinder-filter-bar__option-count')].map((count) =>
      Number(count.textContent),
    );
    expect(counts.slice(0, 5).reduce((sum, count) => sum + count, 0)).toBe(19);
    const checkbox = document.querySelector<HTMLInputElement>('.cinder-filter-bar__option input')!;
    expect(textOf(document.getElementById(checkbox.getAttribute('aria-describedby') ?? ''))).toBe(
      '0',
    );
    expect(textOf(document.querySelector('.cinder-filter-bar__options-footer'))).toContain(
      'Matches any selected',
    );
    expect(textOf(document.querySelector('.cinder-filter-bar__options-footer'))).toContain('Clear');
  });

  test("ticking boxes reports every chosen value in the facet's own order", async () => {
    const changes: [string, readonly string[]][] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [STARTED_BY],
      appliedFilters: [
        { key: 'startedBy', value: 'goals', label: 'Started by', values: ['goals'] },
      ],
      onFacetValuesChange: (key: string, values: readonly string[]) => changes.push([key, values]),
    });
    await fireEvent.click(chipTrigger(container, 'Started by'));
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );

    const chats = [
      ...document.querySelectorAll<HTMLInputElement>('.cinder-filter-bar__option input'),
    ].find((input) => textOf(input.closest('.cinder-filter-bar__option')).startsWith('Chats'))!;
    await fireEvent.click(chats);
    expect(changes).toEqual([['startedBy', ['chats', 'goals']]]);
  });

  test('Clear empties a multiple choice facet and is off while nothing is chosen', async () => {
    const changes: [string, readonly string[]][] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [STARTED_BY],
      appliedFilters: [
        { key: 'startedBy', value: 'chats,goals', label: 'Started by', values: ['chats', 'goals'] },
      ],
      onFacetValuesChange: (key: string, values: readonly string[]) => changes.push([key, values]),
    });
    await fireEvent.click(chipTrigger(container, 'Started by'));
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );
    const clear = document.querySelector<HTMLButtonElement>('.cinder-filter-bar__options-clear')!;
    expect(clear.disabled).toBe(false);
    await fireEvent.click(clear);
    expect(changes).toEqual([['startedBy', []]]);
  });

  test('an applied facet is a tinted chip reading "Started by: Chats, Goals" with an x', async () => {
    const removed: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [STARTED_BY],
      appliedFilters: [
        { key: 'startedBy', value: 'goals,chats', label: 'Started by', values: ['goals', 'chats'] },
      ],
      onFilterRemove: (key: string) => removed.push(key),
    });
    const chip = container.querySelector('.cinder-filter-bar__chip')!;
    expect(chip.hasAttribute('data-cinder-applied')).toBe(true);
    // Read in the facet's own order, whatever order the consumer stored.
    expect(textOf(chip.querySelector('.cinder-filter-bar__chip-trigger'))).toBe(
      'Started by: Chats, Goals',
    );
    const remove = chip.querySelector<HTMLButtonElement>('.cinder-filter-bar__chip-remove')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove filter: Started by: Chats, Goals');
    await fireEvent.click(remove);
    expect(removed).toEqual(['startedBy']);
  });

  test('applied chips are tinted with the accent and drawn after the add chips, in the DOM too', () => {
    const chip =
      filterBarCss.match(/\.cinder-filter-bar__chip\[data-cinder-applied\] \{[^}]*\}/)?.[0] ?? '';
    expect(chip).toContain('var(--cinder-accent-background)');
    expect(chip).not.toContain('order:');
    const base = filterBarCss.match(/\.cinder-filter-bar__chip \{[^}]*\}/)?.[0] ?? '';
    expect(base).toContain('var(--cinder-border-width) dashed');
  });

  test('an applied chip follows the add chips whatever order the facets are listed in (row 53i)', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, WORKFLOW, AGENT],
      appliedFilters: [
        { key: 'workflow', value: 'release-notes', label: 'Workflow', values: ['release-notes'] },
      ],
    });
    const chips = [...container.querySelectorAll('.cinder-filter-bar__chip-trigger')].map(
      (trigger) => textOf(trigger),
    );
    expect(chips).toEqual(['Started by', 'Agent', 'Workflow: Release notes']);
  });

  test('an applied filter no facet draws still gets a chip that removes it', async () => {
    const removed: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [AGENT],
      appliedFilters: [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }],
      onFilterRemove: (key: string) => removed.push(key),
    });
    const chip = container.querySelector('.cinder-filter-bar__chip[data-cinder-static]')!;
    expect(textOf(chip)).toBe('Updated: Last 24 hours');
    await fireEvent.click(chip.querySelector('.cinder-filter-bar__chip-remove')!);
    expect(removed).toEqual(['updated']);
    await waitFor(() =>
      expect(textOf(container.querySelector('[role="status"]'))).toBe(
        '1 active filter: Updated: Last 24 hours',
      ),
    );
  });

  test('removing that filter keeps keyboard focus inside the bar (the Agent chip, then the root)', async () => {
    let applied = [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }];
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      facets: [AGENT],
      appliedFilters: applied,
      onFilterRemove: () => {
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__chip-remove')!);
    await waitFor(() =>
      expect(container.querySelectorAll('.cinder-filter-bar__chip-remove').length).toBe(0),
    );
    await waitFor(() => expect(document.activeElement?.id).toContain('facet-agent'));
    expect(document.activeElement).not.toBe(document.body);
  });

  test('removing it from a bar of only a search field focuses the search field', async () => {
    let applied = [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }];
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      appliedFilters: applied,
      onFilterRemove: () => {
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__chip-remove')!);
    await waitFor(() =>
      expect(
        document.activeElement === container.querySelector('.cinder-search-field__input'),
      ).toBe(true),
    );
  });

  test('removing the last control of all focuses the bar itself rather than the page', async () => {
    let applied = [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }];
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      appliedFilters: applied,
      onFilterRemove: () => {
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__chip-remove')!);
    await waitFor(() =>
      expect(container.querySelectorAll('.cinder-filter-bar__chip-remove').length).toBe(0),
    );
    await waitFor(() =>
      expect(document.activeElement === container.querySelector('[role="search"]')).toBe(true),
    );
  });

  test("removing one of two unlisted filters focuses the other filter's Remove", async () => {
    let applied = [
      { key: 'updated', value: 'Last 24 hours', label: 'Updated' },
      { key: 'owner', value: 'Mina', label: 'Owner' },
    ];
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      appliedFilters: applied,
      onFilterRemove: (key: string) => {
        applied = applied.filter((filter) => filter.key !== key);
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__chip-remove')!);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove filter: Owner: Mina'),
    );
  });

  test('the narrow form names each applied filter on screen, removable, and only there', async () => {
    const removed: string[] = [];
    const { container, rerender } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [AGENT],
      appliedFilters: [{ key: 'agent', value: 'tool-runner', label: 'Agent' }],
      onFilterRemove: (key: string) => removed.push(key),
    });
    const applied = container.querySelector('.cinder-filter-bar__applied')!;
    expect(textOf(applied)).toContain('Agent:');
    await fireEvent.click(applied.querySelector('.cinder-filter-bar__chip-remove')!);
    expect(removed).toEqual(['agent']);
    await rerender({ appliedFilters: [] });
    expect(container.querySelector('.cinder-filter-bar__applied')).toBeNull();
    await rerender({
      layout: 'medium',
      appliedFilters: [{ key: 'agent', value: 'x', label: 'Agent' }],
    });
    expect(container.querySelector('.cinder-filter-bar__applied')).toBeNull();
  });

  test("a narrow chip names a facet's chosen option by its label, never by its value", () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      facets: [KIND, STARTED_BY],
      appliedFilters: [
        { key: KIND.key, value: KIND.options[0]!.value, label: KIND.label },
        { key: STARTED_BY.key, value: STARTED_BY.options[0]!.value, label: STARTED_BY.label },
      ],
    });

    const chips = [...container.querySelectorAll('.cinder-filter-bar__chip-value')];
    expect(chips.map((chip) => textOf(chip))).toEqual([
      KIND.options[0]!.label,
      STARTED_BY.options[0]!.label,
    ]);
  });

  test('in the narrow form that filter is a row in the Filter menu with its own Remove', async () => {
    const removed: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      appliedFilters: [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }],
      onFilterRemove: (key: string) => removed.push(key),
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const remove = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove filter: Updated: Last 24 hours"]',
    )!;
    await fireEvent.click(remove);
    expect(removed).toEqual(['updated']);
  });

  test('removing that row in the Filter menu keeps focus inside the bar', async () => {
    let applied = [{ key: 'updated', value: 'Last 24 hours', label: 'Updated' }];
    const { container, rerender } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      appliedFilters: applied,
      onFilterRemove: () => {
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    await fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove filter: Updated: Last 24 hours"]',
      )!,
    );
    await waitFor(() => expect(document.activeElement === document.body).toBe(false));
    expect(
      container.contains(document.activeElement) ||
        document.querySelector('.cinder-filter-bar__menu')?.contains(document.activeElement),
    ).toBe(true);
  });

  test('focus lands on the add chip after the consumer clears the filter on remove', async () => {
    let applied = [{ key: 'agent', value: 'tool-runner', label: 'Agent' }];
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      facets: [AGENT],
      appliedFilters: applied,
      onFilterRemove: () => {
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__chip-remove')!);
    await waitFor(() => expect(document.activeElement?.id).toContain('facet-agent'));
    expect(textOf(document.activeElement)).toBe('Agent');
  });

  test('a single choice facet lists radio rows and reports the picked value', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [AGENT],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });
    await fireEvent.click(chipTrigger(container, 'Agent'));
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );
    expect(document.querySelector('.cinder-filter-bar__options-footer')).toBeNull();
    const radios = [
      ...document.querySelectorAll<HTMLInputElement>(
        '.cinder-filter-bar__options input[type="radio"]',
      ),
    ];
    expect(radios).toHaveLength(2);
    await fireEvent.click(radios[1]!);
    expect(changes).toEqual([['agent', 'tool-runner']]);
  });

  test('the Workflow popover lists its rows in order with counts that add up to All 19 (row 53j)', async () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT, WORKFLOW],
      appliedFilters: [
        { key: 'workflow', value: 'release-notes', label: 'Workflow', values: ['release-notes'] },
      ],
    });
    // The applied chip reads "Workflow: Release notes", and the add chips are still there.
    expect(textOf(container.querySelector('.cinder-filter-bar__chip[data-cinder-applied]'))).toBe(
      'Workflow: Release notes',
    );
    await fireEvent.click(chipTrigger(container, 'Workflow'));
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__options')).not.toBeNull(),
    );
    expect(textOf(document.querySelector('.cinder-filter-bar__options-title'))).toBe('Workflow');
    const rows = [...document.querySelectorAll('.cinder-filter-bar__option')];
    expect(rows.map((row) => textOf(row))).toEqual([
      'Release notes 1',
      'Triage inbox 2',
      'Order refund 0',
      'Chat with an agent, internal 6',
      'Goal attempts, internal 8',
      'Schedule tick, internal 2',
    ]);
    expect(rows[0]!.querySelector<HTMLInputElement>('input')?.checked).toBe(true);
    const total = rows.reduce(
      (sum, row) =>
        sum + Number(row.querySelector('.cinder-filter-bar__option-count')?.textContent),
      0,
    );
    expect(total).toBe(19);
  });
});

describe('FilterBar select facets (row 45u)', () => {
  test('Kind and Written by are two separate selects that read "Kind: All" and "Written by: Anyone"', async () => {
    const { container } = render(FilterBar, {
      facets: [KIND, WRITER],
      searchPlaceholder: 'Search memories',
    });
    const prefixes = [...container.querySelectorAll('.cinder-select__prefix')].map((prefix) =>
      textOf(prefix),
    );
    expect(prefixes).toEqual(['Kind:', 'Written by:']);
    const values = [...container.querySelectorAll('.cinder-select__value')].map((value) =>
      textOf(value),
    );
    expect(values).toEqual(['All', 'Anyone']);
    expect(container.querySelectorAll('.cinder-select[role="combobox"]')).toHaveLength(2);
    // A bar of selects and a search field starts with the search and stacks in a narrow pane.
    expect(
      container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-search-position'),
    ).toBe('start');
    expect(
      container.querySelector('.cinder-filter-bar')?.hasAttribute('data-cinder-collapsible'),
    ).toBe(false);
    const first = container.querySelector('.cinder-filter-bar__row')!.firstElementChild!;
    expect(first.classList.contains('cinder-search-field')).toBe(true);
  });

  test('opening Kind lists All, Fact and How-to with All current, and a pick reports the value', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      facets: [KIND, WRITER],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });
    await fireEvent.click(container.querySelectorAll('.cinder-select[role="combobox"]')[0]!);
    flushSync();
    expect(optionTexts()).toEqual(['All', 'Fact', 'How-to']);
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain(
      'All',
    );

    await fireEvent.click([...document.querySelectorAll('[role="option"]')][2]!);
    flushSync();
    expect(changes).toEqual([['kind', 'how-to']]);
  });

  test('the Written by list offers Anyone, You and Tool runner', async () => {
    const { container } = render(FilterBar, { facets: [KIND, WRITER] });
    await fireEvent.click(container.querySelectorAll('.cinder-select[role="combobox"]')[1]!);
    flushSync();
    expect(optionTexts()).toEqual(['Anyone', 'You', 'Tool runner']);
  });

  test('picking the clearing row reports an empty value and a select never becomes a chip', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      facets: [KIND],
      appliedFilters: [{ key: 'kind', value: 'fact', label: 'Kind' }],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });
    expect(textOf(container.querySelector('.cinder-select__value'))).toBe('Fact');
    expect(container.querySelector('.cinder-filter-bar__chip')).toBeNull();
    await fireEvent.click(container.querySelector('.cinder-select[role="combobox"]')!);
    flushSync();
    await fireEvent.click([...document.querySelectorAll('[role="option"]')][0]!);
    flushSync();
    expect(changes).toEqual([['kind', '']]);
  });

  test('an option marked code is drawn in the code face in the open list and on the control, and the clearing row is not (cinder#1634)', async () => {
    const textCss = readFileSync(
      new URL('../../../../text/src/components/text/text.css', import.meta.url),
      'utf8',
    );
    expect(
      declarationsFor(textCss, ".cinder-text[data-cinder-variant='code']").get('font-family'),
    ).toBe('var(--cinder-font-mono)');
    const priceVersion = {
      type: 'select' as const,
      key: 'priceVersion',
      label: 'Price version',
      options: [
        { value: 'pv-2026-09', label: 'pv-2026-09', code: true },
        { value: 'pv-2026-11', label: 'pv-2026-11', code: true },
      ],
    };
    const { container } = render(FilterBar, {
      facets: [priceVersion],
      appliedFilters: [{ key: 'priceVersion', value: 'pv-2026-09', label: 'Price version' }],
    });
    const control = container.querySelector('.cinder-select[role="combobox"]')!;
    const value = control.querySelector('.cinder-select__value');
    expect(value?.hasAttribute('data-cinder-code')).toBe(true);
    expect(textOf(value?.querySelector('.cinder-text[data-cinder-variant="code"]'))).toBe(
      'pv-2026-09',
    );

    await fireEvent.click(control);
    flushSync();
    const labels = [...document.querySelectorAll('[role="option"] .cinder-select__option-label')];
    // Text's middle cut draws an identifier twice (the cut copy and the whole), so match by containment.
    expect(labels).toHaveLength(3);
    expect(textOf(labels[0])).toBe('All');
    expect(textOf(labels[1])).toContain('pv-2026-09');
    expect(textOf(labels[2])).toContain('pv-2026-11');
    expect(
      labels.map(
        (label) => label.querySelector('.cinder-text[data-cinder-variant="code"]') !== null,
      ),
    ).toEqual([false, true, true]);
  });

  test('a facet holding a value reads as applied, in the accent tone, and one at its clearing row does not (cinder#1631)', () => {
    const { container } = render(FilterBar, {
      facets: [KIND, WRITER],
      appliedFilters: [{ key: 'kind', value: 'fact', label: 'Kind' }],
    });
    const [kind, writer] = [...container.querySelectorAll('.cinder-filter-bar__select')];
    const kindControl = kind!.querySelector('.cinder-select[role="combobox"]')!;
    const writerControl = writer!.querySelector('.cinder-select[role="combobox"]')!;
    expect(textOf(kindControl.querySelector('.cinder-select__value'))).toBe('Fact');
    expect(kind!.getAttribute('data-cinder-tone')).toBe('accent');
    expect(kindControl.hasAttribute('data-cinder-applied')).toBe(true);
    expect(textOf(writerControl.querySelector('.cinder-select__value'))).toBe('Anyone');
    expect(writer!.hasAttribute('data-cinder-tone')).toBe(false);
    expect(writerControl.hasAttribute('data-cinder-applied')).toBe(false);
  });

  test('a facet the parent clears drops its accent and applied mark (cinder#1631)', async () => {
    const result = render(FilterBar, {
      facets: [KIND],
      appliedFilters: [{ key: 'kind', value: 'fact', label: 'Kind' }],
    });
    const field = result.container.querySelector('.cinder-filter-bar__select')!;
    expect(field.getAttribute('data-cinder-tone')).toBe('accent');
    await result.rerender({ facets: [KIND], appliedFilters: [] });
    flushSync();
    const control = field.querySelector('.cinder-select[role="combobox"]')!;
    expect(textOf(control.querySelector('.cinder-select__value'))).toBe('All');
    expect(field.hasAttribute('data-cinder-tone')).toBe(false);
    expect(control.hasAttribute('data-cinder-applied')).toBe(false);
  });

  test('a custom facet renders its snippet with the value and the bar-level disabled state', () => {
    const received: unknown[] = [];
    const control = createRawSnippet((arguments_: () => { value: string; disabled: boolean }) => {
      received.push(arguments_());
      return { render: () => '<span data-testid="custom">custom</span>', setup: () => {} };
    });
    const { container } = render(FilterBar, {
      facets: [{ type: 'custom', key: 'range', label: 'Range', control }],
      appliedFilters: [{ key: 'range', value: 'week', label: 'Range' }],
      disabled: true,
    });
    expect(container.querySelector('[data-testid="custom"]')).not.toBeNull();
    expect(received[0]).toMatchObject({ value: 'week', disabled: true });
  });
});

describe('FilterBar menu-only facets (COR-2535)', () => {
  const control = createRawSnippet(() => ({
    render: () => '<input data-testid="custom" />',
    setup: () => {},
  }));
  const STEP = {
    type: 'custom' as const,
    key: 'step',
    label: 'Failed at step',
    menuOnly: true,
    control,
  };
  const RETRYING = { type: 'toggle' as const, key: 'retrying', label: 'Retrying', menuOnly: true };

  function menuRows(): string[] {
    return [...document.querySelectorAll('.cinder-filter-bar__menu-row')].map((row) =>
      textOf(row.querySelector('.cinder-filter-bar__menu-label') ?? row),
    );
  }

  test.each(['wide', 'medium'] as const)(
    'in the %s layout they draw no control in the row, only one Filter icon button, and the menu holds them',
    async (layout) => {
      const { container } = render(FilterBar, {
        layout,
        searchVisible: false,
        segments: RUN_SEGMENTS,
        segmentsLabel: 'Status',
        facets: [STARTED_BY, STEP, RETRYING],
      });
      // The chip is still in the row; the menu-only toggle and custom control are not.
      expect(chipTrigger(container, 'Started by')).toBeTruthy();
      expect(container.querySelector('[data-testid="custom"]')).toBeNull();
      expect(container.querySelector('.cinder-filter-bar__toggle')).toBeNull();
      const buttons = container.querySelectorAll('.cinder-filter-bar__menu-button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]?.getAttribute('aria-label')).toBe('Filter');

      await fireEvent.click(buttons[0]!);
      flushSync();
      expect(menuRows()).toEqual(['Failed at step', 'Retrying']);
    },
  );

  test('no menu-only facet means no Filter button in the wide row, and none of them is foldable', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: [STARTED_BY],
    });
    expect(container.querySelector('.cinder-filter-bar__menu-button')).toBeNull();
    expect(foldableFacetKeys([STARTED_BY, STEP, RETRYING], new Set(), [])).toEqual(['startedBy']);
  });

  test('a menu-only facet that has a value is a removable chip in the row, named with its value', async () => {
    const removed: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: [STEP, RETRYING],
      appliedFilters: [
        { key: 'step', value: 'charge-card', label: 'Failed at step' },
        { key: 'retrying', value: 'Yes', label: 'Retrying' },
      ],
      onFilterRemove: (key: string) => removed.push(key),
    });
    const chips = [...container.querySelectorAll('.cinder-filter-bar__chip[data-cinder-applied]')];
    expect(chips.map((chip) => textOf(chip))).toEqual([
      'Failed at step: charge-card',
      'Retrying: Yes',
    ]);
    await fireEvent.click(
      container.querySelector('[aria-label="Remove filter: Failed at step: charge-card"]')!,
    );
    expect(removed).toEqual(['step']);
  });

  test('the narrow form keeps every facet in its one menu, menu-only or not', async () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      searchVisible: false,
      facets: [STARTED_BY, STEP, RETRYING],
    });
    await fireEvent.click(container.querySelector<HTMLButtonElement>('[aria-label="Filter"]')!);
    flushSync();
    expect(menuRows()).toEqual(['Started by', 'Failed at step', 'Retrying']);
    await fireEvent.click(
      [...document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row')].find(
        (row) => textOf(row).includes('Failed at step'),
      )!,
    );
    flushSync();
    expect(document.querySelector('[data-testid="custom"]')).not.toBeNull();
  });

  test('a bar whose only chips are menu-only does not collapse by its chips', () => {
    expect(isCollapsible({ segments: [], facets: [STEP, RETRYING] })).toBe(false);
    expect(isCollapsible({ segments: [], facets: [STARTED_BY, RETRYING] })).toBe(true);
  });
});

describe('FilterBar custom facets', () => {
  test('a custom facet is a row of its own in the Filter menu, which names it by its row', async () => {
    const control = createRawSnippet(() => ({
      render: () => '<input data-testid="custom" />',
      setup: () => {},
    }));
    const { container } = render(FilterBar, {
      layout: 'narrow',
      searchVisible: false,
      facets: [{ type: 'custom', key: 'step', label: 'Failed at step', control }],
    });
    await fireEvent.click(container.querySelector<HTMLButtonElement>('[aria-label="Filter"]')!);
    flushSync();
    await fireEvent.click(
      [...document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row')].find(
        (row) => textOf(row).includes('Failed at step'),
      )!,
    );
    flushSync();
    expect(document.querySelector('[data-testid="custom"]')).not.toBeNull();
  });
});

describe('FilterBar appliedPlacement (COR-2815)', () => {
  const STATUS = {
    type: 'choice' as const,
    key: 'status',
    label: 'Status',
    multiple: false,
    options: [{ value: 'failed', label: 'Failed' }],
  };
  const TYPE = {
    type: 'choice' as const,
    key: 'type',
    label: 'Type',
    multiple: false,
    options: [{ value: 'chat', label: 'Chat' }],
  };
  const KIND_CHIP = {
    type: 'choice' as const,
    key: 'kindChip',
    label: 'Kind',
    options: [{ value: 'fact', label: 'Fact' }],
  };
  const STARTED = { type: 'toggle' as const, key: 'started', label: 'Started' };
  const workflowId = createRawSnippet(() => ({
    render: () => '<input aria-label="Workflow ID" />',
    setup: () => {},
  }));
  const WORKFLOW_ID = {
    type: 'custom' as const,
    key: 'workflowId',
    label: 'Workflow ID',
    control: workflowId,
  };
  const FACETS = [STATUS, TYPE, KIND_CHIP, STARTED, WORKFLOW_ID];
  const TYPE_APPLIED = { key: 'type', value: 'chat', label: 'Type' };
  const STATUS_APPLIED = { key: 'status', value: 'failed', label: 'Status' };
  const KIND_APPLIED = { key: 'kindChip', value: 'fact', label: 'Kind', values: ['fact'] };

  /** What each control of the row reads, in DOM order. */
  function rowOrder(container: HTMLElement): string[] {
    return [
      ...container.querySelectorAll(
        '.cinder-filter-bar__row .cinder-filter-bar__chip, .cinder-filter-bar__row .cinder-filter-bar__toggle, .cinder-filter-bar__row .cinder-filter-bar__facet',
      ),
    ].map((control) => {
      const field = control.querySelector('input');
      return field === null ? textOf(control) : (field.getAttribute('aria-label') ?? '');
    });
  }

  test('leads with every applied filter in appliedFilters order, then the add chips, then the controls', async () => {
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      appliedPlacement: 'leading',
      facets: FACETS,
      appliedFilters: [TYPE_APPLIED, STATUS_APPLIED],
    });
    expect(
      container.querySelector('.cinder-filter-bar')?.getAttribute('data-cinder-applied-placement'),
    ).toBe('leading');
    expect(rowOrder(container)).toEqual([
      'Type: Chat',
      'Status: Failed',
      'Kind',
      'Started',
      'Workflow ID',
    ]);
    // A filter that is newly applied lands where appliedFilters puts it.
    await rerender({ appliedFilters: [TYPE_APPLIED, STATUS_APPLIED, KIND_APPLIED] } as never);
    flushSync();
    expect(rowOrder(container)).toEqual([
      'Type: Chat',
      'Status: Failed',
      'Kind: Fact',
      'Started',
      'Workflow ID',
    ]);
  });

  test('an applied toggle, a filter no facet draws and a menu-only facet lead too, in appliedFilters order', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      appliedPlacement: 'leading',
      facets: [KIND_CHIP, STARTED, { ...WORKFLOW_ID, menuOnly: true }, KIND],
      appliedFilters: [
        { key: 'workflowId', value: 'wf_1', label: 'Workflow ID' },
        { key: 'updated', value: 'Last 24 hours', label: 'Updated' },
        { key: 'started', value: 'true', label: 'Started' },
      ],
    });
    expect(
      [
        ...container.querySelectorAll(
          '.cinder-filter-bar__row .cinder-filter-bar__chip, .cinder-filter-bar__row .cinder-filter-bar__toggle, .cinder-filter-bar__row .cinder-filter-bar__facet',
        ),
      ].map((control) => textOf(control)),
    ).toEqual([
      'Workflow ID: wf_1',
      'Updated: Last 24 hours',
      'Started',
      'Kind',
      // The select facet, last: its label is read to assistive technology ahead of its value.
      'Kind Kind: All',
    ]);
  });

  test('draws the default order without the prop, and no marker on the root', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: FACETS,
      appliedFilters: [TYPE_APPLIED, STATUS_APPLIED],
    });
    expect(
      container.querySelector('.cinder-filter-bar')?.hasAttribute('data-cinder-applied-placement'),
    ).toBe(false);
    expect(rowOrder(container)).toEqual([
      'Kind',
      'Started',
      'Workflow ID',
      'Status: Failed',
      'Type: Chat',
    ]);
  });

  test('a chip that gains a value keeps its open popover', async () => {
    const { container, rerender } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      appliedPlacement: 'leading',
      facets: [KIND_CHIP, STATUS],
      appliedFilters: [STATUS_APPLIED],
    });
    const trigger = chipTrigger(container, 'Kind');
    await fireEvent.click(trigger);
    flushSync();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await rerender({ appliedFilters: [STATUS_APPLIED, KIND_APPLIED] } as never);
    flushSync();
    const after = chipTrigger(container, 'Kind');
    expect(after).toBe(trigger);
    expect(after.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('FilterBar pressed toggle (COR-2535)', () => {
  test('is a quiet tint with its tone dot as the one mark, and no check', () => {
    const rule =
      /\.cinder-filter-bar \.cinder-chip\.cinder-filter-bar__toggle\[aria-pressed='true'\]\s*\{([^}]*)\}/.exec(
        filterBarCss,
      );
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toMatch(/background:\s*var\(--cinder-status-warning-background\)/);
    expect(rule?.[1]).toMatch(/border-color:\s*var\(--cinder-status-warning-border\)/);
    expect(rule?.[1]).not.toMatch(/-solid|-contrast/);
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar \.cinder-filter-bar__toggle\[aria-pressed='true'\] \.cinder-chip__check\s*\{\s*display:\s*none/,
    );
    // The dot keeps its tone while pressed, instead of taking the fill's text colour.
    expect(filterBarCss).not.toMatch(/__toggle\[aria-pressed='true'\] \.cinder-filter-bar__dot/);
  });

  test('a pressed toggle still carries aria-pressed and its dot', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchVisible: false,
      facets: [MISSED],
      appliedFilters: [{ key: 'missed', value: 'true', label: 'Missed runs' }],
    });
    const toggle = container.querySelector('.cinder-filter-bar__toggle');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    expect(toggle?.querySelector('.cinder-filter-bar__dot')).not.toBeNull();
  });
});

describe('FilterBar medium layout (row 10f)', () => {
  test('folds the segments into a "Status: All 19" select, keeps the chips and turns search into an icon button', async () => {
    const changes: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'medium',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      onSegmentChange: (value: string) => changes.push(value),
    });
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    expect(
      container
        .querySelector('.cinder-select[role="combobox"]')
        ?.hasAttribute('data-cinder-compact-touch'),
    ).toBe(true);
    expect(textOf(container.querySelector('.cinder-select__prefix'))).toBe('Status:');
    expect(textOf(container.querySelector('.cinder-select__value'))).toBe('All 19');
    expect(
      [...container.querySelectorAll('.cinder-filter-bar__chip-trigger')].map((trigger) =>
        textOf(trigger),
      ),
    ).toEqual(['Started by', 'Agent']);
    expect(container.querySelector('.cinder-search-field')).toBeNull();
    expect(container.querySelector('button[aria-label="Search"]')).not.toBeNull();

    await fireEvent.click(container.querySelector('.cinder-select[role="combobox"]')!);
    flushSync();
    expect(optionTexts()).toEqual([
      'All 19',
      'Waiting on you 2',
      'Running 0',
      'Done 15',
      'Failed 1',
      'Canceled 1',
    ]);
    await fireEvent.click([...document.querySelectorAll('[role="option"]')][4]!);
    flushSync();
    expect(changes).toEqual(['failed']);
  });

  test('the select reads the chosen segment, such as "Status: Problems 1"', () => {
    const { container } = render(FilterBar, {
      layout: 'medium',
      segmentsLabel: 'Status',
      segments: [
        { value: 'all', label: 'All', count: 3 },
        { value: 'problems', label: 'Problems', count: 1 },
      ],
      segmentValue: 'problems',
      facets: [
        {
          type: 'choice',
          key: 'starts',
          label: 'Starts',
          options: [{ value: 'a', label: 'On a schedule' }],
        },
      ],
    });
    expect(textOf(container.querySelector('.cinder-select__value'))).toBe('Problems 1');
  });

  test('the search icon opens a popover holding the search field', async () => {
    const queries: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'medium',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      onSearchChange: (query: string) => queries.push(query),
    });
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Search"]')!;
    await fireEvent.click(button);
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-search-field input')).not.toBeNull(),
    );
    const input = document.querySelector<HTMLInputElement>('.cinder-search-field input')!;
    await fireEvent.input(input, { target: { value: 'refund' } });
    expect(queries).toEqual(['refund']);
  });

  test('a filtered-to-nothing bar keeps the "Status: All 0" select and its applied chip (row 60x)', () => {
    const { container } = render(FilterBar, {
      layout: 'medium',
      segmentsLabel: 'Status',
      segments: [
        { value: 'all', label: 'All', count: 0 },
        { value: 'paused', label: 'Paused', count: 0 },
      ],
      facets: [
        {
          type: 'choice',
          key: 'starts',
          label: 'Starts',
          multiple: false,
          options: [{ value: 'schedule', label: 'On a schedule' }],
        },
      ],
      appliedFilters: [{ key: 'starts', value: 'schedule', label: 'Starts' }],
    });
    expect(textOf(container.querySelector('.cinder-select__value'))).toBe('All 0');
    const chip = container.querySelector('.cinder-filter-bar__chip[data-cinder-applied]');
    expect(textOf(chip)).toBe('Starts: On a schedule');
    expect(chip?.querySelector('.cinder-filter-bar__chip-remove')).not.toBeNull();
  });
});

describe('FilterBar menu label (COR-2819)', () => {
  test.each([
    { layout: 'medium', menuLabel: undefined, count: 1, name: 'Filter', text: '', badge: '' },
    { layout: 'narrow', menuLabel: undefined, count: 0, name: 'Filter', text: 'Filter', badge: '' },
    {
      layout: 'narrow',
      menuLabel: undefined,
      count: 1,
      name: 'Filter, 1 applied',
      text: 'Filter',
      badge: '1',
    },
    ...(['', '   '] as const).flatMap((menuLabel) =>
      ([0, 1] as const).flatMap((count) => [
        { layout: 'medium' as const, menuLabel, count, name: 'Filter', text: '', badge: '' },
        {
          layout: 'narrow' as const,
          menuLabel,
          count,
          name: count ? 'Filter, 1 applied' : 'Filter',
          text: 'Filter',
          badge: count ? '1' : '',
        },
      ]),
    ),
    ...(['medium', 'narrow'] as const).flatMap((layout) => [
      {
        layout,
        menuLabel: 'Add filter',
        count: 0,
        name: 'Add filter',
        text: 'Add filter',
        badge: '',
      },
      {
        layout,
        menuLabel: 'Add filter',
        count: 1,
        name: 'Add filter, 1 applied',
        text: 'Add filter',
        badge: '1',
      },
    ]),
  ] as const)(
    'renders the $layout trigger as "$name" ($count applied)',
    ({ layout, menuLabel, count, name, text, badge }) => {
      const { getByRole, container } = render(FilterBar, {
        layout,
        ...(menuLabel === undefined ? {} : { menuLabel }),
        facets: [AGENT, { type: 'toggle', key: 'missed', label: 'Missed runs', menuOnly: true }],
        appliedFilters: count > 0 ? [{ key: 'agent', value: 'tool-runner', label: 'Agent' }] : [],
      });
      const button = getByRole('button', { name: new RegExp(`^${name}$`, 'u') });
      expect(container.querySelector('.cinder-filter-bar__menu-button')).toBe(button);
      expect(button.hasAttribute('data-cinder-icon-only')).toBe(text === '');
      expect(button.querySelector('.cinder-button__icon svg')).not.toBeNull();
      const countBadge = button.querySelector('.cinder-filter-bar__menu-count');
      expect(textOf(button)).toBe(`${text} ${badge}`.trim());
      if (badge) {
        expect(countBadge?.getAttribute('aria-hidden')).toBe('true');
        expect(textOf(countBadge)).toBe(badge);
      } else {
        expect(countBadge).toBeNull();
      }
    },
  );
});

describe('FilterBar narrow layout (rows 04l 10g)', () => {
  test('shows only the Status select and a Filter button', () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
    });
    expect(textOf(container.querySelector('.cinder-select__prefix'))).toBe('Status:');
    expect(textOf(container.querySelector('.cinder-select__value'))).toBe('All 19');
    expect(container.querySelector('.cinder-filter-bar__chip')).toBeNull();
    expect(container.querySelector('.cinder-search-field')).toBeNull();
    const button = container.querySelector<HTMLButtonElement>('.cinder-filter-bar__menu-button')!;
    expect(textOf(button)).toBe('Filter');
    expect(button.getAttribute('aria-label')).toBe('Filter');
    expect(
      container
        .querySelector('.cinder-select[role="combobox"]')
        ?.getAttribute('data-cinder-compact-touch'),
    ).toBe('');
    const controls = [...container.querySelector('.cinder-filter-bar__row')!.children].filter(
      (child) => textOf(child) !== '',
    );
    expect(controls).toHaveLength(2);
  });

  test('the narrow form keeps a visible Search button beside Filter so a phone can see the bar searches', () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY],
    });
    const row = container.querySelector('.cinder-filter-bar__row')!;
    expect(row.querySelector('button[aria-label="Search"]')).not.toBeNull();
    expect(row.querySelector('.cinder-filter-bar__menu-button')).not.toBeNull();
  });

  test('the narrow form draws no Search button when searchVisible is false', () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      searchVisible: false,
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY],
    });
    expect(container.querySelector('button[aria-label="Search"]')).toBeNull();
  });

  test('the Filter menu holds every chip and Search, and a row opens its options in place', async () => {
    const changes: [string, readonly string[]][] = [];
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      onFacetValuesChange: (key: string, values: readonly string[]) => changes.push([key, values]),
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const rows = [...document.querySelectorAll('.cinder-filter-bar__menu-row')].map((row) =>
      textOf(row),
    );
    // A facet with no value reads "Any", so a closed row still says what it holds.
    expect(rows).toEqual(['Started by Any', 'Agent Any', 'Search']);

    await fireEvent.click(
      document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row')[0]!,
    );
    flushSync();
    expect(document.querySelectorAll('.cinder-filter-bar__option')).toHaveLength(7);
    // The row's own words are the title, so the section draws none of its own.
    expect(document.querySelector('.cinder-filter-bar__options-title')).toBeNull();
    const chats = [
      ...document.querySelectorAll<HTMLInputElement>('.cinder-filter-bar__option input'),
    ][1]!;
    await fireEvent.click(chats);
    expect(changes).toEqual([['startedBy', ['chats']]]);
  });

  test('the Filter menu ends with Done, offers Clear all only when something is set, and marks the chosen option', async () => {
    const removed: string[] = [];
    const { container, rerender } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      onFilterRemove: (key: string) => removed.push(key),
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    expect(document.querySelector('.cinder-filter-bar__menu-clear')).toBeNull();
    // Every facet row says it opens, and nothing is chosen yet.
    expect(
      document.querySelectorAll('.cinder-filter-bar__menu-row .cinder-filter-bar__menu-chevron')
        .length,
    ).toBeGreaterThan(1);

    await rerender({ appliedFilters: [{ key: 'startedBy', value: 'chats', label: 'Started by' }] });
    flushSync();
    await fireEvent.click(
      document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row')[0]!,
    );
    flushSync();
    expect(
      document.querySelectorAll('.cinder-filter-bar__option[data-cinder-selected]'),
    ).toHaveLength(1);

    await fireEvent.click(document.querySelector('.cinder-filter-bar__menu-clear')!);
    await waitFor(() => expect(removed).toEqual(['startedBy']));

    await fireEvent.click(document.querySelector('.cinder-filter-bar__menu-done')!);
    flushSync();
    await waitFor(() =>
      expect(document.querySelector('.cinder-filter-bar__menu')?.outerHTML ?? null).toBeNull(),
    );
  });

  test('the Search row opens the search field', async () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [AGENT],
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const search = [
      ...document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row'),
    ].find((row) => textOf(row) === 'Search')!;
    expect(search.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(search);
    flushSync();
    expect(search.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.querySelector('.cinder-filter-bar__menu .cinder-search-field input'),
    ).not.toBeNull();
  });

  test('the Filter button counts the applied filters and the menu rows say what they hold', async () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [STARTED_BY, AGENT],
      appliedFilters: [
        { key: 'startedBy', value: 'chats,goals', label: 'Started by', values: ['chats', 'goals'] },
        { key: 'agent', value: 'tool-runner', label: 'Agent' },
      ],
    });
    const button = container.querySelector<HTMLButtonElement>('.cinder-filter-bar__menu-button')!;
    expect(button.getAttribute('aria-label')).toBe('Filter, 2 applied');
    await fireEvent.click(button);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const rows = [...document.querySelectorAll('.cinder-filter-bar__menu-row')].map((row) =>
      textOf(row),
    );
    expect(rows).toEqual(['Started by Chats, Goals', 'Agent Tool runner', 'Search']);
  });

  test('an applied single choice clears from its folded menu and returns focus to its row', async () => {
    let applied = [{ key: 'agent', value: 'tool-runner', label: 'Agent' }];
    const removed: string[] = [];
    const { container, rerender } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [AGENT],
      appliedFilters: applied,
      onFilterRemove: (key: string) => {
        removed.push(key);
        applied = [];
        void rerender({ appliedFilters: applied } as never);
      },
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const agent = [
      ...document.querySelectorAll<HTMLButtonElement>('.cinder-filter-bar__menu-row'),
    ].find((row) => textOf(row) === 'Agent Tool runner')!;
    await fireEvent.click(agent);
    const clear = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear Agent filter"]',
    )!;
    expect(clear).not.toBeNull();
    await fireEvent.click(clear);
    await waitFor(() => expect(removed).toEqual(['agent']));
    await waitFor(() => expect(document.activeElement === agent).toBe(true));
    expect(document.querySelector('.cinder-filter-bar__options-footer')).toBeNull();
  });

  test('a select facet in the menu reports the empty value when its clearing row is chosen', async () => {
    const changes: [string, string][] = [];
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [KIND],
      appliedFilters: [{ key: 'kind', value: 'fact', label: 'Kind' }],
      onFacetChange: (key: string, value: string) => changes.push([key, value]),
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    await fireEvent.click(
      document.querySelector<HTMLButtonElement>('.cinder-filter-bar__menu-row')!,
    );
    flushSync();
    const radios = [
      ...document.querySelectorAll<HTMLInputElement>(
        '.cinder-filter-bar__menu input[type="radio"]',
      ),
    ];
    expect(radios).toHaveLength(3);
    expect(radios[1]!.checked).toBe(true);
    await fireEvent.click(radios[0]!);
    expect(changes).toEqual([['kind', '']]);
  });
});

describe('FilterBar menu rows (COR-2817)', () => {
  const region = {
    type: 'select' as const,
    key: 'region',
    label: 'Region',
    options: [{ value: 'west', label: 'West' }],
  };
  const workflow = {
    type: 'custom' as const,
    key: 'workflowId',
    label: 'Workflow ID',
    control: createRawSnippet(() => ({ render: () => '<input />' })),
  };

  test('the remove button clears a select without opening its section', async () => {
    const removed: string[] = [];
    const { container, rerender } = render(FilterBar, {
      layout: 'narrow',
      facets: [region, AGENT],
      appliedFilters: [{ key: 'region', value: 'west', label: 'Region' }],
      onFilterRemove: (key: string) => removed.push(key),
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    const section = document.querySelector('.cinder-filter-bar__menu-section')!;
    const row = section.querySelector('button[aria-expanded]')!;
    const remove = section.querySelector('button[aria-label="Remove filter: Region: West"]')!;
    expect(remove.classList.contains('cinder-filter-bar__chip-remove')).toBe(true);
    await fireEvent.click(remove);
    expect(removed).toEqual(['region']);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(section.querySelector('.cinder-filter-bar__menu-body')).toBeNull();
    await rerender({ appliedFilters: [] });
    expect(section.querySelector('.cinder-filter-bar__chip-remove')).toBeNull();
    expect(textOf(row)).toBe('Region Any');
  });

  // A custom row can be a setting, not a filter: a live switch is on or off, and "Any" says nothing
  // about it. The row says what the control is set to.
  test('a custom row names its setting in place of Any', async () => {
    const live = { ...workflow, key: 'live', label: 'Live updates', summary: 'Off' };
    const { container, rerender } = render(FilterBar, { layout: 'narrow', facets: [region, live] });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    const row = () =>
      [...document.querySelectorAll('.cinder-filter-bar__menu-row')].find((candidate) =>
        textOf(candidate).startsWith('Live updates'),
      )!;
    expect(textOf(row())).toBe('Live updates Off');
    await rerender({ facets: [region, { ...live, summary: 'On' }] });
    expect(textOf(row())).toBe('Live updates On');
  });

  test.each(['narrow', 'medium'] as const)(
    'the %s menu checks and clears a toggle in place',
    async (layout) => {
      const changes: [string, string][] = [];
      const { container, rerender } = render(FilterBar, {
        layout,
        facets: [AGENT, { type: 'toggle', key: 'missed', label: 'Missed runs', menuOnly: true }],
        onFacetChange: (key: string, value: string) => changes.push([key, value]),
      });
      await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
      const checkbox = document.querySelector<HTMLInputElement>(
        '.cinder-filter-bar__menu input[type="checkbox"]',
      )!;
      const row = checkbox.closest('.cinder-filter-bar__menu-section')!;
      expect(
        row.querySelector('[aria-controls], [aria-expanded], .cinder-filter-bar__chip-remove'),
      ).toBeNull();
      await fireEvent.click(checkbox);
      expect(changes).toEqual([['missed', 'true']]);
      await rerender({ appliedFilters: [{ key: 'missed', label: 'Missed runs', value: 'true' }] });
      expect(checkbox.checked).toBe(true);
      await fireEvent.click(checkbox);
      expect(changes).toEqual([
        ['missed', 'true'],
        ['missed', ''],
      ]);
      expect(
        row.querySelector('.cinder-filter-bar__menu-body, .cinder-filter-bar__chip-remove'),
      ).toBeNull();
    },
  );

  test.each([
    { key: 'workflowId', label: 'Workflow ID' },
    { key: 'external', label: 'External ID' },
  ])('names an applied filter with key $key once', async ({ key, label }) => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      facets: [workflow, AGENT],
      appliedFilters: [{ key, value: 'daily-report', label }],
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    const rows = [...document.querySelectorAll('.cinder-filter-bar__menu-section')].filter((row) =>
      textOf(row).includes(label),
    );
    expect(rows).toHaveLength(1);
    expect(
      rows[0]?.querySelector(`[aria-label="Remove filter: ${label}: daily-report"]`),
    ).not.toBeNull();
    expect(rows[0]?.querySelector('button[aria-expanded]') !== null).toBe(key === workflow.key);
  });

  test.each([
    {
      placement: undefined,
      order: ['Agent', 'Workflow ID', 'Region', 'Updated', 'Search'],
    } as const,
    {
      placement: 'leading',
      order: ['Updated', 'Region', 'Workflow ID', 'Agent', 'Search'],
    } as const,
  ])('orders the narrow menu with appliedPlacement=$placement', async ({ placement, order }) => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      facets: [AGENT, workflow, region],
      ...(placement === undefined ? {} : { appliedPlacement: placement }),
      appliedFilters: [
        { key: 'updated', value: 'Today', label: 'Updated' },
        { key: 'region', value: 'west', label: 'Region' },
        { key: 'workflowId', value: 'daily-report', label: 'Workflow ID' },
      ],
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    expect([...document.querySelectorAll('.cinder-filter-bar__menu-label')].map(textOf)).toEqual([
      ...order,
    ]);
  });
});

describe('FilterBar segmentsLabel (COR-2761)', () => {
  test('names the radio group and prefixes the collapsed select with the label it is given', () => {
    const wide = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Show',
    });
    expect(wide.getByRole('radiogroup', { name: 'Show' })).toBeTruthy();
    expect(wide.queryByRole('radiogroup', { name: 'Status' })).toBeNull();
    cleanup();

    const medium = render(FilterBar, {
      layout: 'medium',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Show',
    });
    expect(textOf(medium.container.querySelector('.cinder-select__prefix'))).toBe('Show:');
    expect(medium.getByRole('combobox', { name: 'Show' })).toBeTruthy();
  });

  test('refuses segments with no label, or an empty one, instead of naming them Status', () => {
    const message = 'FilterBar requires a non-empty segmentsLabel when segments are passed.';
    expect(() => render(FilterBar, { segments: RUN_SEGMENTS } as never)).toThrow(message);
    expect(() => render(FilterBar, { segments: RUN_SEGMENTS, segmentsLabel: '  ' })).toThrow(
      message,
    );
    expect(() => render(FilterBar, { segments: [] } as never)).toThrow(message);
  });

  test('a bar with no segments needs no label', () => {
    const { container } = render(FilterBar, { facets: [STARTED_BY] });
    expect(container.querySelector('.cinder-filter-bar')).not.toBeNull();
  });
});

describe('FilterBar live region', () => {
  test('stays in the DOM, empty, while nothing is applied', () => {
    const { container } = render(FilterBar, { layout: 'wide', facets: [STARTED_BY, AGENT] });
    const region = container.querySelector('[role="status"]');
    expect(region).not.toBeNull();
    expect(textOf(region)).toBe('');
  });

  test('announces the count and the values once filters are applied', async () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      facets: [STARTED_BY, AGENT],
      appliedFilters: [
        { key: 'startedBy', value: 'chats,goals', label: 'Started by', values: ['chats', 'goals'] },
        { key: 'agent', value: 'tool-runner', label: 'Agent' },
      ],
    });
    await waitFor(() =>
      expect(textOf(container.querySelector('[role="status"]'))).toBe(
        '2 active filters: Started by: Chats, Goals, Agent: Tool runner',
      ),
    );
  });
});

describe('FilterBar search', () => {
  test('is uncontrolled until a searchQuery is passed and reports each edit', async () => {
    const queries: string[] = [];
    const { container } = render(FilterBar, {
      layout: 'wide',
      searchPlaceholder: 'Search workflows',
      onSearchChange: (query: string) => queries.push(query),
    });
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input.getAttribute('aria-label')).toBe('Search');
    await fireEvent.input(input, { target: { value: 'order' } });
    expect(queries).toEqual(['order']);
    expect(input.value).toBe('order');
  });

  test('a controlled searchQuery wins', () => {
    const { container } = render(FilterBar, { layout: 'wide', searchQuery: 'refund' });
    expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('refund');
  });

  test('searchPosition moves the field to the start of a bar with segments', () => {
    const { container } = render(FilterBar, {
      layout: 'wide',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      searchPosition: 'start',
    });
    expect(
      container
        .querySelector('.cinder-filter-bar__row')!
        .firstElementChild!.classList.contains('cinder-search-field'),
    ).toBe(true);
  });
});

describe('FilterBar styles', () => {
  test('first paint and the narrow row wrap, and medium wraps to keep an applied chip reachable on a phone', () => {
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar:not\(\[data-cinder-measured\]\)\s+\.cinder-filter-bar__row \{\s*flex-wrap: wrap;/,
    );
    expect(filterBarCss).toMatch(/\.cinder-filter-bar__row \{[^}]*flex-wrap: nowrap;/);
    expect(filterBarCss).toMatch(
      /@container cinder-filter-bar \(max-inline-size: 24rem\) \{\s*\.cinder-filter-bar\[data-cinder-layout='medium'\] \.cinder-filter-bar__row \{\s*flex-wrap: wrap;/,
    );
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar\[data-cinder-layout='narrow'\] \.cinder-filter-bar__row \{\s*flex-wrap: wrap;/,
    );
    expect(filterBarCss).toContain('.cinder-filter-bar__row > .cinder-filter-bar__search');
  });

  // COR-2714: one painted height for every control, on any pointer and in any density. The browser
  // proof is components/filter-bar/browser/tests/filter-bar-fit.playwright.ts.
  test('every control in the row reads the one painted height, never a raised control-height step', () => {
    const painted = 'var(--_cinder-filter-bar-control-height)';
    expect(
      declarationsFor(filterBarCss, '.cinder-filter-bar').get(
        '--_cinder-filter-bar-control-height',
      ),
    ).toBe('var(--_cinder-painted-height-md)');
    expect(declarationsFor(filterBarCss, '.cinder-filter-bar__chip').get('min-block-size')).toBe(
      painted,
    );
    expect(
      declarationsFor(
        filterBarCss,
        '.cinder-filter-bar .cinder-chip.cinder-filter-bar__toggle',
      ).get('min-block-size'),
    ).toBe(painted);
    expect(
      declarationsFor(
        filterBarCss,
        ".cinder-filter-bar .cinder-form-field .cinder-select[data-cinder-presentation='listbox'].select-size-medium",
      ).get('min-height'),
    ).toBe(painted);
    // No rule of the row asks for the step a coarse pointer raises to 44px, or the Filter button
    // would paint taller than the select beside it.
    const row = filterBarCss.slice(0, filterBarCss.indexOf('Facet chips'));
    expect(row).not.toContain('--cinder-control-height-md');
  });

  test('a chip button reaches the 44px touch target through a hit area that takes no layout space', () => {
    const coarse =
      filterBarCss.match(/@media \(any-pointer: coarse\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    expect(coarse).toContain('button.cinder-filter-bar__chip-trigger::before');
    expect(coarse).toMatch(/\.cinder-filter-bar__chip-remove::before \{[^}]*position: absolute;/);
    expect(coarse).toContain('var(--cinder-touch-target-min)');
  });

  // At 200% text, a folded select starts at its content width and stays within the row even
  // when its translated prefix is longer. The prefix gives way before the value. The layout
  // itself is proven in components/filter-bar/browser/tests/filter-bar-fit.playwright.ts.
  test('the folded select keeps its value: a bounded content width and a prefix that drops first', () => {
    expect(filterBarCss).toMatch(
      /data-cinder-layout='narrow'\]\s+\.cinder-filter-bar__row\s+> \.cinder-form-field\.cinder-filter-bar__segments-select \{[^}]*flex: 1 0 min-content;[^}]*min-inline-size: 0;[^}]*max-inline-size: 100%;/,
    );
    expect(filterBarCss).toMatch(
      /\.cinder-select__text:has\(> \.cinder-select__prefix\) \{[^}]*flex-flow: row-reverse wrap;[^}]*max-block-size: 1lh;[^}]*overflow: hidden;/,
    );
    expect(filterBarCss).toMatch(/> \.cinder-select__prefix \{\s*order: 1;/);
  });

  test('choice-chip trigger and remove actions keep separate 44px touch contacts without growing the face', () => {
    expect(filterBarCss).toMatch(
      /@media \(any-pointer: coarse\) \{[\s\S]*?\.cinder-filter-bar__chip-trigger,[\s\S]*?\.cinder-filter-bar__chip-remove \{\s*position: relative;/,
    );
    expect(filterBarCss).toContain('button.cinder-filter-bar__chip-trigger::before {');
    expect(filterBarCss).toContain('button.cinder-filter-bar__chip-remove::before {');
    expect(filterBarCss).toContain(
      'inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));',
    );
    expect(filterBarCss).toContain(
      'margin-inline-start: min(0px, calc(100% - var(--cinder-touch-target-min)));',
    );
    expect(filterBarCss).toContain(
      'margin-inline-end: min(0px, calc(100% - var(--cinder-touch-target-min)));',
    );
    expect(filterBarCss).not.toContain('min-block-size: var(--cinder-touch-target-min)');
  });
});

describe('FilterBar disabled and count badge (pinned CSS)', () => {
  test('a disabled chip drops the accent tint with its colour', () => {
    const rule =
      filterBarCss.match(/\.cinder-filter-bar__chip\[data-cinder-disabled\] \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('background: var(--cinder-fill-disabled)');
    expect(rule).toContain('color: var(--cinder-text-disabled)');
  });

  test('the Filter button count is a solid accent badge, and goes flat when disabled', () => {
    const badge = filterBarCss.match(/\.cinder-filter-bar__menu-count \{[^}]*\}/)?.[0] ?? '';
    expect(badge).toContain('background: var(--cinder-accent-solid)');
    expect(badge).toContain('color: var(--cinder-accent-contrast)');
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar__menu-button:disabled \.cinder-filter-bar__menu-count \{[^}]*--cinder-fill-disabled/,
    );
  });
});

describe('FilterBar narrow menu rows', () => {
  test('a collapsed row names no panel it does not render, and an open row names its panel', async () => {
    const { container } = render(FilterBar, {
      layout: 'narrow',
      segments: RUN_SEGMENTS,
      segmentsLabel: 'Status',
      facets: [AGENT],
    });
    await fireEvent.click(container.querySelector('.cinder-filter-bar__menu-button')!);
    flushSync();
    await waitFor(() => expect(document.querySelector('.cinder-filter-bar__menu')).not.toBeNull());
    const row = document.querySelector<HTMLButtonElement>(
      'button.cinder-filter-bar__menu-row[aria-expanded]',
    )!;
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.hasAttribute('aria-controls')).toBe(false);
    await fireEvent.click(row);
    flushSync();
    const controlled = row.getAttribute('aria-controls');
    expect(controlled).not.toBeNull();
    expect(document.getElementById(controlled!)).not.toBeNull();
  });

  test('a row with nothing applied reserves the remove button’s slot, so chevrons share one edge', () => {
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar__menu-heading:not\(:has\(> \.cinder-filter-bar__chip-remove\)\)::after \{[^}]*inline-size/,
    );
  });

  test('a disabled bar fills its segment track with the disabled control fill', () => {
    expect(filterBarCss).toMatch(
      /\.cinder-filter-bar__segments\[aria-disabled='true'\] \{[^}]*background: var\(--cinder-control-background-disabled\)/,
    );
  });
});
