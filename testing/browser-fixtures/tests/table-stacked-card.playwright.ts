import { expect, test } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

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
                // Table's label and DataTable's Checkbox row each extend the press area.
                return (
                  target === input ||
                  (target !== null &&
                    target === input.closest('.cinder-table__selection-hit, .cinder-checkbox-row'))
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
