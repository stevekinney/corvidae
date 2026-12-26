import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;

const overflowPages = ['button', 'chat', 'side-navigation', 'sidebar'] as const;

type Offsets = { left: number; top: number };

async function openDocumentation(page: Page, path: string, theme?: 'light' | 'dark') {
  await page.goto(theme === undefined ? path : `${path}?theme=${theme}`);
  await page.locator('[data-component-page] .dx-hero h1').waitFor();
}

async function canvasOffsets(page: Page): Promise<Offsets> {
  return page.evaluate(() => {
    const heading = document.querySelector('.dx-hero h1');
    if (heading === null) throw new Error('The documentation hero heading is missing.');
    const box = heading.getBoundingClientRect();
    const canvas = document.querySelector('.dx');
    if (canvas === null) throw new Error('The documentation canvas is missing.');
    const canvasBox = canvas.getBoundingClientRect();
    return { left: box.left - canvasBox.left, top: box.top - canvasBox.top };
  });
}

for (const viewport of viewports) {
  test.describe(`${viewport.width}px viewport`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const [label, path] of [
      ['the guide', '/guide'],
      ['the MCP server page', '/mcp-server'],
      ['Action Row', '/page/action-row'],
    ] as const) {
      test(`${label} has an unframed canvas with no body inset`, async ({ page }) => {
        await openDocumentation(page, path);

        const metrics = await page.evaluate(() => {
          const canvas = document.querySelector('.dx');
          if (canvas === null) throw new Error('The documentation canvas is missing.');
          const frame = getComputedStyle(canvas);
          const body = getComputedStyle(document.body);
          return {
            borders: [
              frame.borderTopWidth,
              frame.borderRightWidth,
              frame.borderBottomWidth,
              frame.borderLeftWidth,
            ],
            canvasInlinePadding: [frame.paddingLeft, frame.paddingRight],
            innerInlinePadding: (() => {
              const inner = document.querySelector('.dx__inner');
              if (inner === null) throw new Error('The gutter owner .dx__inner is missing.');
              const owner = getComputedStyle(inner);
              return [owner.paddingLeft, owner.paddingRight];
            })(),
            bodyPadding: [body.paddingTop, body.paddingRight, body.paddingBottom, body.paddingLeft],
          };
        });

        expect(metrics.borders).toEqual(['0px', '0px', '0px', '0px']);
        expect(metrics.bodyPadding).toEqual(['0px', '0px', '0px', '0px']);
        expect(metrics.canvasInlinePadding).toEqual(['0px', '0px']);
        for (const padding of metrics.innerInlinePadding) {
          expect(Number.parseFloat(padding)).toBeGreaterThan(0);
        }
      });
    }

    test('the introduction has readable leading and table headings use a single hairline', async ({
      page,
    }) => {
      await openDocumentation(page, '/guide');
      const leading = await page.locator('.dx-hero__lede').evaluate((element) => {
        const style = getComputedStyle(element);
        return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      });
      expect(leading).toBeGreaterThanOrEqual(1.4);
      const widths = await page
        .locator('.readme-content th')
        .evaluateAll((cells) =>
          cells.map((cell) => parseFloat(getComputedStyle(cell).borderBottomWidth)),
        );
      expect(widths.length).toBeGreaterThan(0);
      expect(Math.max(...widths)).toBeLessThanOrEqual(1);
    });

    test('the guide and Action Row share the same outer canvas offsets', async ({ page }) => {
      await openDocumentation(page, '/guide');
      const guide = await canvasOffsets(page);
      await openDocumentation(page, '/page/action-row');
      const component = await canvasOffsets(page);

      expect(component.left).toBe(guide.left);
      // Vertical offsets differ only by hero content above the heading, so the
      // hero itself is the shared vertical reference.
      const heroTop = async () =>
        page.evaluate(() => {
          const hero = document.querySelector('.dx-hero');
          const canvas = document.querySelector('.dx');
          if (hero === null || canvas === null) throw new Error('The hero is missing.');
          return hero.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
        });
      const componentTop = await heroTop();
      await openDocumentation(page, '/guide');
      expect(componentTop).toBe(await heroTop());
    });

    test('the Component facts region is absent', async ({ page }) => {
      await openDocumentation(page, '/page/action-row');

      await expect(page.getByLabel('Component facts')).toHaveCount(0);
      await expect(page.locator('.dx-spec')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'ActionRow' })).toBeVisible();
      await expect(page.locator('.dx-import')).toBeVisible();
      await expect(page.locator('.dx-category')).toHaveText('Actions');
    });

    for (const theme of ['light', 'dark'] as const) {
      test(`explicit ${theme} theme paints the expected canvas`, async ({ page }) => {
        await openDocumentation(page, '/page/action-row', theme);

        const background = await page.evaluate(() => {
          const canvas = document.querySelector('.dx');
          if (canvas === null) throw new Error('The documentation canvas is missing.');
          const context = document.createElement('canvas').getContext('2d');
          if (context === null) throw new Error('Canvas 2D is unavailable.');
          context.fillStyle = '#000';
          context.fillStyle = getComputedStyle(canvas).backgroundColor;
          context.fillRect(0, 0, 1, 1);
          const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
          return { red, green, blue };
        });
        const luminance = (background.red + background.green + background.blue) / 3;
        if (theme === 'dark') expect(luminance).toBeLessThan(90);
        else expect(luminance).toBeGreaterThan(240);
      });
    }
  });
}

test.describe('component pages at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const name of overflowPages) {
    test(`${name} has no horizontal overflow and no inset frame`, async ({ page }) => {
      await openDocumentation(page, `/page/${name}`);

      const geometry = await page.evaluate(() => {
        const canvas = document.querySelector('.dx');
        if (canvas === null) throw new Error('The documentation canvas is missing.');
        const frame = getComputedStyle(canvas);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          borderLeft: frame.borderLeftWidth,
          canvasLeft: canvas.getBoundingClientRect().left,
          bodyPaddingLeft: getComputedStyle(document.body).paddingLeft,
        };
      });

      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
      expect(geometry.borderLeft).toBe('0px');
      expect(geometry.bodyPaddingLeft).toBe('0px');
      expect(geometry.canvasLeft).toBe(0);
    });
  }
});

test('a page with no props to edit gives its preview the whole row, sized to the component', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1440, height: 900 });
  await openDocumentation(page, '/page/button-group');
  await expect(page.getByRole('region', { name: 'Preview' }).getByRole('button')).not.toHaveCount(
    0,
  );
  await expect(page.getByRole('complementary', { name: 'Props' })).toHaveCount(0);

  const { row, stage, canvas } = await page.evaluate(() => {
    const size = (selector: string) => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`${selector} is missing.`);
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    };
    return {
      row: size('.dx-playground'),
      stage: size('.dx-playground__stage'),
      canvas: size('.dx-stage__canvas'),
    };
  });
  expect(stage.width).toBeCloseTo(row.width, 0);
  expect(canvas.height).toBeLessThan(160);
});

test('a long Props editor keeps its own scroll region', async ({ page }) => {
  await resizeAndSettle(page, { width: 1440, height: 600 });
  const props = page.getByRole('complementary', { name: 'Props' });

  await openDocumentation(page, '/page/button');
  await expect(props.getByRole('switch').first()).toBeVisible();
  const scrollTop = await props.evaluate((panel) => {
    panel.scrollTop = panel.scrollHeight;
    return panel.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
});

test.describe('import control at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('shows the full import statement without scrolling or widening the page', async ({
    page,
  }) => {
    await openDocumentation(page, '/page/action-row');

    const geometry = await page.evaluate(() => {
      const control = document.querySelector('.dx-import');
      const code = document.querySelector<HTMLElement>('.dx-import__code');
      const copy = document.querySelector('.dx-import .cinder-copy-button');
      if (control === null || code === null || copy === null) {
        throw new Error('The import control is missing.');
      }
      const controlBox = control.getBoundingClientRect();
      const copyBox = copy.getBoundingClientRect();
      return {
        statement: code.textContent?.replaceAll(/\s+/g, ' ').trim() ?? '',
        codeScrollWidth: code.scrollWidth,
        codeClientWidth: code.clientWidth,
        controlRight: controlBox.right,
        copyRight: copyBox.right,
        copyInsideControl: copyBox.top >= controlBox.top && copyBox.bottom <= controlBox.bottom,
        viewportWidth: document.documentElement.clientWidth,
        pageScrollWidth: document.documentElement.scrollWidth,
      };
    });

    expect(geometry.statement).toBe("import { ActionRow } from '@lostgradient/cinder';");
    expect(geometry.codeScrollWidth).toBeLessThanOrEqual(geometry.codeClientWidth + 1);
    expect(geometry.controlRight).toBeLessThanOrEqual(geometry.viewportWidth);
    expect(geometry.copyRight).toBeLessThanOrEqual(geometry.controlRight);
    expect(geometry.copyInsideControl).toBe(true);
    expect(geometry.pageScrollWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  });
});

test.describe('the MCP server link in the navigation', () => {
  test('leaves the component list at its start on its own page', async ({ page }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await openDocumentation(page, '/mcp-server');
    await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
    await expect(page.locator('.dx-nav__list')).toBeVisible();
    // The link sits in the pinned dock, so there is nothing to scroll the list to.
    expect(await page.locator('nav.dx-nav').evaluate((element) => element.scrollTop)).toBe(0);
  });

  for (const width of [320, 375, 390, 720]) {
    test(`keeps clear of the page controls at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 844 });
      await openDocumentation(page, '/mcp-server');
      const gap = await page.evaluate(() => {
        const link = document.querySelector('.dx-nav__action[href="/mcp-server"]')!;
        const control = document.querySelector('.dx-nav__footer :is(a, button)')!;
        return control.getBoundingClientRect().left - link.getBoundingClientRect().right;
      });
      expect(gap).toBeGreaterThanOrEqual(12);
    });
  }
});

test('a preview’s caption is one line, and starts where the component above it does', async ({
  page,
}) => {
  await page.goto('/page/audio-player');
  await resizeAndSettle(page, { width: 1280, height: 900 });
  const player = page.locator('.dx-playground .cinder-audio-player');
  await expect(player).toBeVisible();
  const label = page.locator('.dx-playground .dx-stage__label').filter({ visible: true });
  await expect(label).toHaveCount(1);
  const [labelBox, playerBox] = [(await label.boundingBox())!, (await player.boundingBox())!];
  expect(labelBox.x).toBeCloseTo(playerBox.x, 0);
  const note = page.locator('.dx-playground .dx-stage__note').filter({ visible: true });
  const lines = await note.evaluate((element) => {
    const style = getComputedStyle(element);
    const inset = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    return (element.clientHeight - inset) / Number.parseFloat(style.lineHeight);
  });
  expect(lines).toBeLessThan(1.5);
});

test.describe('section tabs', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a pressed tab stays marked where its section cannot reach the top', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openDocumentation(page, '/page/callout');
    const tabs = page.locator('.dx-toc__link');
    const current = page.locator('.dx-toc__link[aria-current="location"]');
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(current).toHaveText((await tab.textContent())!);
      // The mark is still right once the page has settled where the tab sent it.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await expect(current).toHaveText((await tab.textContent())!);
    }
    // Scrolling by hand takes over from the pressed tab.
    await page.mouse.move(640, 450);
    await page.mouse.wheel(0, -20_000);
    await expect(current).toHaveText('Overview');
  });

  test('high contrast underlines one tab and marks one page', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await openDocumentation(page, '/page/button');
    const colors = await page.evaluate(() => {
      const probe = document.createElement('i');
      const resolve = (name: string) => {
        probe.style.color = name;
        document.body.append(probe);
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      };
      const highlight = resolve('Highlight');
      return {
        tabs: [...document.querySelectorAll('.dx-toc__link')]
          .filter((tab) => getComputedStyle(tab).borderBlockEndColor !== resolve('Canvas'))
          .map((tab) => tab.textContent?.trim()),
        pages: [...document.querySelectorAll('.dx-nav__link')]
          .filter((link) => getComputedStyle(link).backgroundColor === highlight)
          .map((link) => link.textContent?.trim()),
      };
    });
    expect(colors).toEqual({ tabs: ['Overview'], pages: ['Button'] });
  });
});

// Examples mount as the page scrolls past them and push everything after them down.
for (const slug of ['invocation-rule-builder', 'callout']) {
  test(`pressing Props on ${slug} stops at the props, though examples load on the way`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await openDocumentation(page, `/page/${slug}`);
    await page.locator('.dx-toc__link[href="#props"]').click();
    const gap = () =>
      page.evaluate(
        () =>
          document.getElementById('props')!.getBoundingClientRect().top -
          document.querySelector('.dx-toc')!.getBoundingClientRect().bottom,
      );
    await expect.poll(async () => Math.abs(await gap())).toBeLessThan(80);
    // A description wraps inside the page instead of running off its edge.
    const scroller = page.locator('#props .cinder-table-scroll');
    expect(
      await scroller.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
  });
}

test('the pressed tab scrolls clear of the fade on a phone', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await openDocumentation(page, '/page/callout');
  const tab = page.locator('.dx-toc__link[href="#props"]');
  await tab.click();
  const clearance = () =>
    tab.evaluate((element) => {
      const strip = element.closest('ul')!.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return Math.min(box.left - strip.left, strip.right - box.right);
    });
  // The fade is 40px deep at either edge.
  await expect.poll(clearance).toBeGreaterThanOrEqual(40);
});

test('a long component name breaks between its words on a phone', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await openDocumentation(page, '/page/invocation-rule-builder');
  const heading = page.getByRole('heading', { level: 1, name: 'InvocationRuleBuilder' });
  await expect(heading).toBeVisible();
  const lines = await heading.evaluate((element) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: number[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.textContent!.trim() === '') continue;
      range.selectNodeContents(node);
      words.push(range.getClientRects().length);
    }
    return words;
  });
  expect(lines).toEqual([1, 1, 1]);
});

for (const width of [390, 1280]) {
  test(`Show code starts where the example above it does at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await openDocumentation(page, '/page/button');
    const stage = page.locator('.dx-example .dx-stage').first();
    const starts = await stage.evaluate((element) => {
      const text = document.createRange();
      const title = element.querySelector('.cinder-accordion-item__title')!;
      text.selectNodeContents(title);
      return {
        example: element.querySelector('.example-preview')!.getBoundingClientRect().left,
        code: text.getBoundingClientRect().left,
      };
    });
    expect(Math.abs(starts.code - starts.example)).toBeLessThan(1);
  });
}
