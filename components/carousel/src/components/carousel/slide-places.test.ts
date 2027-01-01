/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { isAtSlide, nearestSlide, readSlideRow, slidesInView } from './slide-places.ts';

setupHappyDom();

afterEach(() => {
  document.body.innerHTML = '';
});

type Layout = {
  direction?: 'ltr' | 'rtl';
  /** Slide widths in the order of the elements. */
  widths: number[];
  /** Element index at each place along the row, where CSS `order` changes it. */
  order?: number[];
  /** How far the row is scrolled from its start. */
  scrolled?: number;
  view?: number;
  gap?: number;
  scrollPadding?: string;
  measured?: boolean;
};

/** A row laid out as a browser would, with the positions it would report. */
function layOut({
  direction = 'ltr',
  widths,
  order = widths.map((_, index) => index),
  scrolled = 0,
  view = 300,
  gap = 0,
  scrollPadding = '',
  measured = true,
}: Layout): HTMLElement {
  const viewport = document.createElement('div');
  viewport.style.direction = direction;
  if (scrollPadding !== '')
    viewport.style.setProperty('scroll-padding-inline-start', scrollPadding);
  document.body.append(viewport);
  const elements = widths.map(() => viewport.appendChild(document.createElement('div')));
  const define = (element: HTMLElement, values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      Object.defineProperty(element, name, { configurable: true, value });
    }
  };
  let along = 0;
  for (const index of order) {
    const width = widths[index] ?? 0;
    const left = direction === 'rtl' ? view - along - width : along;
    const shown = direction === 'rtl' ? left + scrolled : left - scrolled;
    define(elements[index]!, {
      offsetLeft: left,
      getBoundingClientRect: () => ({ left: 50 + shown, width }),
    });
    along += width + gap;
  }
  define(viewport, {
    clientWidth: measured ? view : 0,
    scrollWidth: measured ? Math.max(view, along - gap) : 0,
    getBoundingClientRect: () => ({ left: 50, width: view }),
  });
  return viewport;
}

const equal = (count: number, width: number) => Array.from({ length: count }, () => width);

describe('where the slides of a Carousel can rest', () => {
  test.each([
    ['one in view', { widths: equal(4, 300) }, [0, 300, 600, 900], [0, 300, 600, 900]],
    ['two in view', { widths: equal(5, 150) }, [0, 150, 300, 450, 450], [0, 75, 225, 375, 450]],
    ['three in view', { widths: equal(5, 100) }, [0, 100, 200, 200, 200], [0, 0, 100, 200, 200]],
    ['2.5 in view', { widths: equal(5, 120) }, [0, 120, 240, 300, 300], [0, 30, 150, 270, 300]],
    [
      'widths of their own',
      { widths: [200, 100, 260, 140] },
      [0, 200, 300, 400],
      [0, 100, 280, 400],
    ],
    ['a gap', { widths: equal(3, 280), gap: 10 }, [0, 290, 560], [0, 280, 560]],
    [
      'a scroll padding',
      { widths: equal(4, 200), scrollPadding: '40px' },
      [0, 160, 360, 500],
      [0, 130, 330, 500],
    ],
    [
      'a scroll padding in percent',
      { widths: equal(4, 200), scrollPadding: '10%' },
      [0, 170, 370, 500],
      [0, 135, 335, 500],
    ],
    [
      'a first slide that is not the first element',
      { widths: equal(4, 300), order: [2, 0, 1, 3] },
      [300, 600, 0, 900],
      [300, 600, 0, 900],
    ],
    ['every slide in view', { widths: equal(2, 100) }, [0, 0], [0, 0]],
  ] as const)('%s', (_name, layout, start, center) => {
    for (const scrolled of [0, 70]) {
      for (const [align, places] of [
        ['start', start],
        ['center', center],
      ] as const) {
        const given = { ...layout, widths: [...layout.widths], scrolled } as Layout;
        const ltr = readSlideRow(layOut(given), align);
        const rtl = readSlideRow(layOut({ ...given, direction: 'rtl' }), align);
        expect(ltr.slides.map(({ place }) => place)).toEqual([...places]);
        expect(rtl.slides.map(({ place }) => 0 - place)).toEqual([...places]);
        for (const row of [ltr, rtl]) {
          expect(row.slides.map(({ away }) => away)).toEqual(places.map((p) => p - scrolled));
        }
      }
    }
  });

  test('a row that has not been measured is not clamped', () => {
    const row = readSlideRow(layOut({ widths: equal(3, 300), measured: false }), 'center');
    expect(row.slides.map(({ place }) => place)).toEqual([0, 300, 600]);
  });
});

describe('the nearest slide', () => {
  test.each([
    ['between two, the nearer', { widths: equal(4, 300), scrolled: 170 }, 0, 1],
    ['at a shared place, the preferred one', { widths: equal(5, 100), scrolled: 200 }, 4, 4],
    ['at a shared place, the first without it', { widths: equal(5, 100), scrolled: 200 }, 0, 2],
    [
      'at a shared place, the first in the row and not the first element',
      { widths: equal(5, 100), order: [4, 0, 3, 1, 2], scrolled: 200 },
      0,
      3,
    ],
  ] as const)('%s', (_name, layout, preferred, nearest) => {
    const given = { ...layout, widths: [...layout.widths] } as Layout;
    const row = readSlideRow(layOut(given), 'start');
    expect(nearestSlide(row, preferred)).toBe(nearest);
    expect(isAtSlide(row, nearest)).toBe(layout.scrolled !== 170);
  });
});

describe('the slides in view', () => {
  test('now, and with the row at rest on a slide', () => {
    const row = readSlideRow(layOut({ widths: equal(5, 150), scrolled: 80 }), 'start');
    expect(slidesInView(row)).toEqual({ seen: [0, 1, 2], whole: [1] });
    expect(slidesInView(row, 4)).toEqual({ seen: [3, 4], whole: [3, 4] });
  });

  test('a slide with one pixel in view is not seen', () => {
    const row = readSlideRow(layOut({ widths: equal(3, 300), scrolled: 1 }), 'start');
    expect(slidesInView(row)?.seen).toEqual([0]);
  });

  test('a row without a width has none to tell', () => {
    expect(slidesInView(readSlideRow(layOut({ widths: [0], view: 0 }), 'start'))).toBeNull();
  });
});
