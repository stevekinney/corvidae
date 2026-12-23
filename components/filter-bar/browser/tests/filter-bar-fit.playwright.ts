import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, type Locator, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const FILTER_BAR_ROUTE = fixtureRoute('filter-bar');

/**
 * What the wide form's controls need, measured in a bar wide enough to hold them: every control at
 * its own width and margins (the segmented track has a negative one), the gaps between them, and
 * the search field at its flex basis, which is the least it is drawn at before the bar folds.
 */
async function wideNeed(bar: Locator): Promise<number> {
  return bar.evaluate((element) => {
    const row = element.querySelector<HTMLElement>('.cinder-filter-bar__row');
    if (row === null) throw new Error('The bar drew no row');
    const items: HTMLElement[] = [];
    const collect = (parent: Element): void => {
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement)) continue;
        const style = getComputedStyle(child);
        if (style.display === 'contents') collect(child);
        else if (style.display !== 'none' && style.position !== 'absolute') items.push(child);
      }
    };
    collect(row);
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    let need = gap * Math.max(0, items.length - 1);
    for (const item of items) {
      const style = getComputedStyle(item);
      need += item.classList.contains('cinder-filter-bar__search')
        ? Number.parseFloat(style.flexBasis)
        : item.getBoundingClientRect().width +
          Number.parseFloat(style.marginLeft) +
          Number.parseFloat(style.marginRight);
    }
    return need;
  });
}

async function setBarWidth(bar: Locator, width: number): Promise<void> {
  await bar.evaluate((element, inlineSize) => {
    (element as HTMLElement).style.inlineSize = `${String(inlineSize)}px`;
  }, width);
}

async function rowOverflow(bar: Locator): Promise<number> {
  return bar.evaluate((element) => {
    const row = element.querySelector<HTMLElement>('.cinder-filter-bar__row');
    if (row === null) throw new Error('The bar drew no row');
    return row.scrollWidth - row.clientWidth;
  });
}

test.describe('FilterBar folds by its measured width', () => {
  test.beforeEach(async ({ page }) => {
    await resizeAndSettle(page, { width: 2400, height: 900 });
    await page.goto(FILTER_BAR_ROUTE, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
  });

  test('contains long choice facets and preserves short choice and Escape behavior', async ({
    page,
  }) => {
    await page.goto(`${FILTER_BAR_ROUTE}&choice-containment=1`, { waitUntil: 'load' });
    const bar = page.getByRole('search', { name: 'Choice facet containment' });
    await bar.getByRole('button', { name: 'Outcome', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Outcome' });
    const last = dialog.getByRole('radio', { name: 'Outcome 20' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('overflow-y', 'auto');
    expect(await dialog.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    expect(
      await last.evaluate((element) => {
        const surface = element.closest('[role="dialog"]')!;
        return element.getBoundingClientRect().top >= surface.getBoundingClientRect().bottom;
      }),
    ).toBe(true);
    await last.scrollIntoViewIfNeeded();
    expect(
      await last.evaluate((element) => {
        const option = element.getBoundingClientRect();
        const surface = element.closest('[role="dialog"]')!.getBoundingClientRect();
        return option.top >= surface.top && option.bottom <= surface.bottom;
      }),
    ).toBe(true);
    await last.check();
    await expect(
      bar.getByRole('button', { name: 'Outcome: Outcome 20', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(
      bar.getByRole('button', { name: 'Outcome: Outcome 20', exact: true }),
    ).toBeFocused();

    await bar.getByRole('button', { name: 'Agent: Tool runner', exact: true }).click();
    const short = page.getByRole('dialog', { name: 'Agent' });
    expect(await short.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(
      true,
    );
    await short.getByRole('radio', { name: 'Assistant' }).check();
    await expect(bar.getByRole('button', { name: 'Agent: Assistant', exact: true })).toBeVisible();
  });

  test('stays wide down to the width its controls need, folds just under it, and unfolds when it widens', async ({
    page,
  }) => {
    const bar = page.getByRole('search', { name: 'Workflow filters' });
    await setBarWidth(bar, 2000);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    // The applied chip is part of the row the bar must fit.
    await expect(
      bar.getByRole('button', { name: 'Agent: Tool runner', exact: true }),
    ).toBeVisible();
    const need = Math.ceil(await wideNeed(bar));

    await setBarWidth(bar, need + 2);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);

    // Search folds away before the segments do: the search field is the first control to go, so a
    // bar just under its wide need keeps the segments and shows the search as an icon button.
    await setBarWidth(bar, need - 4);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'search-folded');
    await expect(bar.getByRole('radiogroup')).toBeVisible();
    await expect(bar.getByRole('searchbox')).toHaveCount(0);
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);

    // The 320px container is still in the desktop viewport. Medium deliberately wraps there so
    // its applied filter stays reachable; it fits without horizontal overflow, so it must not
    // narrow merely because a previous fixture treated 320px as a phone breakpoint.
    await setBarWidth(bar, 320);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);

    // The phone breakpoint, rather than the desktop container width above, is the controlled
    // responsive condition that reaches the narrow form.
    await resizeAndSettle(page, { width: 375, height: 900 });
    await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);

    await resizeAndSettle(page, { width: 2400, height: 900 });
    await setBarWidth(bar, need + 2);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  });

  // The fixture's second bar sits in an 880px column: under the wide form's need (about 945px for
  // this content), over the least the segments need beside an icon button (about 800px). Search
  // folds into the icon button first, and the segments are still segments (COR-2449, AC4).
  test('the 880px column folds the search into an icon button and keeps the segments as segments', async ({
    page,
  }) => {
    const wideBar = page.getByRole('search', { name: 'Workflow filters' });
    await setBarWidth(wideBar, 2000);
    await expect(wideBar).toHaveAttribute('data-cinder-layout', 'wide');
    expect(Math.ceil(await wideNeed(wideBar))).toBeGreaterThan(880);

    const bar = page.getByRole('search', { name: 'Run filters in a narrower column' });
    await expect(bar).toHaveAttribute('data-cinder-layout', 'search-folded');
    await expect(bar.getByRole('searchbox')).toHaveCount(0);
    await expect(bar.locator('.cinder-filter-bar__search-button')).toBeVisible();
    // The segments are still the radio group, not the folded Status select.
    await expect(bar.getByRole('radiogroup')).toBeVisible();
    await expect(bar.getByRole('radio')).toHaveCount(6);
    await expect(bar.locator('.cinder-filter-bar__segments-select')).toHaveCount(0);
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  });

  // Row 52x: the third bar holds three chips, two applied, in a column the medium form cannot hold.
  // The unapplied Workflow chip moves into the Filter menu before the bar folds to narrow, and the
  // applied Started by and Agent chips stay in the row with their remove buttons.
  test('a medium bar that cannot hold its chips moves the unapplied one into the Filter menu and keeps the applied ones in the row', async ({
    page,
  }) => {
    const bar = page.getByRole('search', { name: 'Run filters with chips folded in order' });
    await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(
      bar.getByRole('button', { name: 'Remove filter: Started by: Chats' }),
    ).toBeVisible();
    await expect(
      bar.getByRole('button', { name: 'Remove filter: Agent: Tool runner' }),
    ).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Workflow', exact: true })).toHaveCount(0);
    await bar.locator('.cinder-filter-bar__menu-button').click();
    await expect(
      page.locator('.cinder-filter-bar__menu .cinder-filter-bar__menu-label', {
        hasText: 'Workflow',
      }),
    ).toBeVisible();
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  });

  test('a folded bar unfolds once a removed chip makes room, with focus on the chip that is left', async ({
    page,
  }) => {
    const bar = page.getByRole('search', { name: 'Workflow filters' });
    await setBarWidth(bar, 2000);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    const need = Math.ceil(await wideNeed(bar));

    await setBarWidth(bar, need - 4);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'search-folded');

    // The applied chip is wider than the add chip it becomes, so the wide form fits again. The
    // chips are kept between the wide and search-folded forms, so unfolding leaves focus where it lands.
    await bar.getByRole('button', { name: 'Remove filter: Agent: Tool runner' }).click();
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    await expect(bar.getByRole('button', { name: 'Agent', exact: true })).toBeFocused();
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  });
});

test.describe('FilterBar measures its controls, not what they draw past their boxes', () => {
  // The clear button's 44px hit area runs past the search field's edge. Read from scrollWidth, a
  // typed query made a bar that fits fold the next time it measured (the agent Chats tab).
  test('a typed query and then a segment change keep a bar that fits wide', async ({ page }) => {
    await resizeAndSettle(page, { width: 2400, height: 900 });
    await page.goto(FILTER_BAR_ROUTE, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const bar = page.getByRole('search', { name: 'Workflow filters' });
    await setBarWidth(bar, 2000);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    // Exactly as wide as the wide form needs, with the search field at its end.
    await setBarWidth(bar, Math.ceil(await wideNeed(bar)) + 1);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');

    await bar.getByRole('searchbox').fill('needle');
    await expect(bar.getByRole('button', { name: /clear/i })).toBeVisible();
    await bar.getByRole('radio', { name: /^Running/ }).click();
    await expect(bar.getByRole('radio', { name: /^Running/ })).toBeChecked();
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    await expect(bar.getByRole('radio', { name: /^Waiting on you/ })).toBeVisible();
  });
});

// COR-2714: every control in the row is painted at a medium Button's height, on a fine pointer and
// on touch, and on touch each control reaches the 44px target through its hit area alone.
const SEGMENTS_SELECT = '.cinder-select[data-cinder-presentation="listbox"]';
const ROW_CONTROLS = {
  segments: '.cinder-segmented-control',
  select: SEGMENTS_SELECT,
  chip: '.cinder-filter-bar__chip',
  search: '.cinder-search-field',
  searchButton: '.cinder-filter-bar__search-button',
  menuButton: '.cinder-filter-bar__menu-button',
} as const;

const HEIGHT_CASES: readonly {
  layout: string;
  width: number;
  bar: string;
  controls: readonly (keyof typeof ROW_CONTROLS)[];
}[] = [
  {
    layout: 'narrow',
    width: 375,
    bar: 'Workflow filters',
    controls: ['select', 'menuButton'],
  },
  {
    layout: 'wide',
    width: 1600,
    bar: 'Workflow filters',
    controls: ['segments', 'chip', 'search'],
  },
  {
    layout: 'search-folded',
    width: 1600,
    bar: 'Run filters in a narrower column',
    controls: ['segments', 'chip', 'searchButton'],
  },
  {
    layout: 'medium',
    width: 1600,
    bar: 'Run filters with chips folded in order',
    controls: ['select', 'chip', 'searchButton', 'menuButton'],
  },
];

for (const pointer of [
  { name: 'a fine pointer', touch: false },
  { name: 'touch', touch: true },
]) {
  for (const { layout, width, bar: barName, controls } of HEIGHT_CASES) {
    test(`the ${layout} bar draws every control at a medium Button's height on ${pointer.name}`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        hasTouch: pointer.touch,
        isMobile: pointer.touch,
      });
      try {
        const page = await context.newPage();
        await page.goto(FILTER_BAR_ROUTE, { waitUntil: 'load' });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(
          pointer.touch,
        );
        const bar = page.getByRole('search', { name: barName });
        await expect(bar).toHaveAttribute('data-cinder-layout', layout);
        await bar.scrollIntoViewIfNeeded();

        // The token a medium Button paints at, in the page's own density.
        const buttonHeight = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.position = 'absolute';
          probe.style.inlineSize = '1px';
          probe.style.blockSize = 'var(--_cinder-painted-height-md)';
          document.body.append(probe);
          const height = probe.getBoundingClientRect().height;
          probe.remove();
          return height;
        });
        expect(buttonHeight).toBeGreaterThan(0);

        const measured = await bar.evaluate((root, selectors) => {
          const halfTouchTarget = 22;
          // Hit testing excludes the bottom and right edges. Probe one Chromium layout unit inside
          // those edges and the exact inclusive top and left edges of the 44px target.
          const lastInside = halfTouchTarget - 1 / 64;
          return Object.entries(selectors).flatMap(([kind, selector]) =>
            [...root.querySelectorAll<HTMLElement>(selector)].flatMap((control) => {
              const box = control.getBoundingClientRect();
              if (box.width === 0 || box.height === 0) return [];
              const centerX = box.left + box.width / 2;
              const centerY = box.top + box.height / 2;
              const reaches = (x: number, y: number): boolean => {
                const found = document.elementFromPoint(x, y);
                return found !== null && control.contains(found);
              };
              const touchTargets =
                kind === 'segments'
                  ? [...control.querySelectorAll<HTMLElement>('button:not(:disabled)')]
                  : [control];
              return [
                {
                  kind,
                  height: box.height,
                  probes: touchTargets
                    .map((target) => {
                      const targetBox = target.getBoundingClientRect();
                      const x = targetBox.left + targetBox.width / 2;
                      const y = targetBox.top + targetBox.height / 2;
                      const describe = (found: Element | null) =>
                        found === null
                          ? 'nothing'
                          : `${found.tagName.toLowerCase()}.${found.getAttribute('class')?.split(' ')[0] ?? ''}`;
                      return `box ${Math.round(targetBox.height)}h: above ${describe(
                        document.elementFromPoint(x, y - halfTouchTarget),
                      )}, below ${describe(document.elementFromPoint(x, y + lastInside))}`;
                    })
                    .join('; '),
                  tallEnough:
                    touchTargets.length > 0 &&
                    touchTargets.every((target) => {
                      const targetBox = target.getBoundingClientRect();
                      const x = targetBox.left + targetBox.width / 2;
                      const y = targetBox.top + targetBox.height / 2;
                      const top = document.elementFromPoint(x, y - halfTouchTarget);
                      const bottom = document.elementFromPoint(x, y + lastInside);
                      return target.contains(top) && target.contains(bottom);
                    }),
                  wideEnough:
                    box.width >= 44 ||
                    (reaches(centerX - halfTouchTarget, centerY) &&
                      reaches(centerX + lastInside, centerY)),
                },
              ];
            }),
          );
        }, ROW_CONTROLS);

        for (const kind of controls) {
          expect(
            measured.filter((control) => control.kind === kind).length,
            `${layout} bar draws a ${kind}`,
          ).toBeGreaterThan(0);
        }
        for (const control of measured) {
          expect(
            Math.abs(control.height - buttonHeight),
            `${control.kind} height`,
          ).toBeLessThanOrEqual(1);
          if (pointer.touch) {
            expect(
              control.tallEnough,
              `${control.kind} hit area is 44px tall (${control.probes})`,
            ).toBe(true);
            expect(control.wideEnough, `${control.kind} hit area is 44px wide`).toBe(true);
          }
        }
        // The Filter menu button is a real medium Button, so the select beside it matches it.
        const menuButton = bar.locator(ROW_CONTROLS.menuButton);
        if ((await menuButton.count()) > 0) {
          const box = await menuButton.boundingBox();
          expect(Math.abs((box?.height ?? 0) - buttonHeight)).toBeLessThanOrEqual(1);
        }
      } finally {
        await context.close();
      }
    });
  }
}

/** Whether the folded Status select shows its prefix and its value, and cuts the value short. */
async function statusTrigger(bar: Locator): Promise<{
  valueText: string;
  valueClipped: boolean;
  valueShown: boolean;
  prefixShown: boolean;
  besideFilter: boolean;
}> {
  return bar.evaluate((element) => {
    const text = element.querySelector<HTMLElement>(
      '.cinder-filter-bar__segments-select .cinder-select__text',
    );
    const value = text?.querySelector<HTMLElement>('.cinder-select__value');
    const prefix = text?.querySelector<HTMLElement>('.cinder-select__prefix');
    const select = element.querySelector<HTMLElement>('.cinder-filter-bar__segments-select');
    const filter = element.querySelector<HTMLElement>('.cinder-filter-bar__menu-button');
    if (!text || !value || !prefix || !select || !filter) {
      throw new Error('The folded bar drew no prefixed Status select and Filter button');
    }
    const shown = text.getBoundingClientRect();
    const inView = (part: HTMLElement): boolean => {
      const box = part.getBoundingClientRect();
      return box.width > 0 && box.top >= shown.top - 1 && box.bottom <= shown.bottom + 1;
    };
    return {
      valueText: value.textContent ?? '',
      valueClipped: value.scrollWidth > value.clientWidth,
      valueShown: inView(value),
      prefixShown: inView(prefix),
      besideFilter:
        Math.abs(select.getBoundingClientRect().top - filter.getBoundingClientRect().top) < 1,
    };
  });
}

test.describe('FilterBar folded Status select at 200% text (WCAG 1.4.4)', () => {
  test.beforeEach(async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto(FILTER_BAR_ROUTE, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
  });

  test('keeps the whole value in view, moving the Filter button under it, named Status', async ({
    page,
  }) => {
    const bar = page.getByRole('search', { name: 'Workflow filters' });
    await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
    const trigger = bar.getByRole('combobox', { name: 'Status', exact: true });
    await expect(trigger).toBeVisible();

    // At the default size the select, its prefix and its whole value share a line with Filter,
    // at a phone's width and at the narrowest one.
    for (const width of [375, 320]) {
      await resizeAndSettle(page, { width, height: 812 });
      await expect.poll(() => statusTrigger(bar).then((state) => state.besideFilter)).toBe(true);
      expect(await statusTrigger(bar)).toMatchObject({
        prefixShown: true,
        valueShown: true,
        valueClipped: false,
      });
    }

    // At 200% text the Filter button moves under the select, and the whole value stays in view.
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await expect.poll(() => statusTrigger(bar).then((state) => state.besideFilter)).toBe(false);
    expect(await statusTrigger(bar)).toMatchObject({
      valueText: 'All 19',
      valueShown: true,
      valueClipped: false,
    });
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
    // The prefix is not part of the name; the label names the control.
    await expect(trigger).toHaveAccessibleName('Status');
  });

  test('drops the visible "Status:" prefix before it truncates the value', async ({ page }) => {
    const bar = page.getByRole('search', { name: 'Workflow filters' });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    // A bar about as wide as the select needs for its value alone, not for "Status:" as well.
    await setBarWidth(bar, 220);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
    const geometry = await bar.evaluate((element) => {
      const select = element.querySelector('.cinder-filter-bar__segments-select');
      const text = element.querySelector(
        '.cinder-filter-bar__segments-select .cinder-select__text',
      );
      const prefix = text?.querySelector('.cinder-select__prefix');
      const value = text?.querySelector('.cinder-select__value');
      const width = (part: Element | null | undefined): number =>
        Math.round((part?.getBoundingClientRect().width ?? -1) * 10) / 10;
      const rows = (part: Element | null | undefined): string => {
        const box = part?.getBoundingClientRect();
        return box === undefined ? 'none' : `${Math.round(box.top)}..${Math.round(box.bottom)}`;
      };
      return `bar ${width(element)} select ${width(select)} text ${width(text)} ${rows(text)} prefix ${width(prefix)} ${rows(prefix)} value ${width(value)} ${rows(value)} flow ${text === null || text === undefined ? '' : getComputedStyle(text).flexFlow}`;
    });
    console.log(`status select geometry: ${geometry}`);
    await expect.poll(() => statusTrigger(bar).then((state) => state.prefixShown)).toBe(false);
    expect(await statusTrigger(bar)).toMatchObject({
      valueText: 'All 19',
      valueShown: true,
      valueClipped: false,
    });
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  });
});

test('shows a whole prefix when it fits and drops a long prefix before the value', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto(FILTER_BAR_ROUTE, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const bar = page.getByRole('search', { name: 'Workflow filters' });
  const text = bar.locator('.cinder-filter-bar__segments-select .cinder-select__text');
  const prefix = text.locator('.cinder-select__prefix');
  const value = text.locator('.cinder-select__value');
  await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
  // Exercise a prefix wider than its value without changing the fixture's accessible controls.
  await prefix.evaluate((element) => {
    element.textContent = 'Started by:';
  });
  await value.evaluate((element) => {
    element.textContent = 'Anyone';
  });
  await expect
    .poll(() => prefix.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1);
  expect(await statusTrigger(bar)).toMatchObject({
    prefixShown: true,
    valueShown: true,
    valueClipped: false,
  });

  // A prefix wider than the available line must wrap away whole, leaving the value visible.
  await prefix.evaluate((element) => {
    element.textContent = 'A very long localized filter prefix that cannot fit on this line:';
  });
  await expect.poll(() => statusTrigger(bar).then((state) => state.prefixShown)).toBe(false);
  expect(await statusTrigger(bar)).toMatchObject({ valueShown: true, valueClipped: false });

  // The invisible line still contributes its intrinsic width. It must not
  // push the trigger outside the bar at large text sizes.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
  expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  expect(await statusTrigger(bar)).toMatchObject({
    prefixShown: false,
    valueShown: true,
    valueClipped: false,
  });
});
