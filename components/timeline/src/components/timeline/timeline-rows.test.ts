/// <reference lib="dom" />
/**
 * COR-2023 (row 21r): Chat draws the tool calls of a turn through the `rows` variant. Each entry
 * hands its own class and `data-*` attributes to its list item, and a `plain` entry draws no marker
 * and no connector, so a row that carries its own status mark starts at the inline start. The
 * narrow-width layout belongs to the `list` variant alone.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { setupHappyDom } from '@lostgradient/testing';

import type { TimelineEntry } from './timeline.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Timeline } = await import('./timeline.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const entries: TimelineEntry[] = [
  {
    id: 'first',
    datetime: '',
    timestamp: '',
    title: 'lookup_order',
    plain: true,
    class: 'consumer-row',
    attributes: { 'data-consumer-status': 'succeeded', 'data-consumer-gone': undefined },
  },
  { id: 'second', datetime: '', timestamp: '', title: 'refund_order', plain: true },
];

describe('Timeline rows variant with plain entries', () => {
  test('an entry hands its class and data attributes to its list item', () => {
    const { container } = render(Timeline, {
      props: { entries, variant: 'rows', label: 'Tool calls' },
    });
    const items = container.querySelectorAll('ol.cinder-timeline > li.cinder-timeline-item');
    expect(items).toHaveLength(2);
    expect(items[0]?.classList.contains('consumer-row')).toBe(true);
    expect(items[0]?.classList.contains('cinder-timeline-item')).toBe(true);
    expect(items[0]?.getAttribute('data-consumer-status')).toBe('succeeded');
    expect(items[0]?.hasAttribute('data-consumer-gone')).toBe(false);
    expect(items[1]?.getAttribute('class')).toBe('cinder-timeline-item');
  });

  test('a plain entry marks itself plain, so the stylesheet draws no marker and no connector', () => {
    const { container } = render(Timeline, { props: { entries, variant: 'rows' } });
    for (const item of container.querySelectorAll('li.cinder-timeline-item')) {
      expect(item.hasAttribute('data-cinder-plain')).toBe(true);
    }
    const source = readFileSync(join(import.meta.dir, 'timeline.css'), 'utf8');
    expect(source).toMatch(
      /\.cinder-timeline-item\[data-cinder-plain\] \.cinder-timeline-item__event::before\s*\{\s*display:\s*none;/,
    );
  });

  test('the narrow list layout and its container are the list variant alone', () => {
    const source = readFileSync(join(import.meta.dir, 'timeline.css'), 'utf8');
    const afterContainer = source.slice(source.indexOf('container-type'));
    expect(source.match(/container-type/g)).toHaveLength(1);
    expect(afterContainer).toMatch(/^container-type: inline-size;/);
    const narrow = source.slice(source.indexOf('@container (width < 640px)'));
    for (const selector of narrow.match(/^\s+\.cinder-timeline[^{]*\{/gm) ?? []) {
      expect(selector).toContain("[data-cinder-variant='list']");
    }
  });
});
