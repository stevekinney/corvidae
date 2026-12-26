/// <reference lib="dom" />
import { expectSharedGroupLabelTypography } from '@lostgradient/component-tooling/test/group-label-typography.test-support.ts';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { buildTimelineRenderPlan, parseTimelineDatetime } from './timeline-groups.ts';
import type { TimelineEntry } from './timeline.types.ts';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Wrapper } = await import('../../test/fixtures/timeline-fixture.svelte');

type TestTimelineEntry = TimelineEntry & { body?: string };

const items: [TestTimelineEntry, TestTimelineEntry] = [
  {
    id: '1',
    title: 'Created',
    datetime: '2026-05-23T10:00:00Z',
    timestamp: '10:00',
    tone: 'info' as const,
    body: 'Workflow started',
  },
  {
    id: '2',
    title: 'Step',
    datetime: '2026-05-23T10:05:00Z',
    timestamp: '10:05',
    tone: 'success' as const,
    body: 'Step ran',
  },
];

/** Makes every element read as `width` pixels wide, on top of the cut-layout stub, and returns the undo for both. */
function stubWidth(restoreCut: () => void, width: number, contentWidth: number): () => void {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of [
    ['clientWidth', width],
    ['scrollWidth', contentWidth],
  ] as const) {
    originals.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
  return () => {
    for (const [name, original] of originals) {
      if (original === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, original);
    }
    restoreCut();
  };
}

describe('Timeline', () => {
  test('renders an ordered list with one item per entry', () => {
    const { container } = render(Wrapper, { items });
    expect(container.querySelector('ol.cinder-timeline')).not.toBeNull();
    const lis = container.querySelectorAll('li.cinder-timeline-item');
    expect(lis.length).toBe(2);
  });

  test('items carry the tone data attribute', () => {
    const { container } = render(Wrapper, { items });
    const lis = Array.from(container.querySelectorAll('li.cinder-timeline-item'));
    expect(lis[0]?.getAttribute('data-cinder-tone')).toBe('info');
    expect(lis[1]?.getAttribute('data-cinder-tone')).toBe('success');
  });

  test('items render time elements with machine-readable and visible labels', () => {
    const { container } = render(Wrapper, { items });
    const titles = Array.from(container.querySelectorAll('.cinder-timeline-item__title'));
    expect(titles.map((t) => t.textContent?.trim())).toEqual(['Created', 'Step']);
    const times = Array.from(container.querySelectorAll('.cinder-timeline-item__time'));
    expect(times.map((t) => t.textContent?.trim())).toEqual(['10:00', '10:05']);
    expect(times.map((t) => t.getAttribute('datetime'))).toEqual([
      '2026-05-23T10:00:00Z',
      '2026-05-23T10:05:00Z',
    ]);
  });

  test('renders per-entry body content through the children snippet', () => {
    const { container } = render(Wrapper, { items });
    const bodies = Array.from(container.querySelectorAll('.cinder-timeline-item__body'));

    expect(bodies.map((body) => body.textContent?.trim())).toEqual([
      'Workflow started',
      'Step ran',
    ]);
  });

  test('renders grouped headers inside event list items', async () => {
    const { container } = render(Wrapper, {
      items: [items[0], { ...items[1], id: '2', datetime: '2026-05-24T10:05:00Z' }],
      groupBy: 'day',
    });

    const timeline = container.querySelector('ol.cinder-timeline');
    const directItems = Array.from(timeline?.children ?? []).filter((child) =>
      child.classList.contains('cinder-timeline-item'),
    );
    expect(directItems.length).toBe(2);
    expect(container.querySelectorAll('.cinder-timeline__group-header').length).toBe(2);
    expect(
      container.querySelectorAll(
        '.cinder-timeline__group-header.cinder-group-label.cinder-group-label--ruled',
      ),
    ).toHaveLength(2);
    expectSharedGroupLabelTypography(
      await Bun.file(new URL('./timeline.css', import.meta.url)).text(),
      'cinder-timeline__group-header',
    );
    expect(
      Array.from(container.querySelectorAll('.cinder-timeline__group-header')).map((header) =>
        header.textContent?.trim(),
      ),
    ).toEqual(['2026-05-23', '2026-05-24']);
    expect(
      Array.from(container.querySelectorAll('ol.cinder-timeline > .cinder-timeline__group-header'))
        .length,
    ).toBe(0);
  });

  test('renders grouped headers as configurable headings inside event list items', () => {
    const { container } = render(Wrapper, {
      items: [{ ...items[0], groupLabel: 'Launch day' }, items[1]],
      groupBy: 'day',
      groupHeaderLevel: 2,
    });

    const heading = container.querySelector(
      'li.cinder-timeline-item > .cinder-timeline__group-header',
    );
    expect(heading?.textContent?.trim()).toBe('Launch day');
    // Native heading element conveys the level implicitly — no role/aria-level.
    expect(heading?.tagName).toBe('H2');
    expect(heading?.hasAttribute('role')).toBe(false);
    expect(heading?.hasAttribute('aria-level')).toBe(false);
  });

  test('filters role props to preserve ordered-list semantics', () => {
    const { container } = render(Wrapper, { items, role: 'presentation' } as never);
    expect(container.querySelector('ol.cinder-timeline')?.hasAttribute('role')).toBe(false);
  });

  test('sets horizontal orientation attribute', () => {
    const { container } = render(Wrapper, { items, orientation: 'horizontal' });
    expect(
      container.querySelector('ol.cinder-timeline')?.getAttribute('data-cinder-orientation'),
    ).toBe('horizontal');
  });

  test('horizontal timeline ol is keyboard-focusable via tabindex="0"', () => {
    const { container } = render(Wrapper, { items, orientation: 'horizontal' });
    expect(container.querySelector('ol.cinder-timeline')?.getAttribute('tabindex')).toBe('0');
  });

  test('a horizontal timeline that fits is no tab stop, and one that scrolls is', async () => {
    const { stubCutLayout } = await import('@lostgradient/foundation/_internal/cut-layout-stub.ts');
    const restoreFits = stubWidth(stubCutLayout(false), 900, 900);
    try {
      const { container } = render(Wrapper, { items, orientation: 'horizontal' });
      expect(container.querySelector('ol.cinder-timeline')?.hasAttribute('tabindex')).toBe(false);
    } finally {
      restoreFits();
    }
    const restoreCut = stubWidth(stubCutLayout(true), 900, 1400);
    try {
      const { container } = render(Wrapper, { items, orientation: 'horizontal' });
      expect(container.querySelector('ol.cinder-timeline')?.getAttribute('tabindex')).toBe('0');
    } finally {
      restoreCut();
    }
  });

  test('a horizontal timeline in a box under 30rem draws vertically, so no step is cut at 375px', async () => {
    const { stubCutLayout } = await import('@lostgradient/foundation/_internal/cut-layout-stub.ts');
    const restoreNarrow = stubWidth(stubCutLayout(true), 343, 700);
    try {
      const { container } = render(Wrapper, { items, orientation: 'horizontal' });
      const list = container.querySelector('ol.cinder-timeline');
      expect(list?.getAttribute('data-cinder-orientation')).toBe('vertical');
      expect(list?.hasAttribute('data-cinder-collapsed')).toBe(true);
      expect(list?.hasAttribute('tabindex')).toBe(false);
    } finally {
      restoreNarrow();
    }
    const restoreWide = stubWidth(stubCutLayout(true), 640, 1000);
    try {
      const { container } = render(Wrapper, { items, orientation: 'horizontal' });
      const list = container.querySelector('ol.cinder-timeline');
      expect(list?.getAttribute('data-cinder-orientation')).toBe('horizontal');
      expect(list?.hasAttribute('data-cinder-collapsed')).toBe(false);
    } finally {
      restoreWide();
    }
  });

  test('the horizontal list pads its inline edges and fades wide enough to read at 375px', () => {
    const css = readFileSync(new URL('./timeline.css', import.meta.url), 'utf8');
    const rule = declarationsFor(css, ".cinder-timeline[data-cinder-orientation='horizontal']");
    expect(rule.get('padding-inline')).toBe('var(--cinder-space-2)');
    expect(css).toContain('--_cinder-timeline-fade-size: var(--cinder-space-12);');
  });

  test('vertical timeline ol does not carry a tabindex', () => {
    const { container } = render(Wrapper, { items, orientation: 'vertical' });
    expect(container.querySelector('ol.cinder-timeline')?.hasAttribute('tabindex')).toBe(false);
  });

  test('keeps marker snippets decorative', () => {
    const { container } = render(Wrapper, { items });
    const marker = container.querySelector('.cinder-timeline-item__marker');
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    expect(marker?.hasAttribute('inert')).toBe(true);
    expect(container.querySelector('[data-testid="marker-1"]')).not.toBeNull();
  });

  test('applies connector break data from the gap threshold', () => {
    const { container } = render(Wrapper, { items, gapThresholdMinutes: 3 });
    const lis = Array.from(container.querySelectorAll('li.cinder-timeline-item'));
    expect(lis[0]?.getAttribute('data-cinder-connector-after')).toBe('hidden');
    expect(lis[1]?.getAttribute('data-cinder-connector-after')).toBe('hidden');
  });

  test('breaks connectors at group boundaries even without a gap threshold', () => {
    const { container } = render(Wrapper, {
      items: [items[0], { ...items[1], datetime: '2026-05-24T10:05:00Z' }],
      groupBy: 'day',
    });
    const lis = Array.from(container.querySelectorAll('li.cinder-timeline-item'));

    expect(lis[0]?.getAttribute('data-cinder-connector-after')).toBe('hidden');
    expect(lis[1]?.getAttribute('data-cinder-connector-after')).toBe('hidden');
  });

  test('timeline css anchors vertical connectors to the event row for grouped headers', async () => {
    const css = await Bun.file(new URL('./timeline.css', import.meta.url).pathname).text();
    // Collapse whitespace so the assertion tracks the geometric intent, not
    // prettier's line breaks (the multi-term calc wraps across lines).
    const flat = css.replace(/\s+/g, ' ');

    expect(css).toContain('.cinder-timeline-item__event::before');
    expect(css).toContain(
      ".cinder-timeline-item[data-cinder-connector-after='hidden'] .cinder-timeline-item__event::before",
    );
    // The connector's bottom must reach the NEXT marker center: it extends past
    // the event box by the item gap (space-4 by default) PLUS the next marker's
    // offset (space-1 by default) PLUS that marker's center-y. Dropping the offset
    // term is the off-by-one-token regression that left stub gaps. All three are
    // variables, so the rows variant can change them and the connector follows.
    expect(flat).toContain(
      'bottom: calc( -1 * ( var(--_cinder-timeline-item-gap) + var(--_cinder-timeline-marker-offset) + var(--_cinder-timeline-marker-center-y) ) )',
    );
    expect(flat).toContain('--_cinder-timeline-item-gap: var(--cinder-space-4)');
    // The marker is centred on the title's first line, not parked a fixed 4px below the top: a 14px
    // marker beside a 19.5px line sat 1.25px low.
    expect(flat).toContain(
      '--_cinder-timeline-marker-offset: calc( (var(--cinder-text-sm) * var(--cinder-leading-normal) - var(--_cinder-timeline-marker-size)) / 2 )',
    );
    expect(css).not.toContain('.cinder-timeline-item::before {');
  });

  test('the rows variant draws only the marker and the children of each entry', () => {
    const { container } = render(Wrapper, {
      items: [
        { id: 'a', datetime: '', timestamp: '', title: 'Search', body: 'first row' },
        { id: 'b', datetime: '', timestamp: '', title: 'Lookup', body: 'second row' },
      ],
      variant: 'rows',
    });

    const list = container.querySelector('ol.cinder-timeline');
    expect(list?.getAttribute('data-cinder-variant')).toBe('rows');
    const lis = Array.from(container.querySelectorAll('li.cinder-timeline-item'));
    expect(lis.map((li) => li.getAttribute('data-cinder-bare'))).toEqual(['', '']);
    // No timestamp, no title header and no body wrapper: the row is whatever children draws.
    expect(container.querySelector('.cinder-timeline-item__header')).toBeNull();
    expect(container.querySelector('time')).toBeNull();
    expect(container.querySelector('.cinder-timeline-item__body')).toBeNull();
    expect(
      lis.map((li) => li.querySelector('.cinder-timeline-item__content')?.textContent?.trim()),
    ).toEqual(['first row', 'second row']);
    // The marker column and the connector are still Timeline's: the last row ends the line.
    expect(lis.map((li) => li.querySelector('[data-testid^="marker-"]') !== null)).toEqual([
      true,
      true,
    ]);
    expect(lis[0]?.getAttribute('data-cinder-connector-after')).toBe('visible');
    expect(lis[1]?.getAttribute('data-cinder-connector-after')).toBe('hidden');
  });

  test('the other variants still draw the timestamp and title header', () => {
    const { container } = render(Wrapper, { items, variant: 'rail' });

    expect(container.querySelector('li[data-cinder-bare]')).toBeNull();
    expect(container.querySelectorAll('.cinder-timeline-item__header').length).toBe(2);
  });

  test('dateSize sets the least width of a date, and leaves no inline style when it is unset', async () => {
    const { container, rerender } = render(Wrapper, { items, variant: 'list', dateSize: '10rem' });
    const list = container.querySelector<HTMLElement>('ol.cinder-timeline');

    expect(list?.style.getPropertyValue('--_cinder-timeline-date-size')).toBe('10rem');
    await rerender({ dateSize: undefined });
    expect(list?.style.getPropertyValue('--_cinder-timeline-date-size')).toBe('');
  });

  test('the rows variant moves the connector with its two public properties', async () => {
    const css = await Bun.file(new URL('./timeline.css', import.meta.url).pathname).text();
    const flat = css.replace(/\s+/g, ' ');

    expect(flat).toContain(
      "[data-cinder-variant='rows'] { --_cinder-timeline-rail-size: 0.875rem; --_cinder-timeline-marker-size: 0.875rem; --_cinder-timeline-marker-offset: var(--cinder-timeline-row-marker-offset, 0.375rem); --_cinder-timeline-item-gap: var(--cinder-timeline-row-gap, var(--cinder-space-0-5));",
    );
    // The rows marker has no ring, so a dot or a glyph sits on the line.
    expect(flat).toMatch(
      /\[data-cinder-variant='rows'\] \.cinder-timeline-item__marker \{ border: 0; background: transparent; \}/,
    );
  });

  test('timeline css contains horizontal flow and connector rules', async () => {
    const css = await Bun.file(new URL('./timeline.css', import.meta.url).pathname).text();
    const horizontalBlock = css.match(
      /\.cinder-timeline\[data-cinder-orientation='horizontal'\][\s\S]*?}/,
    )?.[0];

    expect(horizontalBlock).toContain('grid-auto-flow: column');
    expect(horizontalBlock).toContain('grid-auto-columns');
    expect(horizontalBlock).toContain('overflow-x: auto');
    expect(css).toContain(
      ".cinder-timeline[data-cinder-orientation='horizontal'] .cinder-timeline-item__event::before",
    );
    expect(css).toContain('right: calc(-1 * var(--cinder-space-4))');
  });
});

describe('timeline grouping helpers', () => {
  test('accepts deterministic ISO inputs and rejects implementation-sensitive inputs', () => {
    expect(parseTimelineDatetime('2026-05-23')).toBe(Date.parse('2026-05-23'));
    expect(parseTimelineDatetime('2026-05-23T10:00Z')).toBe(Date.parse('2026-05-23T10:00Z'));
    expect(parseTimelineDatetime('2026-05-23T10:00:00-06:00')).toBe(
      Date.parse('2026-05-23T10:00:00-06:00'),
    );
    expect(parseTimelineDatetime('2026/05/23')).toBeUndefined();
    expect(parseTimelineDatetime('2026-05-23T10:00')).toBeUndefined();
  });

  test('groups adjacent entries by UTC day without sorting source order', () => {
    const groups = buildTimelineRenderPlan({
      entries: [
        items[0],
        { ...items[1], id: '2', datetime: '2026-05-24T00:30:00+02:00' },
        { ...items[1], id: '3', datetime: '2026-05-24T03:00:00Z', groupLabel: 'May 24' },
      ],
      groupBy: 'day',
    });

    expect(groups.map((group) => group.label)).toEqual(['2026-05-23', 'May 24']);
    expect(groups.flatMap((group) => group.entries.map((entry) => entry.entry.id))).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  test('groups by UTC week with configurable week start across year boundaries', () => {
    const groups = buildTimelineRenderPlan({
      entries: [
        { ...items[0], id: '1', datetime: '2027-01-01T12:00:00Z' },
        { ...items[1], id: '2', datetime: '2027-01-03T12:00:00Z' },
      ],
      groupBy: 'week',
      weekStartsOn: 'monday',
    });

    expect(groups.map((group) => group.label)).toEqual(['2026-12-28']);
    expect(groups.length).toBe(1);
  });

  test('groups by UTC week with sunday starts across year boundaries', () => {
    const groups = buildTimelineRenderPlan({
      entries: [
        { ...items[0], id: '1', datetime: '2027-01-01T12:00:00Z' },
        { ...items[1], id: '2', datetime: '2027-01-03T12:00:00Z' },
      ],
      groupBy: 'week',
      weekStartsOn: 'sunday',
    });

    expect(groups.map((group) => group.label)).toEqual(['2026-12-27', '2027-01-03']);
    expect(groups.length).toBe(2);
  });

  test('uses unique keys for non-contiguous repeated groups and separated invalid groups', () => {
    const groups = buildTimelineRenderPlan({
      entries: [
        { ...items[0], id: '1', datetime: '2026-05-23T10:00:00Z' },
        { ...items[1], id: '2', datetime: 'not-a-date' },
        { ...items[1], id: '3', datetime: '2026-05-23T11:00:00Z' },
        { ...items[1], id: '4', datetime: 'still-not-a-date' },
      ],
      groupBy: 'day',
    });

    expect(groups.map((group) => group.label)).toEqual([
      '2026-05-23',
      'Undated',
      '2026-05-23',
      'Undated',
    ]);
    expect(new Set(groups.map((group) => group.key)).size).toBe(groups.length);
  });
});

describe('Timeline event header', () => {
  const css = Bun.file(new URL('./timeline.css', import.meta.url)).text();

  test('keeps the time beside the title and lets the title wrap in its own column', async () => {
    const source = await css;
    expect(declarationsFor(source, '.cinder-timeline-item__header').get('flex-wrap')).toBe(
      'nowrap',
    );
    const time = declarationsFor(
      source,
      ".cinder-timeline:not([data-cinder-variant='list']) .cinder-timeline-item__header .cinder-timeline-item__time",
    );
    expect(time.get('flex')).toBe('none');
    expect(time.get('white-space')).toBe('nowrap');
    const title = declarationsFor(
      source,
      ".cinder-timeline:not([data-cinder-variant='list']) .cinder-timeline-item__title",
    );
    expect(title.get('min-inline-size')).toBe('0');
    expect(title.get('overflow-wrap')).toBe('anywhere');
  });

  test('leaves the list variant, the now row and the title size alone', async () => {
    const source = await css;
    expect(
      declarationsFor(
        source,
        ".cinder-timeline[data-cinder-variant='list'] .cinder-timeline-item__header",
      ).get('flex-wrap'),
    ).toBe('nowrap');
    expect(
      declarationsFor(source, '.cinder-timeline-item__now .cinder-timeline-item__time').get('flex'),
    ).toBe('none');
    expect(declarationsFor(source, '.cinder-timeline-item__title').get('font-size')).toBe(
      'var(--cinder-text-sm)',
    );
  });

  test('titleMonospace marks the title and sets the monospace family; left out, nothing changes', async () => {
    const { container } = render(Wrapper, {
      items: [{ ...items[0], titleMonospace: true }, { ...items[1] }],
    });
    const titles = container.querySelectorAll('.cinder-timeline-item__title');
    expect(titles[0]?.hasAttribute('data-cinder-monospace')).toBe(true);
    expect(titles[1]?.hasAttribute('data-cinder-monospace')).toBe(false);
    expect(
      declarationsFor(await css, '.cinder-timeline-item__title[data-cinder-monospace]').get(
        'font-family',
      ),
    ).toBe('var(--cinder-font-mono)');
  });
});

describe('Timeline event with no timestamp', () => {
  test.each([
    ['an empty timestamp', ''],
    ['a whitespace timestamp', '   '],
  ])('draws no time cell for %s, so the title leads the header', (_name, timestamp) => {
    const { container } = render(Wrapper, { items: [{ ...items[0], timestamp }] });
    expect(container.querySelector('.cinder-timeline-item__time')).toBeNull();
    const header = container.querySelector('.cinder-timeline-item__header');
    expect(header?.firstElementChild?.classList.contains('cinder-timeline-item__title')).toBe(true);
  });

  test('draws the time before the title for a real timestamp', () => {
    const { container } = render(Wrapper, { items: [{ ...items[0] }] });
    const header = container.querySelector('.cinder-timeline-item__header');
    expect(header?.firstElementChild?.classList.contains('cinder-timeline-item__time')).toBe(true);
    expect(header?.querySelector('time')?.textContent).toBe('10:00');
  });

  test('draws the time when only the datetime is empty', () => {
    const { container } = render(Wrapper, { items: [{ ...items[0], datetime: '' }] });
    expect(container.querySelector('.cinder-timeline-item__time')?.textContent).toBe('10:00');
  });
});

describe('Timeline horizontal scroll cue', () => {
  const css = readFileSync(new URL('./timeline.css', import.meta.url), 'utf8');

  test('fades the edge that has more entries past it', () => {
    expect(css).toMatch(
      /\[data-cinder-orientation='horizontal'\]\[data-cinder-overflows-inline-end\]\s*\{\s*mask-image/,
    );
    expect(css).toMatch(
      /\[data-cinder-orientation='horizontal'\]\[data-cinder-overflows-inline-start\]\s*\{\s*mask-image/,
    );
  });
});

describe('Timeline round three', () => {
  function horizontalList(container: HTMLElement): HTMLOListElement {
    const list = container.querySelector('ol.cinder-timeline');
    if (!(list instanceof HTMLOListElement)) throw new Error('no timeline list');
    Object.defineProperty(list, 'scrollWidth', { configurable: true, value: 900 });
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 300 });
    return list;
  }

  test('End scrolls a focused horizontal timeline to its last entry, and Home back to the first', () => {
    const { container } = render(Wrapper, { items, orientation: 'horizontal' });
    const list = horizontalList(container);
    const scrolls: ScrollToOptions[] = [];
    list.scrollTo = ((options: ScrollToOptions) => {
      scrolls.push(options);
    }) as typeof list.scrollTo;

    const end = new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true });
    list.dispatchEvent(end);
    const home = new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true });
    list.dispatchEvent(home);

    expect(end.defaultPrevented).toBe(true);
    expect(home.defaultPrevented).toBe(true);
    expect(scrolls).toEqual([{ left: 600 }, { left: 0 }]);
  });

  test('a vertical timeline leaves Home and End to the browser', () => {
    const { container } = render(Wrapper, { items });
    const list = horizontalList(container);
    const end = new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true });
    list.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(false);
  });

  test('a focused horizontal timeline drops its edge mask so the ring is not faded', () => {
    const css = readFileSync(new URL('./timeline.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-orientation='horizontal'\]:focus-visible:not\(\[data-cinder-masked\]\) \{[^}]*mask-image: none;/s,
    );
  });

  test('a list-variant marker is 12px so the glyph it draws fits, and sits level with a header that has a body', () => {
    const css = readFileSync(new URL('./timeline.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-variant='list'\] \{[^}]*--_cinder-timeline-marker-size: 0\.75rem;/s,
    );
    expect(css).toMatch(
      /\.cinder-timeline-item__event:has\(\.cinder-timeline-item__body:not\(:empty\)\)\s*\.cinder-timeline-item__marker \{[^}]*align-self: start;/s,
    );
  });
});
