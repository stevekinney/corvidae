import type { ComponentEntry, Theme, Viewport } from '@lostgradient/testing';
import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

/**
 * Computed-style coverage for StatisticGroup's container-query column collapse
 * (COR-602). A size query measures the container's CONTENT box, and the
 * `default` variant pads its root by 1rem on each side and draws no border
 * (the GroupedList's surface, 2026-11-28 review), so the applied inline-size is
 * the target content width plus 32px. The thresholds are 30rem (480px) and
 * 18rem (288px), both inclusive.
 *
 * Content-box widths: 500 -> 3 tracks, 400 -> 2 tracks, 260 -> 1 track.
 */
const CHROME = 32;
const CASES = [
  { content: 500, tracks: 3 },
  { content: 400, tracks: 2 },
  { content: 260, tracks: 1 },
] as const;

const allEntries = loadManifest();

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: Theme;
    viewport: Viewport;
    fixtureName?: string;
    fixtureContentHash?: string;
  }): Promise<Page>;
};

async function openFixture(componentPage: ComponentPage, slug: string): Promise<Page> {
  const entry = allEntries.find((candidate) => candidate.slug === slug);
  expect(entry, `${slug} must be present in the fixture manifest`).toBeDefined();
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  expect(fixture, `${slug} must expose its assertion fixture`).toBeDefined();
  const page = await componentPage.open({
    entry: entry!,
    theme: 'light',
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture!.name,
    fixtureContentHash: fixture!.fixtureContentHash,
  });
  await resizeAndSettle(page, { width: 1200, height: 900 });
  return page;
}

async function setInlineSize(root: Locator, content: number): Promise<void> {
  await root.evaluate((element, inlineSize) => {
    if (!(element instanceof HTMLElement)) throw new Error('Expected StatisticGroup root.');
    element.style.inlineSize = `${inlineSize}px`;
    element.style.maxInlineSize = `${inlineSize}px`;
  }, content + CHROME);
}

async function contentWidth(root: Locator): Promise<number> {
  return root.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      element.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth)
    );
  });
}

async function trackCount(root: Locator): Promise<number> {
  return root
    .locator('> .cinder-statistic-group__grid')
    .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
}

// Cinder's transition rules settle a directly-applied size a frame later, so
// wait for the content box to reach the target before reading computed styles.
async function expectContentWidth(root: Locator, content: number): Promise<void> {
  await expect
    .poll(() => contentWidth(root), { message: `content box at ${content}px` })
    .toBeCloseTo(content, 0);
}

type CellBorders = { inlineEnd: string; blockEnd: string };

async function cellBorders(root: Locator): Promise<CellBorders[]> {
  return root.locator('> .cinder-statistic-group__grid > .cinder-statistic').evaluateAll((cells) =>
    cells.map((cell) => {
      const style = getComputedStyle(cell);
      return { inlineEnd: style.borderInlineEndWidth, blockEnd: style.borderBlockEndWidth };
    }),
  );
}

test.describe('StatisticGroup column collapse (computed style)', () => {
  test('standalone six-cell group collapses 3, 2, 1 tracks with shifting row-end dividers', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-six-cell');
    const root = page.locator('#statistic-group-six-cell');
    for (const { content, tracks } of CASES) {
      await setInlineSize(root, content);
      await expectContentWidth(root, content);
      await expect
        .poll(() => trackCount(root), { message: `tracks at content width ${content}px` })
        .toBe(tracks);

      const expected = Array.from({ length: 6 }, (_, index): CellBorders => {
        const position = index + 1;
        const isLast = position === 6;
        if (tracks === 1) return { inlineEnd: '0px', blockEnd: isLast ? '0px' : '1px' };
        const rowEnd = position % tracks === 0;
        return { inlineEnd: rowEnd || isLast ? '0px' : '1px', blockEnd: '0px' };
      });
      await expect
        .poll(() => cellBorders(root), { message: `dividers at ${tracks} tracks` })
        .toEqual(expected);
    }
  });

  test('nested inner group queries its own width while the outer stays at 3 tracks', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-nested');
    const outer = page.locator('#statistic-group-outer');
    await setInlineSize(outer, CASES[0].content);
    const names = ['wide', 'medium', 'narrow'] as const;
    for (const [index, name] of names.entries()) {
      const inner = page.locator(`#statistic-group-inner-${name}`);
      const { content } = CASES[index]!;
      await setInlineSize(inner, content);
      await expectContentWidth(inner, content);
    }
    for (const [index, name] of names.entries()) {
      const inner = page.locator(`#statistic-group-inner-${name}`);
      await expect
        .poll(() => trackCount(inner), { message: `inner ${name} tracks` })
        .toBe(CASES[index]!.tracks);
    }
    await expectContentWidth(outer, CASES[0].content);
    expect(await trackCount(outer)).toBe(3);
  });
});

test.describe('StatisticGroup plain variant (computed style)', () => {
  test('draws no frame and sets its value a step smaller than a framed stat (COR-2329)', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group');
    const plain = page.getByTestId('plain-group');
    const frame = await plain.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        border: style.borderTopWidth,
        padding: style.paddingTop,
        background: style.backgroundColor,
      };
    });
    expect(frame).toEqual({ border: '0px', padding: '0px', background: 'rgba(0, 0, 0, 0)' });
    const cell = await plain.locator('.cinder-statistic').evaluate((element) => {
      const style = getComputedStyle(element);
      return { border: style.borderTopWidth, padding: style.paddingTop };
    });
    expect(cell).toEqual({ border: '0px', padding: '0px' });
    const plainSize = await plain
      .locator('.cinder-statistic__value')
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const framedSize = await page
      .locator('.cinder-statistic-group[data-cinder-variant="default"] .cinder-statistic__value')
      .first()
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(plainSize).toBeLessThan(framedSize);
  });

  test('a loading stat is as tall as a loaded one, in the plain variant and the framed one (COR-2329)', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group');
    const height = (locator: Locator) =>
      locator.evaluate((element) => element.getBoundingClientRect().height);
    // Plain: the placeholder block was taller than a 20px figure's line, so the page moved 6px.
    const loaded = await height(
      page.getByTestId('plain-group').locator('.cinder-statistic__value'),
    );
    const loading = await height(
      page.getByTestId('plain-group-loading').locator('.cinder-statistic__value'),
    );
    expect(Math.abs(loading - loaded)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        (await height(page.getByTestId('plain-group-loading'))) -
          (await height(page.getByTestId('plain-group'))),
      ),
    ).toBeLessThanOrEqual(1);
    // The placeholder bar sits inside that line.
    const bar = await height(
      page.getByTestId('plain-group-loading').locator('.cinder-statistic__value .cinder-skeleton'),
    );
    expect(bar).toBeLessThan(loaded);
  });

  test('a loading stat with loadingCaption is as tall as its captioned loaded form, and its bar takes loadingValueWidth (cinder#1632)', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group');
    const box = (locator: Locator) =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { height: rect.height, width: rect.width };
      });
    const loadedGroup = page.getByTestId('captioned-group');
    const loadingGroup = page.getByTestId('captioned-group-loading');
    // The whole group, and each statistic in it, keep the loaded height: the caption keeps its line.
    const loadedGroupBox = await box(loadedGroup);
    const loadingGroupBox = await box(loadingGroup);
    expect(Math.abs(loadingGroupBox.height - loadedGroupBox.height)).toBeLessThanOrEqual(1);
    const loadedStatistics = loadedGroup.locator('.cinder-statistic');
    const loadingStatistics = loadingGroup.locator('.cinder-statistic');
    await expect(loadingStatistics).toHaveCount(2);
    for (const index of [0, 1]) {
      const loaded = await box(loadedStatistics.nth(index));
      const loading = await box(loadingStatistics.nth(index));
      expect(Math.abs(loading.height - loaded.height)).toBeLessThanOrEqual(1);
      const loadedCaption = await box(
        loadedStatistics.nth(index).locator('.cinder-statistic__caption'),
      );
      const loadingCaption = await box(
        loadingStatistics.nth(index).locator('.cinder-statistic__caption--loading'),
      );
      expect(Math.abs(loadingCaption.height - loadedCaption.height)).toBeLessThanOrEqual(1);
    }
    // The value bar is the given width, in `ch` of the figure's own font.
    for (const [index, characters] of [
      [0, 5],
      [1, 4],
    ] as const) {
      const value = loadingStatistics.nth(index).locator('.cinder-statistic__value');
      const zeroWidth = await value.evaluate((element) => {
        const probe = document.createElement('span');
        probe.style.inlineSize = '1ch';
        probe.style.display = 'inline-block';
        element.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
      });
      const bar = await box(value.locator('.cinder-skeleton'));
      expect(Math.abs(bar.width - characters * zeroWidth)).toBeLessThanOrEqual(1);
    }
  });
});

/**
 * COR-3000: three statistics never lay out as 2 + 1. A fixed `columns={3}` goes from three tracks
 * straight to one at or under 30rem of content width, and `columns="auto"` with exactly three
 * statistics takes the same step. An automatic group of four steps 1, 2, 4 columns and is never
 * 3 + 1. Four statistics keep the 2 + 2 step, and so does any other count (a fixed `columns={3}`
 * with four, or six, statistics). `expectTracks` takes the group's outer inline size in rem; the
 * `default` variant pads its root by 1rem on each side, so a 24rem group shares 22rem between its
 * cells. `expectTracksAtContent` takes the content width itself.
 */
test.describe('StatisticGroup three statistics (computed style)', () => {
  async function expectTracks(page: Page, id: string, outerRem: number, tracks: number) {
    const root = page.locator(`#${id}`);
    const content = outerRem * 16 - CHROME;
    await setInlineSize(root, content);
    await expectContentWidth(root, content);
    await expect
      .poll(() => trackCount(root), { message: `${id} tracks at ${outerRem}rem` })
      .toBe(tracks);
  }

  test('columns={3} is one column in a 24rem container and three in a 40rem one', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    await expectTracks(page, 'statistic-group-fixed-three', 24, 1);
    // One column draws horizontal dividers between the cells, never a vertical one.
    await expect
      .poll(() => cellBorders(page.locator('#statistic-group-fixed-three')))
      .toEqual([
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
    await expectTracks(page, 'statistic-group-fixed-three', 40, 3);
    await expect
      .poll(() => cellBorders(page.locator('#statistic-group-fixed-three')))
      .toEqual([
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
  });

  test('columns={4} keeps two columns (2 + 2) in a 24rem container', async ({ componentPage }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    await expectTracks(page, 'statistic-group-fixed-four', 24, 2);
  });

  test('columns={3} with four statistics keeps its two-column step in a 24rem container', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    // Only a group of exactly three skips the step; the six-statistic fixture above covers six.
    await expectTracks(page, 'statistic-group-fixed-three-of-four', 24, 2);
  });

  /** Sets the group's CONTENT width (what the container queries measure) and reads its tracks. */
  async function expectTracksAtContent(page: Page, id: string, contentRem: number, tracks: number) {
    const root = page.locator(`#${id}`);
    await setInlineSize(root, contentRem * 16);
    await expectContentWidth(root, contentRem * 16);
    await expect
      .poll(() => trackCount(root), { message: `${id} tracks at ${contentRem}rem of content` })
      .toBe(tracks);
  }

  test('an automatic group of three takes the same 30rem step as columns={3}', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    // 30rem of content is the inclusive one-column edge; three columns start above it.
    await expectTracksAtContent(page, 'statistic-group-auto-three', 30, 1);
    await expectTracksAtContent(page, 'statistic-group-auto-three', 31, 3);
    await expectTracksAtContent(page, 'statistic-group-auto-three', 40, 3);
    await expectTracksAtContent(page, 'statistic-group-auto-three', 60, 3);
    // The same width gives columns={3} the same count.
    await expectTracksAtContent(page, 'statistic-group-fixed-three', 30, 1);
    await expectTracksAtContent(page, 'statistic-group-fixed-three', 31, 3);

    // Three columns draw vertical dividers; one column draws horizontal ones.
    const root = page.locator('#statistic-group-auto-three');
    await expect
      .poll(() => cellBorders(root))
      .toEqual([
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
    await expectTracksAtContent(page, 'statistic-group-auto-three', 24, 1);
    await expect
      .poll(() => cellBorders(root))
      .toEqual([
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
  });

  test('an automatic group of four steps 1, 2, 4 columns and is never 3 + 1', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    // One column below 33rem of content, two from there, four from 67rem. The sweep takes the
    // 50 to 67rem band where `auto-fit` alone would lay out three 16rem tracks and a lone fourth.
    const steps: Array<[number, number]> = [
      [20, 1],
      [30, 1],
      [32, 1],
      [33, 2],
      [38, 2],
      [49, 2],
      [50, 2],
      [58, 2],
      [66, 2],
      [67, 4],
      [80, 4],
    ];
    const seen: number[] = [];
    for (const [contentRem, tracks] of steps) {
      await expectTracksAtContent(page, 'statistic-group-auto-four', contentRem, tracks);
      seen.push(await trackCount(page.locator('#statistic-group-auto-four')));
    }
    expect(seen).not.toContain(3);
  });

  /**
   * A divider under a stacked cell sits midway between two statistics: the distance from the
   * value's bottom to the rule equals the distance from the rule to the next label's top.
   */
  async function dividerOffsets(root: Locator): Promise<Array<{ above: number; below: number }>> {
    return root.locator('> .cinder-statistic-group__grid').evaluate((grid) => {
      const cells = Array.from(grid.querySelectorAll<HTMLElement>(':scope > .cinder-statistic'));
      return cells.slice(0, -1).map((cell, index) => {
        const rect = cell.getBoundingClientRect();
        const rule = parseFloat(getComputedStyle(cell).borderBlockEndWidth);
        const value = cell.querySelector('.cinder-statistic__value')!.getBoundingClientRect();
        const nextLabel = cells[index + 1]!.querySelector(
          '.cinder-statistic__label',
        )!.getBoundingClientRect();
        return { above: rect.bottom - rule - value.bottom, below: nextLabel.top - rect.bottom };
      });
    });
  }

  /**
   * The track count changes the frame a container query flips, but the first cell's rule and end
   * padding keep their pre-resize values for about two more frames. Wait until the rule is drawn
   * (1px) and the cell has end padding, then measure.
   */
  async function drawnDividerOffsets(
    root: Locator,
    message: string,
  ): Promise<Array<{ above: number; below: number }>> {
    const firstCell = root.locator('> .cinder-statistic-group__grid > .cinder-statistic').first();
    await expect
      .poll(
        () =>
          firstCell.evaluate((cell) => {
            const style = getComputedStyle(cell);
            return {
              rule: style.borderBlockEndWidth,
              padded: parseFloat(style.paddingBlockEnd) > 0,
            };
          }),
        { message: `${message}: the stacked rule is drawn` },
      )
      .toEqual({ rule: '1px', padded: true });
    return dividerOffsets(root);
  }

  test('a stacked divider is centred between two statistics at 375px', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    await resizeAndSettle(page, { width: 375, height: 900 });
    // Four layouts draw a horizontal rule under a cell: a fixed single column, a fixed three
    // that collapsed, an automatic three that collapsed, and a fixed four under 18rem.
    for (const id of [
      'statistic-group-fixed-one',
      'statistic-group-fixed-three',
      'statistic-group-auto-three',
    ]) {
      const root = page.locator(`#${id}`);
      await expect.poll(() => trackCount(root), { message: `${id} is stacked` }).toBe(1);
      const offsets = await drawnDividerOffsets(root, id);
      expect(offsets).toHaveLength(2);
      for (const { above, below } of offsets) {
        expect(above, `${id}: space above the rule`).toBeGreaterThan(0);
        expect(
          Math.abs(above - below),
          `${id}: ${above}px above, ${below}px below`,
        ).toBeLessThanOrEqual(1);
      }
    }
    const four = page.locator('#statistic-group-fixed-four');
    await setInlineSize(four, 240);
    await expectContentWidth(four, 240);
    await expect.poll(() => trackCount(four)).toBe(1);
    for (const { above, below } of await drawnDividerOffsets(four, 'fixed four at 240px')) {
      expect(above).toBeGreaterThan(0);
      expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
    }
  });

  /** The space on each side of a vertical rule: the cell's own end padding and the gap to its neighbour. */
  async function columnRuleSpace(
    root: Locator,
  ): Promise<Array<{ rule: number; padding: number; gap: number }>> {
    return root.locator('> .cinder-statistic-group__grid').evaluate((grid) => {
      const cells = Array.from(grid.querySelectorAll<HTMLElement>(':scope > .cinder-statistic'));
      return cells.slice(0, -1).map((cell, index) => {
        const style = getComputedStyle(cell);
        return {
          rule: parseFloat(style.borderInlineEndWidth),
          padding: parseFloat(style.paddingInlineEnd),
          gap: cells[index + 1]!.getBoundingClientRect().left - cell.getBoundingClientRect().right,
        };
      });
    });
  }

  test('an automatic group of four draws the dividers columns={4} draws at each step', async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage, 'statistic-group-three');
    const auto = page.locator('#statistic-group-auto-four');
    const fixed = page.locator('#statistic-group-fixed-four');

    // Stacked (one track, below 33rem): a rule under each cell but the last, midway between
    // two statistics.
    await expectTracksAtContent(page, 'statistic-group-auto-four', 24, 1);
    await expect
      .poll(() => cellBorders(auto))
      .toEqual([
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '1px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
    const stacked = await drawnDividerOffsets(auto, 'auto four stacked');
    expect(stacked).toHaveLength(3);
    for (const { above, below } of stacked) {
      expect(above, 'space above the rule').toBeGreaterThan(0);
      expect(Math.abs(above - below), `${above}px above, ${below}px below`).toBeLessThanOrEqual(1);
    }

    // Two tracks (33rem up to 67rem): a vertical rule after the first column, none at a row end,
    // with the same spacing columns={4} gives its own two-track step.
    await expectTracksAtContent(page, 'statistic-group-auto-four', 38, 2);
    await expect
      .poll(() => cellBorders(auto))
      .toEqual([
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '0px', blockEnd: '0px' },
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
    await expectTracksAtContent(page, 'statistic-group-fixed-four', 28, 2);
    const fixedSpace = await columnRuleSpace(fixed);
    const autoSpace = await columnRuleSpace(auto);
    expect(fixedSpace[0]!.rule).toBe(1);
    for (const index of [0, 2]) {
      expect(autoSpace[index]!.rule).toBe(fixedSpace[0]!.rule);
      expect(Math.abs(autoSpace[index]!.padding - fixedSpace[0]!.padding)).toBeLessThanOrEqual(1);
      expect(Math.abs(autoSpace[index]!.gap - fixedSpace[0]!.gap)).toBeLessThanOrEqual(1);
    }

    // Four tracks (from 67rem): a vertical rule between every pair, none after the last.
    await expectTracksAtContent(page, 'statistic-group-auto-four', 80, 4);
    await expect
      .poll(() => cellBorders(auto))
      .toEqual([
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '1px', blockEnd: '0px' },
        { inlineEnd: '0px', blockEnd: '0px' },
      ]);
  });
});
