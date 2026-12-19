import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`stacked card leaves room for enlarged label and value in ${colorScheme}`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      (theme) => localStorage.setItem('browser-fixture-theme', theme),
      colorScheme,
    );
    await page.emulateMedia({ colorScheme });
    await resizeAndSettle(page, { width: 320, height: 820 });
    await page.goto(`${fixtureRoute('table')}&stackedCard=1&enlargedCard=1`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    const table = page.getByTestId('stacked-card');
    const value = table.getByRole('link', { name: 'default', exact: true });
    await expect(value).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await expect(page.locator('html')).toHaveCSS('font-size', '32px');

    const fieldGeometry = (link: typeof value) =>
      link.evaluate((anchor) => {
        const cell = anchor.closest('td');
        if (!cell) throw new Error('Expected a table cell');
        const field = cell.getBoundingClientRect();
        const label = getComputedStyle(cell, '::before');
        const labelText = cell.getAttribute('data-cinder-stack-label') ?? '';
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Expected a 2D canvas context');
        context.font = `${label.fontWeight} ${label.fontSize} ${label.fontFamily}`;
        context.letterSpacing = label.letterSpacing === 'normal' ? '0px' : label.letterSpacing;
        const labelWidth = parseFloat(label.width);
        const labelTextWidth = context.measureText(labelText).width;
        const range = document.createRange();
        range.selectNodeContents(anchor);
        const lines = [...range.getClientRects()];
        return {
          label: label.content,
          lineHeight: Number.parseFloat(label.lineHeight),
          fieldHeight: field.height,
          fieldWidth: field.width,
          gap: getComputedStyle(cell).columnGap,
          labelBasis: label.flexBasis,
          labelWidth,
          labelTextWidth,
          count: new Set(lines.map((line) => line.top)).size,
          contained: lines.every(
            (line) => line.left >= field.left - 1 && line.right <= field.right + 1,
          ),
        };
      });
    const normal = await fieldGeometry(value);
    expect(normal.label).toBe('"Namespace"');
    expect(normal.labelWidth, JSON.stringify(normal)).toBeGreaterThanOrEqual(
      normal.labelTextWidth - 1,
    );
    await expect(value).toHaveAttribute('href', '#namespace');
    expect(normal.count, JSON.stringify(normal)).toBe(1);
    expect(normal.contained).toBe(true);
    expect(normal.fieldHeight).toBeLessThan(normal.lineHeight * 1.5);

    const longValue = table.getByRole('link', { name: /^longunbrokenidentifier/ });
    const long = await fieldGeometry(longValue);
    expect(long.labelWidth, JSON.stringify(long)).toBeGreaterThanOrEqual(long.labelTextWidth - 1);
    expect(long.count).toBeGreaterThan(1);
    expect(long.contained).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await value.focus();
    await expect(value).toBeFocused();
    const narrowPath = testInfo.outputPath('namespace-fields-320-200-percent.png');
    await table.screenshot({ path: narrowPath });
    await testInfo.attach('320px at 200 percent', { path: narrowPath, contentType: 'image/png' });

    await page.addStyleTag({ content: 'html { font-size: 100%; }' });
    await resizeAndSettle(page, { width: 390, height: 820 });
    expect(await fieldGeometry(value)).toMatchObject({
      label: '"Namespace"',
      count: 1,
      contained: true,
    });
    const regularPath = testInfo.outputPath('namespace-fields-390.png');
    await table.screenshot({ path: regularPath });
    await testInfo.attach('390px at default text size', {
      path: regularPath,
      contentType: 'image/png',
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expect(table.getByRole('columnheader', { name: 'Namespace' })).toBeVisible();
    expect(await fieldGeometry(value)).toMatchObject({ label: 'none', count: 1, contained: true });
    const desktopPath = testInfo.outputPath('namespace-fields-1280.png');
    await table.screenshot({ path: desktopPath });
    await testInfo.attach('1280px control', { path: desktopPath, contentType: 'image/png' });
  });
}

test.describe('enlarged stacked field on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 820 } });

  test('applies touch height to the link and leaves a static field compact', async ({
    page,
  }, testInfo) => {
    await page.goto(`${fixtureRoute('table')}&stackedCard=1&plainField=1`);
    const table = page.getByTestId('stacked-card');
    await expect(table.locator('[data-cinder-stack-label="Worker"]').first()).toBeVisible();
    const heights = await table.evaluate((element) => {
      const plain = element.querySelector('[data-cinder-stack-label="Worker"]');
      const linked = element.querySelector('[data-cinder-stack-label="Namespace"]');
      if (!plain || !linked) throw new Error('Expected a static and linked stacked field.');
      return {
        plain: plain.getBoundingClientRect().height,
        linked: linked.getBoundingClientRect().height,
      };
    });
    expect(heights.plain).toBeLessThanOrEqual(24);
    expect(heights.linked).toBeGreaterThanOrEqual(43.5);
    const path = testInfo.outputPath('compact-static-field.png');
    await table.screenshot({ path });
    await testInfo.attach('Compact static field and linked touch row', {
      path,
      contentType: 'image/png',
    });
  });

  test('keeps the linked value reachable above and below its text', async ({ page }) => {
    await page.goto(`${fixtureRoute('table')}&stackedCard=1&enlargedCard=1`);
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    const value = page
      .getByTestId('stacked-card')
      .getByRole('link', { name: 'default', exact: true });
    await expect(value).toBeVisible();
    await value.scrollIntoViewIfNeeded();
    const hit = await value.evaluate((anchor) => {
      const box = anchor.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      return [-21, 21].map((offset) => document.elementFromPoint(x, y + offset) === anchor);
    });
    expect(hit).toEqual([true, true]);
  });
});

for (const width of [320, 375]) {
  test.describe(`stacked cards on a ${width}px phone`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });

    test('labels the title outside its clamp and starts the first card on the heading step', async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('table')}&stackedCard=1`);
      const section = page.getByTestId('stacked-card');
      await section.getByRole('heading').evaluate((element) => element.scrollIntoView());
      const title = section.locator('.cinder-table__cell-title').first();
      const link = title.getByRole('link');
      const text = await link.innerText();
      const geometry = await title.evaluate((element) => {
        const heading = element.closest('section')?.querySelector('h2');
        const cell = element.parentElement;
        const link = element.querySelector('a');
        if (!heading || !cell || !link) throw new Error('Expected the stacked card title');
        const { top, left, width, height } = element.getBoundingClientRect();
        const x = left + width / 2;
        return {
          label: getComputedStyle(cell, '::before').content,
          clamp: getComputedStyle(element).webkitLineClamp,
          cut: element.scrollHeight > element.clientHeight,
          headingGap: top - heading.getBoundingClientRect().bottom,
          titleHit: document.elementFromPoint(x, top + height / 2) === link,
          paddingHit: document.elementFromPoint(x, top - 8) === link,
        };
      });
      expect(geometry).toMatchObject({
        label: '"Workflow ID"',
        clamp: '2',
        cut: true,
        titleHit: true,
        paddingHit: true,
      });
      expect(Math.abs(geometry.headingGap - 24)).toBeLessThanOrEqual(1);
      await link.focus();
      await expect(page.getByRole('tooltip')).toHaveText(text);

      const rows = section.locator('tbody tr');
      const first = rows.nth(0);
      const later = rows.nth(1);
      await expect(later).toHaveCSS('padding-block-start', '12px');
      // The fixture's second row is last. The separator still belongs to the first card.
      await expect(first).toHaveCSS('border-bottom-style', 'solid');
      await expect(later).toHaveCSS('border-bottom-width', '0px');
      const pitch = await rows.evaluateAll((elements) => {
        const row = elements[0];
        if (!row) throw new Error('Expected a card');
        const fields = elements.flatMap((element) =>
          Array.from(element.querySelectorAll('[data-cinder-stack-label="Namespace"]')),
        );
        const status = row.querySelector('[data-cinder-stack="status"]');
        const title = elements[1]?.querySelector('.cinder-table__cell-title');
        if (!status || !title) throw new Error('Expected a title and status');
        return {
          coarse: matchMedia('(pointer: coarse)').matches,
          minimum: Number.parseFloat(
            getComputedStyle(row).getPropertyValue('--cinder-touch-target-min'),
          ),
          heights: fields.map((field) => field.getBoundingClientRect().height),
          statusHeight: status.getBoundingClientRect().height,
          titleHeight: title.getBoundingClientRect().height,
        };
      });
      expect(pitch.coarse).toBe(true);
      expect(pitch.minimum).toBeGreaterThan(0);
      expect(pitch.heights).toHaveLength(2);
      for (const height of pitch.heights) expect(height).toBeGreaterThanOrEqual(pitch.minimum);
      expect(pitch.statusHeight).toBeLessThan(pitch.minimum);
      expect(pitch.titleHeight).toBeLessThan(pitch.minimum);
    });

    test('a selection checkbox adds no line to the existing fit DataTable cards', async ({
      page,
    }, testInfo) => {
      await page.goto(`${fixtureRoute('data-table')}&fit=1`);
      const heights = [];
      for (const table of ['selectable-fit', 'fit-table']) {
        const body = page.getByTestId(table).locator('tbody');
        const firstTitle = body.locator('.cinder-table__cell-title').first();
        await expect(firstTitle).toHaveText('North America delivery workflow');
        heights.push(
          await body.evaluate((element) => {
            const first = element.querySelector('tr');
            if (!first) throw new Error('Expected the fixture row');
            // The fixture supplies one record. Repeat it to exercise first, middle and last rows.
            while (element.children.length < 3) {
              const copy = first.cloneNode(true);
              if (!(copy instanceof HTMLElement)) throw new Error('Expected a copy of the row');
              for (const child of copy.querySelectorAll('[id]')) child.removeAttribute('id');
              element.append(copy);
            }
            return Array.from(element.querySelectorAll('tr'))
              .slice(0, 3)
              .map((row) => {
                const title = row.querySelector('.cinder-table__cell-title');
                if (!title) throw new Error('Expected a title');
                title.textContent = 'Workflow 123';
                return {
                  height: row.getBoundingClientRect().height,
                  titleHeight: title.getBoundingClientRect().height,
                  lineHeight: Number.parseFloat(getComputedStyle(title).lineHeight),
                };
              });
          }),
        );
      }
      const [selectable = [], plain = []] = heights;
      await testInfo.attach(`card heights at ${width}px`, {
        body: JSON.stringify({ selectable, plain }),
        contentType: 'application/json',
      });
      expect(selectable).toHaveLength(3);
      expect(plain).toHaveLength(3);
      for (const [index, row] of selectable.entries()) {
        const matching = plain[index];
        if (!matching) throw new Error('Expected a matching card without selection');
        expect(Math.abs(row.titleHeight - row.lineHeight)).toBeLessThanOrEqual(1);
        expect(Math.abs(matching.titleHeight - matching.lineHeight)).toBeLessThanOrEqual(1);
        expect(Math.abs(row.height - matching.height)).toBeLessThanOrEqual(1);
      }
    });

    if (width === 375) {
      for (const fixture of ['data-table', 'table'] as const) {
        test(`the ${fixture} checkbox reaches both sides of its title line`, async ({ page }) => {
          const query = fixture === 'data-table' ? 'fit=1' : 'stackedCard=1&stackedSelection=1';
          await page.goto(`${fixtureRoute(fixture)}&${query}`);
          const table = page.getByTestId(
            fixture === 'data-table' ? 'selectable-fit' : 'stacked-card',
          );
          const row = table.locator('tbody tr').first();
          const checkbox = row.getByRole('checkbox');
          await checkbox.scrollIntoViewIfNeeded();
          const hit = await checkbox.evaluate((input) => {
            const title = input.closest('tr')?.querySelector('.cinder-table__cell-title');
            if (!title) throw new Error('Expected the card title');
            const { x, y, height, width } = input.getBoundingClientRect();
            const centerX = x + width / 2;
            const centerY = y + height / 2;
            const lineCenter =
              title.getBoundingClientRect().top +
              Number.parseFloat(getComputedStyle(title).lineHeight) / 2;
            const hitSize = Number.parseFloat(
              getComputedStyle(input).getPropertyValue('--cinder-touch-target-min'),
            );
            const trailing = centerX + hitSize / 2 - 1;
            return {
              difference: Math.abs(centerY - lineCenter),
              points: [centerX, centerX - 20, centerX + 20, trailing].map((x) => {
                const target = document.elementFromPoint(x, centerY);
                // Both Table and DataTable draw a Checkbox, so the press area is extended by the
                // Checkbox row, the selection hit wrapper, or both nested.
                return (
                  target === input ||
                  (target !== null &&
                    (target === input.closest('.cinder-table__selection-hit') ||
                      target === input.closest('.cinder-checkbox-row')))
                );
              }),
              trailing,
              centerY,
            };
          });
          expect(hit.difference).toBeLessThanOrEqual(4);
          expect(hit.points).toEqual([true, true, true, true]);
          await page.touchscreen.tap(hit.trailing, hit.centerY);
          await expect(checkbox).toBeChecked();
        });
      }
    }
  });
}

test.describe('stacked card opt-in at a fine pointer and wide viewport', () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

  test('keeps the wide headers and compact fields', async ({ page }) => {
    await page.goto(`${fixtureRoute('table')}&stackedCard=1`);
    const section = page.getByTestId('stacked-card');
    await expect(section.getByRole('columnheader', { name: 'Workflow ID' })).toBeVisible();
    const title = section.getByRole('rowheader').first();
    expect(await title.evaluate((cell) => getComputedStyle(cell, '::before').content)).toBe('none');
    const field = section.getByRole('link', { name: 'default' }).last().locator('..');
    expect(await field.evaluate((cell) => cell.getBoundingClientRect().height)).toBeLessThan(44);
  });
});
