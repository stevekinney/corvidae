import { describe, expect, test } from 'bun:test';

import { computeActiveSection, type SectionOffset } from './component-page-scroll-spy.ts';

const sections: SectionOffset[] = [
  { id: 'overview', top: 0 },
  { id: 'guidance', top: 1000 },
  { id: 'examples', top: 1300 },
  { id: 'props', top: 2650 },
  { id: 'related', top: 2900 },
];
// 3,000 pixels tall on a 900 pixel screen, so the last scroll position is 2,100.
const activeAt = (scrollY: number) => computeActiveSection(sections, scrollY, 900, 3000);

describe('computeActiveSection', () => {
  test('returns null for an empty section list', () => {
    expect(computeActiveSection([], 0, 900, 3000)).toBeNull();
  });

  test('the first section is active at the top of the page', () => {
    expect(activeAt(0)).toBe('overview');
  });

  test('a section that fills most of the screen is active before it reaches the top', () => {
    // Examples starts 200 pixels down the screen and fills the rest of it.
    expect(activeAt(1100)).toBe('examples');
  });

  test('every section has its turn on the way to the end, the last one at the end', () => {
    const seen = new Set<string | null>();
    for (let scrollY = 0; scrollY <= 2100; scrollY += 10) seen.add(activeAt(scrollY));
    expect([...seen]).toEqual(sections.map(({ id }) => id));
    expect(activeAt(2100)).toBe('related');
  });

  test('a page that does not scroll keeps its first section', () => {
    expect(
      computeActiveSection(
        [
          { id: 'overview', top: 0 },
          { id: 'related', top: 500 },
        ],
        0,
        900,
        700,
      ),
    ).toBe('overview');
  });
});
