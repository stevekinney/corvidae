import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const viewport = { width: 1280, height: 900 };
const panelSelector = '.cinder-drawer__panel';
const bodySelector = '.cinder-drawer__body';

function within(actual: number, expected: number, tolerance: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

for (const length of ['short', 'long'] as const) {
  test(`a fit-content drawer lays out its ${length} review at 1280px`, async ({ page }) => {
    await resizeAndSettle(page, viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${fixtureRoute('drawer')}&review-layout=1`);
    await page.getByRole('button', { name: `Open ${length} review` }).click();

    const drawer = page.getByRole('dialog', { name: 'Review plan' });
    const body = drawer.locator(bodySelector);
    await expect(drawer.getByRole('button', { name: 'Close review' })).toBeVisible();
    const layout = await drawer.evaluate((root) => {
      const bounds = (selector: string) => {
        const part = root.querySelector(selector);
        if (part === null) throw new Error(`Missing drawer part ${selector}`);
        return part.getBoundingClientRect();
      };
      const panel = bounds('.cinder-drawer__panel');
      const header = bounds('.cinder-drawer__header');
      const title = bounds('.cinder-drawer__title');
      const body = bounds('.cinder-drawer__body');
      const footer = bounds('.cinder-drawer__footer');
      return {
        topInset: title.top - header.top,
        inlineInset: title.left - header.left,
        bodyBottom: body.bottom,
        footerTop: footer.top,
        footerBottom: footer.bottom,
        panelBottom: panel.bottom,
      };
    });
    within(layout.topInset, layout.inlineInset, 1);
    within(layout.footerTop, layout.bodyBottom, 1);
    if (length === 'short') {
      expect(layout.footerBottom).toBeLessThan(layout.panelBottom - 1);
    } else {
      within(layout.footerBottom, layout.panelBottom, 1);
      const scrolled = await body.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
    }
  });
}

// [x, y, width, height] from the 1280×900 layout rules at 188c8d52af: a 448px
// panel, 1px inline border, 53px header and 57px footer with a medium Button.
const pinnedInset = {
  panel: [832, 0, 448, 900],
  header: [833, 0, 447, 53],
  body: [833, 53, 447, 790],
  footer: [833, 843, 447, 57],
};

async function inspectSurface(panel: Locator) {
  return panel.evaluate((element) => {
    const part = (name: string) => {
      const node = element.querySelector(`.cinder-drawer__${name}`);
      if (node === null) throw new Error(`Missing drawer ${name}`);
      return node;
    };
    const rect = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    };
    const header = part('header');
    const body = part('body');
    const footer = part('footer');
    const probe = document.createElement('span');
    probe.hidden = true;
    element.append(probe);
    const paint = (value: string) => {
      probe.style.removeProperty('background-color');
      probe.style.backgroundColor = value;
      return getComputedStyle(probe).backgroundColor;
    };
    const panelColor = getComputedStyle(element).backgroundColor;
    const expectedColor = paint(
      element.closest('[data-cinder-surface="inset"]') === null
        ? 'var(--cinder-surface)'
        : 'var(--cinder-surface-inset)',
    );
    const fade = getComputedStyle(body, '::after');
    const scrollFade = paint(fade.getPropertyValue('--_cinder-scroll-fade-color').trim());
    const footerFade = paint(
      getComputedStyle(footer).getPropertyValue('--_cinder-drawer-footer-fade-color').trim(),
    );
    probe.remove();
    return {
      rectangles: {
        panel: rect(element),
        header: rect(header),
        body: rect(body),
        footer: rect(footer),
      },
      panelColor,
      expectedColor,
      backgrounds: [header, body, footer].map((node) => getComputedStyle(node).backgroundColor),
      scrollFade,
      fadeHeight: Number.parseFloat(fade.height),
      fadeBottom: Number.parseFloat(fade.insetBlockEnd),
      bodyPaddingBottom: Number.parseFloat(getComputedStyle(body).paddingBlockEnd),
      footerFade,
      overflows: body.scrollHeight > body.clientHeight,
    };
  });
}

async function expectGroupAlignment(panel: Locator): Promise<void> {
  const alignment = await panel.evaluate((element) => {
    const label = element.querySelector('.cinder-grouped-list__header');
    const row = element.querySelector('.cinder-grouped-list-item');
    if (label === null || row === null) throw new Error('Missing grouped list label or row');
    const text = document.createRange();
    text.selectNodeContents(label);
    return Math.abs(text.getBoundingClientRect().left - row.getBoundingClientRect().left);
  });
  expect(alignment).toBeLessThanOrEqual(1);
}

async function checkSurfaces(page: Page, width: number): Promise<void> {
  await page.goto(`${fixtureRoute('drawer')}&surface=1`);
  const drawer = page.getByRole('complementary', { name: 'Review details' });
  const panel = drawer.locator(panelSelector);
  let insetRectangles: Awaited<ReturnType<typeof inspectSurface>>['rectangles'] | undefined;
  for (const label of [
    'Open inset drawer',
    'Open default drawer',
    'Open default drawer with groups',
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    // The explicit right placement stays a panel at 375px, where it fills the viewport width.
    await expect(panel).toHaveAttribute('data-cinder-placement', 'right');
    await expect(drawer).toHaveAttribute(
      'data-cinder-surface',
      label === 'Open inset drawer' ? 'inset' : 'default',
    );
    const surface = await inspectSurface(panel);
    expect(surface.panelColor).toBe(surface.expectedColor);
    expect(surface.backgrounds).toEqual(Array.from({ length: 3 }, () => 'rgba(0, 0, 0, 0)'));
    expect(surface.overflows).toBe(true);
    expect(surface.scrollFade).toBe(surface.panelColor);
    expect(surface.footerFade).toBe(surface.panelColor);
    within(surface.fadeHeight - surface.bodyPaddingBottom, 24, 0.5);
    within(surface.fadeBottom, -surface.bodyPaddingBottom, 0.5);
    within(surface.rectangles.panel[2]!, Math.min(width, 448), 0.5);
    within(
      surface.rectangles.body[1]! + surface.rectangles.body[3]!,
      surface.rectangles.footer[1]!,
      0.5,
    );
    if (label !== 'Open default drawer') await expectGroupAlignment(panel);
    if (width === viewport.width) {
      // Account for the intentional 8px of additional top padding before comparing with the
      // pinned control. Surface selection must leave every rectangle unchanged.
      const { rectangles } = surface;
      const expected = insetRectangles ?? {
        panel: pinnedInset.panel,
        header: [833, 0, 447, pinnedInset.header[3]! + 8],
        body: [833, pinnedInset.body[1]! + 8, 447, pinnedInset.body[3]! - 8],
        footer: pinnedInset.footer,
      };
      for (const part of ['panel', 'header', 'body', 'footer'] as const) {
        rectangles[part].forEach((coordinate, index) =>
          within(coordinate, expected[part][index]!, 0.5),
        );
      }
      insetRectangles ??= rectangles;
    }
    await drawer.getByRole('button', { name: 'Done' }).click();
    await expect(drawer).toHaveCount(0);
  }
}

test.describe('non-modal drawer surfaces', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${colorScheme} surfaces at 1280px`, async ({ page }) => {
      await resizeAndSettle(page, viewport);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await checkSurfaces(page, viewport.width);
    });

    test(`${colorScheme} surfaces at 375px with touch`, async ({ browser }) => {
      const context = await browser.newContext({
        colorScheme,
        reducedMotion: 'reduce',
        hasTouch: true,
        isMobile: true,
        viewport: { width: 375, height: viewport.height },
      });
      try {
        await checkSurfaces(await context.newPage(), 375);
      } finally {
        await context.close();
      }
    });
  }
});
