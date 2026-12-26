import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import { offScaleText } from './support/type-scale.ts';

/** Documentation pages on a phone: nothing an example does may take the page away from its reader. */
test.use({ viewport: { width: 375, height: 812 } });

/** Scroll the whole document so that every lazily mounted example gets its turn. */
async function expectScrollableThroughout(page: Page): Promise<void> {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < height; top += 600) {
    await page.evaluate((position) => window.scrollTo(0, position), top);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
  await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
}

test('the speed dial opens every action inside its preview', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/page/speed-dial');
  const canvas = page.locator('.dx-playground .dx-stage__canvas');
  await canvas.getByRole('button', { name: 'Quick actions' }).click();
  const actions = page.locator('.cinder-speed-dial__actions[data-cinder-open] button');
  await expect(actions).toHaveCount(3);
  const top = await canvas.evaluate((element) => element.getBoundingClientRect().top);
  for (const action of await actions.all()) {
    expect((await action.boundingBox())!.y).toBeGreaterThanOrEqual(top);
  }
});

test('two toolbar groups stand further apart than one group’s own controls', async ({ page }) => {
  await page.goto('/page/toolbar');
  const groups = page.locator('.dx-playground .cinder-toolbar__group');
  await expect(groups).toHaveCount(2);
  const gaps = await groups.evaluateAll((all) => {
    const [first, second] = all.map((group) =>
      [...group.querySelectorAll('button')].map((button) => button.getBoundingClientRect()),
    );
    return {
      inside: first![1]!.left - first![0]!.right,
      between: second![0]!.left - first!.at(-1)!.right,
    };
  });
  expect(gaps.between).toBeGreaterThanOrEqual(gaps.inside * 1.5);
});

test('the component navigation stays within reach at the bottom edge', async ({ page }) => {
  await page.goto('/page/action-row');
  const navigation = page.getByRole('navigation', { name: 'Components' });
  await expect(navigation.getByRole('link', { name: 'Theme builder' })).toBeInViewport();
  await expect(navigation.getByRole('link', { name: 'MCP server' })).toBeInViewport();
  await expect(navigation.getByRole('button', { name: /search/i })).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(navigation).toBeInViewport({ ratio: 1 });
  // The bar must not cover the last thing on the page.
  const overlap = await page.evaluate(() => {
    const content = document.querySelector('.dx__inner')!.getBoundingClientRect();
    return content.bottom - document.querySelector('.dx-nav')!.getBoundingClientRect().top;
  });
  expect(overlap).toBeLessThanOrEqual(0);
});

test('tabbing down the page never leaves the focused control under the bottom bar', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/guide');
  const navigation = page.locator('.dx-nav');
  await expect(navigation).toBeInViewport({ ratio: 1 });
  await page
    .locator('.dx__inner')
    .first()
    .evaluate((inner) => {
      inner.setAttribute('tabindex', '-1');
      inner.focus();
    });
  const covered: string[] = [];
  for (let stop = 0; stop < 30; stop += 1) {
    await page.keyboard.press('Tab');
    const result = await page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      const bar = document.querySelector('.dx-nav')!;
      if (!focused || bar.contains(focused)) return null;
      const box = focused.getBoundingClientRect();
      const barTop = bar.getBoundingClientRect().top;
      return box.height < barTop && box.bottom > barTop
        ? `${focused.tagName} ${focused.textContent?.trim().slice(0, 30)} (${Math.round(box.bottom - barTop)}px under)`
        : '';
    });
    if (result === null) break;
    if (result !== '') covered.push(result);
  }
  expect(covered).toEqual([]);
});

test('the stacked props cards fit the page', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 844 });
  await page.goto('/page/tooltip');
  const table = page.locator('#props table');
  await expect(table).toBeVisible();
  const overflow = await table.evaluate(
    (element) => element.scrollWidth - element.closest('.props-table-scroll')!.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  // A description runs the card's whole width, not beside a column of labels.
  const share = await page
    .locator('#props .props-description')
    .first()
    .evaluate(
      (description) =>
        description.closest('td')!.getBoundingClientRect().width /
        description.closest('tr')!.getBoundingClientRect().width,
    );
  expect(share).toBeGreaterThan(0.95);
  const label = await page
    .locator('#props td[data-label="Description"]')
    .first()
    .evaluate((cell) => getComputedStyle(cell, '::before').content);
  expect(label).toBe('none');
});

test('a phone card runs a long list of values across the card and hides no lone value', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 390, height: 844 });
  await page.goto('/page/button');
  // Button's variant has nine values, one more than the list shows before it is cut.
  const type = page.locator('#props td[data-label="Type"]').first();
  const members = type.locator('.props-type__member');
  await expect(members).toHaveCount(9);
  await expect(type.locator('summary')).toHaveCount(0);
  const lines = await members.evaluateAll(
    (all) => new Set(all.map((member) => Math.round(member.getBoundingClientRect().top))).size,
  );
  expect(lines).toBeLessThan(6);
});

test('at twice the text size the search action stays on one line and the page clears the bar', async ({
  page,
}) => {
  await page.goto('/');
  // The page reserves the bar's measured height, which it reads once it hydrates.
  await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const search = page
    .getByRole('navigation', { name: 'Components' })
    .getByRole('button', { name: 'Search components', exact: true });
  for (const width of [320, 375, 720, 768, 1280]) {
    await resizeAndSettle(page, { width, height: 568 });
    await expect(search).toBeInViewport({ ratio: 1 });
    const metrics = await search.evaluate((button) => {
      const navigation = button.closest('nav')!;
      const dock = navigation.querySelector('.dx-nav__dock')!;
      const range = document.createRange();
      const label = button.querySelector('.search-label')!;
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      const lines = new Set<number>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0) lines.add(Math.round(rect.top));
        }
      }
      return {
        lines: lines.size,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        dockOverflow: dock.scrollWidth - dock.clientWidth,
        buttonOverflow: button.scrollWidth - button.clientWidth,
        navigationHeight: navigation.offsetHeight,
        viewportHeight: window.innerHeight,
        rowInset:
          navigation.querySelector('.dx-nav__action svg')!.getBoundingClientRect().left -
          navigation.querySelector('.dx-nav__brand')!.getBoundingClientRect().left,
        reserved: parseFloat(getComputedStyle(document.querySelector('.dx')!).paddingBottom),
      };
    });
    expect(metrics.lines, `search label at ${width}px`).toBe(1);
    await expect(search.locator('.search-label')).toHaveText(/^Search( components)?$/, {
      useInnerText: true,
    });
    expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
    expect(metrics.dockOverflow).toBeLessThanOrEqual(0);
    expect(metrics.buttonOverflow).toBeLessThanOrEqual(0);
    if (width <= 720) {
      expect(metrics.reserved).toBeGreaterThanOrEqual(metrics.navigationHeight);
      expect(metrics.navigationHeight).toBeLessThanOrEqual(metrics.viewportHeight / 4);
    }
    if (width <= 375) expect(Math.abs(metrics.rowInset)).toBeLessThanOrEqual(1);
  }
});

test('the preview controls fit at 320px and open and exit the expanded stage', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await page.goto('/page/button');
  await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();

  const controls = page.getByRole('group', { name: 'Preview controls' });
  const clippedControls = await controls.evaluate((toolbar) => {
    const { left, right } = toolbar.getBoundingClientRect();
    return [...toolbar.querySelectorAll('button, [role="radio"]')]
      .filter((button) => {
        const bounds = button.getBoundingClientRect();
        return bounds.left < left || bounds.right > right;
      })
      .map((button) => button.textContent?.trim());
  });
  expect(clippedControls).toEqual([]);

  await controls.getByRole('button', { name: 'Expand' }).click();
  await expect(controls.getByRole('button', { name: 'Exit' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(controls.getByRole('button', { name: 'Exit' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/adjust the controls to update it live/i)).toBeHidden();
  await controls.getByRole('button', { name: 'Exit' }).click();
  await expect(controls.getByRole('button', { name: 'Expand' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

test('the preview controls keep to one row on a 390px phone, at any chosen width', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 390, height: 844 });
  await page.goto('/page/button');
  await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
  const controls = page.getByRole('group', { name: 'Preview controls' });
  for (const width of ['Full', 'Mobile']) {
    await controls.getByText(width, { exact: true }).click();
    const widths = (await controls.getByRole('radiogroup').boundingBox())!;
    const expand = (await controls.getByRole('button', { name: 'Expand' }).boundingBox())!;
    expect(expand.y, width).toBeLessThan(widths.y + widths.height);
    expect(expand.x, width).toBeGreaterThanOrEqual(widths.x + widths.width);
    // The icon sits in the middle of its button, with no room kept for the hidden word.
    const icon = (await controls.locator('.dx-viewport__expand svg').boundingBox())!;
    expect(icon.x + icon.width / 2, width).toBeCloseTo(expand.x + expand.width / 2, 0);
  }
});

test('the code under a preview draws no edge inside the card’s own border', async ({ page }) => {
  await page.goto('/page/button');
  await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
  const edge = await page
    .locator('.dx-playground__snippet .cinder-code-block')
    .evaluate((block) => getComputedStyle(block, '::after').boxShadow);
  expect(edge).toMatch(/^(none|rgba\(0, 0, 0, 0\).*)$/);
});

for (const width of [375, 1280]) {
  test(`the preview’s controls, component, caption and code start on one line at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 844 });
    await page.goto('/page/audio-player');
    await expect(page.locator('[data-component-page][data-page-hydrated]')).toBeAttached();
    await expect(page.locator('.dx-playground__snippet .shiki .line').first()).toBeVisible();
    const starts = await page
      .locator('.dx-playground__stage')
      .evaluate((card) =>
        [
          '.dx-viewport [role="radiogroup"]',
          '.dx-stage__canvas .example-preview',
          '.dx-stage__label',
          '.dx-playground__snippet .shiki .line',
        ].map((selector) => Math.round(card.querySelector(selector)!.getBoundingClientRect().left)),
      );
    expect(Math.max(...starts) - Math.min(...starts), starts.join(', ')).toBeLessThanOrEqual(1);
  });
}

test('section tabs fade only at an edge they run past', async ({ page }) => {
  const fades = () =>
    page.locator('.dx-toc__list').evaluate((strip) => {
      const style = getComputedStyle(strip);
      return ['start', 'end'].map((edge) =>
        Number.parseFloat(style.getPropertyValue(`--dx-toc-fade-${edge}`)),
      );
    });
  await page.goto('/page/action-row');
  await expect.poll(fades).toEqual([0, 40]);
  await page.locator('.dx-toc__list').evaluate((strip) => strip.scrollTo(strip.scrollWidth, 0));
  await expect.poll(fades).toEqual([40, 0]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(fades).toEqual([0, 0]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await resizeAndSettle(page, { width: 1280, height: 812 });
  await expect.poll(fades).toEqual([0, 0]);
});

test('wide documentation keeps paragraphs readable and code samples use the available width', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto('/page/button');

  const widthDifference = await page
    .locator('.dx-prose')
    .first()
    .evaluate((prose) => {
      const paragraph = prose.querySelector('p');
      const code = prose.querySelector('.cinder-code-block__viewport');
      if (!paragraph || !code) throw new Error('Expected documentation prose and a code sample');
      return code.getBoundingClientRect().width - paragraph.getBoundingClientRect().width;
    });
  expect(widthDifference).toBeGreaterThan(0);
});

test('wide documentation sets no prose line longer than 75 characters', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  for (const path of ['/guide', '/mcp-server', '/page/button']) {
    await page.goto(path);
    const longest = await page.evaluate(() => {
      let found = { characters: 0, text: '' };
      for (const paragraph of [...document.querySelectorAll('.dx-prose > p')].slice(0, 12)) {
        const lines = new Map<number, number>();
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let index = 0; index < text.length; index += 1) {
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + 1);
            const box = range.getClientRects()[0];
            if (!box) continue;
            const line = Math.round(box.top);
            lines.set(line, (lines.get(line) ?? 0) + 1);
          }
        }
        const characters = Math.max(0, ...lines.values());
        if (characters > found.characters)
          found = { characters, text: paragraph.textContent?.slice(0, 40) ?? '' };
      }
      return found;
    });
    expect(longest.characters, `${path}: ${longest.text}`).toBeLessThanOrEqual(75);
  }
});

test('a jump link lands its section clear of the section index', async ({ page }) => {
  await page.goto('/page/action-row');
  const index = page.getByRole('navigation', { name: 'On this page' });
  const link = index.getByRole('link').nth(2);
  const target = await link.getAttribute('href');
  await link.click();
  // Measure only once the jump has landed: before that the section is still far below the index,
  // which would pass for the wrong reason.
  const section = page.locator(target!);
  await expect
    .poll(() => section.evaluate((element) => element.getBoundingClientRect().top))
    .toBeLessThan(120);
  const clearance = await section.evaluate(
    (element) =>
      element.getBoundingClientRect().top -
      document.querySelector('.dx-toc')!.getBoundingClientRect().bottom,
  );
  expect(clearance).toBeGreaterThanOrEqual(0);
});

test('related components are named the way the navigation names them', async ({ page }) => {
  await page.goto('/page/action-row');
  const names = await page.locator('.dx-rel__name').allTextContents();
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) expect(name.trim()).toMatch(/^[A-Z]/);
});

test('the tool call panel page opens no modal over itself', async ({ page }) => {
  await page.goto('/page/tool-call-panel');
  await expect(page.locator('#overview-mount-beside-the-rail button').first()).toBeVisible();
  await expectScrollableThroughout(page);
});

test('the side navigation page opens no modal over itself', async ({ page }) => {
  await page.goto('/page/side-navigation');
  const mount = page.locator('#example-mount-counts-and-rail');
  await mount.scrollIntoViewIfNeeded();
  await expect(mount.getByRole('link').first()).toBeVisible();
  await expectScrollableThroughout(page);
});

test('a board scrolls inside itself, not the page', async ({ page }) => {
  await page.goto('/page/kanban-board');
  await expect(page.locator('.cinder-kanban-board').first()).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
});

test('a long badge never squeezes a timeline step name', async ({ page }) => {
  await page.goto('/page/run-step-timeline');
  const mount = page.locator('#example-mount-saga-compensation');
  await mount.scrollIntoViewIfNeeded();
  const label = mount.locator('.cinder-run-step-timeline__label', {
    hasText: 'Refund customer card',
  });
  await expect(label).toBeVisible();
  // Three words never need more than three lines; one letter per line needs twenty.
  const lines = await label.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  });
  expect(lines).toBeLessThanOrEqual(3);
  // At the narrowest phone the long badge ellipsizes inside its row rather than running past it.
  await resizeAndSettle(page, { width: 320, height: 640 });
  await expect
    .poll(() =>
      mount
        .getByText('Compensates Charge customer card')
        .evaluate(
          (element) =>
            element.closest('.cinder-badge')!.getBoundingClientRect().right -
            element.closest('.cinder-run-step-timeline__header')!.getBoundingClientRect().right,
        ),
    )
    .toBeLessThanOrEqual(0.5);
});

test('inline code in the README sits on the type scale', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto('/guide');
  const readme = page.locator('.readme-content');
  await expect(readme.locator('p code').first()).toBeVisible();
  expect(await offScaleText(readme)).toEqual([]);
});
