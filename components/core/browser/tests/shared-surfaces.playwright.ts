import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// The 2026-11-28 design review of the Sorter boards, built from real Cinder markup: parts that sit
// together share one surface, one text edge and one centre line, and phone controls are drawn
// compact while only their hit area grows. Each describe block holds one finding.

const ROUTE = fixtureRoute('shared-surfaces');

async function openAt(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(ROUTE, { waitUntil: 'load' });
}

async function withTouch<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 375, height: 900 },
  });
  try {
    const page = await context.newPage();
    await page.goto(ROUTE, { waitUntil: 'load' });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    return await run(page);
  } finally {
    await context.close();
  }
}

/** The left edge of the first text in an element, which is what a reader lines up. */
function textLeft(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          (node.textContent ?? '').trim() === ''
            ? NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      });
      const node = walker.nextNode();
      if (node === null) throw new Error('no text');
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    });
}

type BarButtons = { heights: number[]; hitHeights: number[]; painted: number };

function barButtons(page: Page): Promise<BarButtons> {
  return page.getByTestId('docked-bar').evaluate((root): BarButtons => {
    const buttons = [
      ...root.querySelectorAll<HTMLElement>('.cinder-docked-action-bar .cinder-button'),
    ];
    const probe = document.createElement('div');
    probe.style.blockSize = 'var(--_cinder-painted-height-md)';
    document.body.append(probe);
    const painted = probe.getBoundingClientRect().height;
    probe.remove();
    return {
      heights: buttons.map((button) => button.getBoundingClientRect().height),
      hitHeights: buttons.map((button) => {
        const before = getComputedStyle(button, '::before');
        const height = button.getBoundingClientRect().height;
        if (before.position !== 'absolute') return height;
        return height - parseFloat(before.top) - parseFloat(before.bottom);
      }),
      painted,
    };
  });
}

test.describe('DockedActionBar', () => {
  test('its text shares the list text edge at 1280px', async ({ page }) => {
    await openAt(page, 1280);
    const bar = await textLeft(page, '[data-testid="docked-bar-text"]');
    const list = await textLeft(
      page,
      '[data-testid="docked-bar"] .cinder-grouped-list-item__title',
    );
    expect(Math.abs(bar - list)).toBeLessThanOrEqual(1);
  });

  test('a narrow bar under a mouse keeps compact buttons', async ({ page }) => {
    await openAt(page, 375);
    const measured = await barButtons(page);
    for (const height of measured.heights) expect(height).toBeCloseTo(measured.painted, 0);
  });

  test('under touch the buttons are drawn compact and only their hit area reaches 44px', async ({
    browser,
  }) => {
    await withTouch(browser, async (page) => {
      const measured = await barButtons(page);
      for (const height of measured.heights) expect(height).toBeLessThan(44);
      for (const hit of measured.hitHeights) expect(hit).toBeGreaterThanOrEqual(44);
    });
  });

  test('below 40rem the content stacks above the actions', async ({ page }) => {
    await openAt(page, 600);
    const [content, actions] = await Promise.all([
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__content').boundingBox(),
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__actions').boundingBox(),
    ]);
    expect(content).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(content!.y + content!.height).toBeLessThanOrEqual(actions!.y + 1);
  });

  test('at 1280px the content and actions share one row', async ({ page }) => {
    await openAt(page, 1280);
    const [content, actions] = await Promise.all([
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__content').boundingBox(),
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__actions').boundingBox(),
    ]);
    expect(
      Math.abs(content!.y + content!.height / 2 - (actions!.y + actions!.height / 2)),
    ).toBeLessThanOrEqual(1);
  });
});

type RowCentres = { row: number; titleLine: number; parts: Record<string, number> }[];

function trailingCentres(page: Page): Promise<RowCentres> {
  return page.getByTestId('trailing').evaluate((root): RowCentres => {
    const centre = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    return [...root.querySelectorAll('.cinder-grouped-list-item')].map((row) => {
      const content = row.querySelector('.cinder-grouped-list-item__content')!;
      const style = getComputedStyle(content);
      const box = content.getBoundingClientRect();
      const inner =
        box.top +
        parseFloat(style.paddingTop) +
        (box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / 2;
      const parts: Record<string, number> = {};
      for (const [name, selector] of [
        ['value', '.cinder-grouped-list-item__trailing'],
        ['chevron', '.cinder-grouped-list-item__chevron svg'],
        ['button', '.cinder-grouped-list-item__actions .cinder-button'],
      ] as const) {
        const element = row.querySelector(selector);
        if (element !== null) parts[name] = centre(element);
      }
      const title = row.querySelector('.cinder-grouped-list-item__title')!;
      const titleLine =
        title.getBoundingClientRect().top +
        Number.parseFloat(getComputedStyle(title).lineHeight) / 2;
      return { row: inner, titleLine, parts };
    });
  });
}

test.describe('GroupedListItem trailing cluster', () => {
  test('at 1280px a two-line row with text actions centres its value with its button', async ({
    page,
  }) => {
    await openAt(page, 1280);
    const rows = await trailingCentres(page);
    expect(rows).toHaveLength(2);
    // The status sat about 10px above the button's centre line before the fix.
    const withActions = rows[1]!;
    expect(Object.keys(withActions.parts).toSorted()).toEqual(['button', 'value']);
    for (const centre of Object.values(withActions.parts)) {
      expect(Math.abs(centre - withActions.row)).toBeLessThanOrEqual(1);
    }
  });

  test('at 1280px a linked two-line row keeps its value on the title line and centres its chevron on the row', async ({
    page,
  }) => {
    // Owner decision (2026-11-28): every list places its times alike, on the title's first line;
    // centring every wide row put Home's times in two places beside narrower cards. The disclosure
    // chevron is the exception: it says the whole row opens, so it centres on the row (COR-2688;
    // owner, 2026-11-29, when the two decisions met).
    await openAt(page, 1280);
    const [linked] = await trailingCentres(page);
    expect(Object.keys(linked!.parts).toSorted()).toEqual(['chevron', 'value']);
    expect(Math.abs(linked!.parts['value']! - linked!.titleLine)).toBeLessThanOrEqual(1);
    expect(Math.abs(linked!.parts['chevron']! - linked!.row)).toBeLessThanOrEqual(1);
  });
});

type SurfaceStyle = { background: string; borderWidth: string; radius: string };

/** The fill, edge and corner of each selector's surface. */
async function surfaces(page: Page, selectors: string[]): Promise<SurfaceStyle[]> {
  // The fixture mounts after window load, and `evaluate` does not wait for an element.
  await Promise.all(
    selectors.map((selector) => page.locator(selector).first().waitFor({ state: 'attached' })),
  );
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return {
          background: style.backgroundColor,
          borderWidth: style.borderTopStyle === 'none' ? '0px' : style.borderTopWidth,
          radius: style.borderTopLeftRadius,
        };
      }),
    selectors,
  );
}

const GROUPED_LIST_SURFACE = '[data-testid="statistics"] .cinder-grouped-list__group';

for (const theme of ['light', 'dark'] as const) {
  test(`in ${theme} a grouped FormSection and a Table are the GroupedList surface, with its 16px inset`, async ({
    page,
  }) => {
    await openInTheme(page, theme);
    const root = '[data-testid="surfaces"]';
    const [list, form, table] = await surfaces(page, [
      `${root} .cinder-grouped-list__group`,
      `${root} .cinder-form-section__grid`,
      `${root} .cinder-table-scroll`,
    ]);
    expect(form).toEqual(list);
    expect(table).toEqual(list);
    // The Table's body cells paint the same fill as the list, not the page's.
    const [fills] = await paintedPairs(page, [
      [`${root} .cinder-table__body .cinder-table__cell`, `${root} .cinder-grouped-list__group`],
    ]);
    expect(okDistance(...fills!)).toBeLessThan(0.5);
    const inset = async (surface: string, text: string) =>
      (await textLeft(page, `${root} ${text}`)) -
      (await page.locator(`${root} ${surface}`).first().boundingBox())!.x;
    const listInset = await inset(
      '.cinder-grouped-list__group',
      '.cinder-grouped-list-item__title',
    );
    expect(
      Math.abs((await inset('.cinder-table-scroll', '.cinder-table__cell')) - listInset),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        (await inset('.cinder-form-section__grid', '.cinder-form-section__grid label')) - listInset,
      ),
    ).toBeLessThanOrEqual(1);
  });
}

test('a FormSection heading at level 2 is the size of a Section title at level 2', async ({
  page,
}) => {
  await openAt(page, 1280);
  const sizes = await Promise.all(
    ['.cinder-section__title', '.cinder-form-section__heading'].map((selector) =>
      page
        .locator(`[data-testid="surfaces"] ${selector}`)
        .first()
        .evaluate((element) => getComputedStyle(element).fontSize),
    ),
  );
  expect(sizes[1]).toBe(sizes[0]);
});

test.describe('StatisticGroup', () => {
  test('a stat whose label wraps keeps its value on its neighbours’ line', async ({ page }) => {
    // Narrow enough that the longest label wraps, wide enough that the group keeps 3 columns.
    await openAt(page, 640);
    // `evaluateAll` reads whatever is there, so wait for the group's first label.
    await page.getByTestId('statistics').locator('.cinder-statistic__label').first().waitFor();
    const tops = await page
      .getByTestId('statistics')
      .locator('.cinder-statistic-group')
      .first()
      .locator('.cinder-statistic__value')
      .evaluateAll((values) => values.map((value) => value.getBoundingClientRect().top));
    const labelHeights = await page
      .getByTestId('statistics')
      .locator('.cinder-statistic-group')
      .first()
      .locator('.cinder-statistic__label')
      .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
    // The fixture's middle label wraps at this width; the others are one line.
    expect(labelHeights[1]!).toBeGreaterThan(labelHeights[0]! + 4);
    for (const top of tops) expect(Math.abs(top - tops[0]!)).toBeLessThanOrEqual(1);
  });

  test('a group of label-and-value stats is exactly one stat tall: no empty tracks below', async ({
    page,
  }) => {
    await openAt(page, 1280);
    const measured = await page.getByTestId('statistics-plain').evaluate((root) => {
      const group = root.querySelector('.cinder-statistic-group')!.getBoundingClientRect();
      const label = root.querySelector('.cinder-statistic__label')!.getBoundingClientRect();
      const value = root.querySelector('.cinder-statistic__value')!.getBoundingClientRect();
      return {
        groupBottom: group.bottom,
        valueBottom: value.bottom,
        labelTop: label.top,
        groupTop: group.top,
      };
    });
    // The subgrid's empty caption and change tracks once took the grid's row gap: 20px of nothing.
    expect(Math.abs(measured.groupBottom - measured.valueBottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(measured.labelTop - measured.groupTop)).toBeLessThanOrEqual(1);
  });

  test('the default group is the GroupedList surface: its fill, no border, its radius', async ({
    page,
  }) => {
    await openAt(page, 1280);
    const [group, list] = await surfaces(page, [
      '[data-testid="statistics"] .cinder-statistic-group',
      GROUPED_LIST_SURFACE,
    ]);
    expect(group).toEqual(list);
  });
});

type PhoneTable = {
  overflows: boolean;
  pageScrollsSideways: boolean;
  fadeOpacity: number;
  firstCellLeftBefore: number;
  firstCellLeftAfter: number;
  scrollLeft: number;
};

function phoneTable(page: Page): Promise<PhoneTable> {
  return page.getByTestId('table').evaluate(async (root): Promise<PhoneTable> => {
    const scroller = root.querySelector<HTMLElement>('.cinder-table-scroll')!;
    const firstCell = () =>
      root.querySelector('tbody tr td, tbody tr th')!.getBoundingClientRect().left;
    const fadeOpacity = Number.parseFloat(getComputedStyle(scroller, '::after').opacity);
    const before = firstCell();
    scroller.scrollLeft = 120;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      overflows: scroller.scrollWidth > scroller.clientWidth,
      pageScrollsSideways: document.documentElement.scrollWidth > window.innerWidth,
      fadeOpacity,
      firstCellLeftBefore: before,
      firstCellLeftAfter: firstCell(),
      scrollLeft: scroller.scrollLeft,
    };
  });
}

test.describe('Table on a phone', () => {
  test('at 375px a wide table scrolls in its frame with a cue', async ({ page }) => {
    await openAt(page, 375);
    // Before the fix the scroll box grew to the table in the page's grid: it never overflowed,
    // drew no fade, and the page itself scrolled sideways.
    const table = await phoneTable(page);
    expect(table.overflows).toBe(true);
    expect(table.pageScrollsSideways).toBe(false);
    expect(table.fadeOpacity).toBeGreaterThan(0.5);
    expect(table.scrollLeft).toBeGreaterThan(0);
    // The columns scroll together: no column is pinned (a pinned first column broke the row
    // rules in the Linux renderer, so it was left out).
    expect(table.firstCellLeftAfter).toBeLessThan(table.firstCellLeftBefore - 100);
  });

  test('a sticky header stays over the body when the body scrolls under it', async ({ page }) => {
    await openAt(page, 375);
    const onTop = await page.getByTestId('table-sticky').evaluate(async (root) => {
      const scroller = root.querySelector<HTMLElement>('.cinder-table-scroll')!;
      scroller.scrollIntoView({ block: 'center' });
      scroller.scrollTop = 60;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const header = root.querySelector('thead tr > :first-child')!;
      const box = header.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
      return { scrolled: scroller.scrollTop > 0, onTop: header === hit || header.contains(hit) };
    });
    expect(onTop.scrolled).toBe(true);
    expect(onTop.onTop).toBe(true);
  });
});

/** How many average characters wide an element's widest line is. */
function measureInCharacters(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const probe = document.createElement('span');
      probe.textContent = '0';
      probe.style.font = getComputedStyle(element).font;
      probe.style.position = 'absolute';
      document.body.append(probe);
      const zero = probe.getBoundingClientRect().width;
      probe.remove();
      return element.getBoundingClientRect().width / zero;
    });
}

test.describe('Measure', () => {
  test('a PageHeader description and a GroupedListItem subtitle stop at about 70ch at 1920px', async ({
    page,
  }) => {
    await openAt(page, 1920);
    for (const selector of [
      '[data-testid="measure"] .cinder-page-header__description',
      '[data-testid="measure"] .cinder-grouped-list-item__subtitle',
    ]) {
      expect(await measureInCharacters(page, selector)).toBeLessThanOrEqual(70.5);
    }
  });
});

type Theme = 'light' | 'dark';

async function openInTheme(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page
    .context()
    .addInitScript(([key, value]) => localStorage.setItem(key, value), [
      'browser-fixture-theme',
      theme,
    ] as const);
  await openAt(page, 1280);
}

/**
 * The painted colours of each pair of elements. Each colour is drawn into a canvas pixel over the
 * colours behind it, so any colour function the browser accepts (oklch, color-mix, light-dark)
 * is read back as the sRGB it paints. A selector ending in ` @border` reads that element's
 * top border, painted over its own background.
 */
async function paintedPairs(
  page: Page,
  pairs: ReadonlyArray<readonly [string, string]>,
): Promise<ReadonlyArray<readonly [Rgb, Rgb]>> {
  // The fixture imports its scenes asynchronously. At window load the page can still be empty.
  const selectors = new Set(pairs.flat().map((selector) => selector.replace(/ @border$/u, '')));
  await Promise.all(
    [...selectors].map((selector) => page.locator(selector).first().waitFor({ state: 'visible' })),
  );
  return page.evaluate(
    ({ pairs }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const opaque = (color: string) =>
        !/rgba\(0, 0, 0, 0\)|transparent/.test(color) && !color.includes('/ 0)');
      /** The colour a selector paints, over every colour behind it down to the page. */
      const painted = (selector: string): [number, number, number] => {
        const border = selector.endsWith(' @border');
        const element = document.querySelector(border ? selector.slice(0, -8) : selector);
        if (!element) throw new Error(`Missing paint target: ${selector}`);
        const layers: string[] = [];
        if (border) layers.push(getComputedStyle(element).borderTopColor);
        for (let node: Element | null = element; node !== null; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor;
          layers.unshift(color);
          if (opaque(color)) break;
        }
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        for (const layer of layers) {
          context.fillStyle = layer;
          context.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        return [r!, g!, b!];
      };
      return pairs.map(([a, b]) => [painted(a), painted(b)] as const);
    },
    { pairs },
  );
}

type Rgb = readonly [number, number, number];

function linear(value: number): number {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** The WCAG 2 contrast ratio of two colours. */
function contrastRatio(first: Rgb, second: Rgb): number {
  const luminance = ([r, g, b]: Rgb) =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const light = Math.max(luminance(first), luminance(second));
  const dark = Math.min(luminance(first), luminance(second));
  return (light + 0.05) / (dark + 0.05);
}

/** The OKLab distance of two colours, times 100: about 2 is a just-visible difference. */
function okDistance(first: Rgb, second: Rgb): number {
  const lab = ([r, g, b]: Rgb) => {
    const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [x, y] = [lab(first), lab(second)];
  return 100 * Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`Colour in ${theme}`, () => {
    test('every banner tone draws one edge, its own fill, and the neutral fill stands off the page', async ({
      page,
    }) => {
      await openInTheme(page, theme);
      const variants = ['neutral', 'info', 'warning'];
      const banner = (variant: string) =>
        `[data-testid="banners"] .cinder-banner[data-cinder-variant="${variant}"]`;
      const edges = await paintedPairs(
        page,
        variants.map((variant) => [`${banner(variant)} @border`, banner(variant)] as const),
      );
      for (const [edge, fill] of edges) expect(okDistance(edge, fill)).toBeLessThan(0.5);
      const [neutralOnPage] = await paintedPairs(page, [
        [banner('neutral'), '[data-testid="banners"]'],
      ]);
      // The grey neutral fill measured about 1 against a light page before the fix: faded.
      expect(okDistance(...neutralOnPage!)).toBeGreaterThanOrEqual(3);
    });

    for (const surface of ['badges', 'badges-raised'] as const) {
      test(`every badge tone keeps a pill fill that stands off ${surface}`, async ({ page }) => {
        await openInTheme(page, theme);
        const variants = ['neutral', 'info', 'accent', 'success', 'warning', 'danger'];
        const pairs = await paintedPairs(
          page,
          variants.map(
            (variant) =>
              [
                `[data-testid="${surface}"] .cinder-badge[data-cinder-variant="${variant}"]`,
                `[data-testid="${surface}"]`,
              ] as const,
          ),
        );
        // The accent pill measured 1.8 on a raised surface in dark before the fix: a label with
        // no visible fill, so it changed shape with the theme.
        const floor = surface === 'badges-raised' ? 3 : 2;
        for (const [badge, ground] of pairs) {
          expect(okDistance(badge, ground)).toBeGreaterThanOrEqual(floor);
        }
      });
    }

    test('each meter segment tone stands off the track', async ({ page }) => {
      await openInTheme(page, theme);
      const pairs = await paintedPairs(
        page,
        [0, 1, 2].map(
          (tier) =>
            [
              `[data-testid="meter"] .cinder-meter__share[data-cinder-tier="${tier}"]`,
              '[data-testid="meter"] .cinder-meter__track',
            ] as const,
        ),
      );
      // Each tone is a visible step from the one before it.
      for (const [index, [share]] of pairs.slice(1).entries()) {
        expect(okDistance(share, pairs[index]![0])).toBeGreaterThanOrEqual(5);
      }
      for (const [share, track] of pairs) {
        if (theme === 'dark') {
          // Dark tones mixed toward the raised surface measured 3.4 and 2.0 to 1 against the
          // track before the fix; they rise away from it now.
          expect(contrastRatio(share, track)).toBeGreaterThanOrEqual(3);
        } else {
          // Light tones are paler steps of the accent over a grey track: a tint, never the
          // track's own grey.
          expect(okDistance(share, track)).toBeGreaterThanOrEqual(8);
        }
      }
    });
  });
}

type PhoneTrail = {
  chevronInkLeft: number;
  titleLeft: number;
  backRight: number;
  currentLeft: number;
  separators: { left: number; right: number; text: string }[];
};

function phoneTrail(page: Page): Promise<PhoneTrail> {
  return page.getByTestId('breadcrumbs').evaluate((root): PhoneTrail => {
    const path = root.querySelector<SVGGraphicsElement>('.cinder-breadcrumbs__back-icon path')!;
    const svg = path.ownerSVGElement!;
    // The path's own box in the 24-unit view box, scaled to the drawn icon: its ink, not its box.
    const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    const strokeHalf = parseFloat(getComputedStyle(path).strokeWidth) / 2;
    const chevronInkLeft =
      svg.getBoundingClientRect().left + (path.getBBox().x - strokeHalf) * scale;
    const walker = document.createTreeWalker(
      root.querySelector('.cinder-page-header__title')!,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) =>
          (node.textContent ?? '').trim() === ''
            ? NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      },
    );
    const range = document.createRange();
    range.selectNodeContents(walker.nextNode()!);
    return {
      chevronInkLeft,
      titleLeft: range.getBoundingClientRect().left,
      backRight: root.querySelector('.cinder-breadcrumbs__back')!.getBoundingClientRect().right,
      currentLeft: root.querySelector('.cinder-breadcrumbs__current')!.getBoundingClientRect().left,
      separators: [...root.querySelectorAll<HTMLElement>('.cinder-breadcrumbs__separator')]
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => ({
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
          text: element.textContent?.trim() ?? '',
        })),
    };
  });
}

test.describe('Breadcrumbs phone form', () => {
  test('a separator stands between the back link and the current page', async ({ page }) => {
    await openAt(page, 375);
    const trail = await phoneTrail(page);
    expect(trail.separators).toHaveLength(1);
    const [separator] = trail.separators;
    expect(separator!.text).toBe('/');
    expect(separator!.left).toBeGreaterThanOrEqual(trail.backRight);
    expect(separator!.right).toBeLessThanOrEqual(trail.currentLeft);
  });

  test("the back chevron's ink starts on the page title's edge", async ({ page }) => {
    await openAt(page, 375);
    const trail = await phoneTrail(page);
    expect(Math.abs(trail.chevronInkLeft - trail.titleLeft)).toBeLessThanOrEqual(1);
    // Only the chevron hangs: the link's box, and the hit area it carries, start on the trail's
    // edge, so a trail that clips sideways never cuts a tap target (design review regression: a
    // hanging link lost the left of its hit area under Interborough's clipping top bar).
    const [link, nav] = await Promise.all([
      page.locator('[data-testid="breadcrumbs"] .cinder-breadcrumbs__back').boundingBox(),
      page.locator('[data-testid="breadcrumbs"] nav.cinder-breadcrumbs').boundingBox(),
    ]);
    expect(link!.x).toBeGreaterThanOrEqual(nav!.x - 0.5);
    // A short parent label ("Mail") still answers a tap 44px wide, reaching past the link's end.
    const hitWidth = await page
      .locator('[data-testid="breadcrumbs"] .cinder-breadcrumbs__back')
      .evaluate((element) => Number.parseFloat(getComputedStyle(element, '::after').width));
    expect(link!.width).toBeLessThan(44);
    expect(hitWidth).toBeGreaterThanOrEqual(44);
  });
});
