import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('SectionHeading sizes the title by its heading level', async ({ page }) => {
  await page.goto(fixtureRoute('section-heading'), { waitUntil: 'load' });
  const title = page.getByRole('heading', { name: 'Project overview' });
  const styles = await title.evaluate((element) => {
    const parent = element.parentElement!;
    const section = document.createElement('h3');
    const subsection = document.createElement('h4');
    for (const heading of [section, subsection]) {
      heading.className = element.className;
      parent.append(heading);
    }
    return [element, section, subsection].map((heading) => {
      const { fontSize, fontWeight } = getComputedStyle(heading);
      return { size: Number.parseFloat(fontSize), fontWeight };
    });
  });
  expect(styles[0]!.size).toBeGreaterThan(styles[1]!.size);
  expect(styles[1]!.size).toBeGreaterThan(styles[2]!.size);
  expect(styles[2]!.fontWeight).toBe(styles[0]!.fontWeight);
});

test.describe('Section layout', () => {
  test('a tall Section keeps every child inside a short flex scroll parent', async ({ page }) => {
    await page.goto(fixtureRoute('section'), { waitUntil: 'load' });
    const rows = page.locator('.section-row');
    await expect(rows).toHaveCount(8);
    for (let index = 0; index < 8; index += 1) {
      const box = await rows.nth(index).boundingBox();
      expect(box?.height, `row ${index} keeps its 48px height`).toBeGreaterThanOrEqual(47.5);
    }
    // The parent scrolls instead of squeezing the Section.
    const scroll = await page
      .locator('#section-scroll-parent')
      .evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight }));
    expect(scroll.scroll).toBeGreaterThan(scroll.client);
    // Neither Section is shrunk below its content, so the second still has its full heading.
    const sections = page.locator('.cinder-section');
    const first = await sections.nth(0).boundingBox();
    expect(first?.height).toBeGreaterThanOrEqual(8 * 48);
  });

  test('a small more link in the actions is centred on the title’s line (COR-2329)', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('section'), { waitUntil: 'load' });
    const section = page.getByTestId('section-more-link');
    const [title, link] = await Promise.all([
      section.getByRole('heading', { name: 'Needs attention' }).boundingBox(),
      section.getByRole('link', { name: 'Open Health' }).boundingBox(),
    ]);
    const centre = (box: { y: number; height: number }) => box.y + box.height / 2;
    expect(Math.abs(centre(link!) - centre(title!))).toBeLessThanOrEqual(1);
  });

  test('levels 2 and 3 share a title size and level 4 is smaller and muted', async ({ page }) => {
    await page.goto(fixtureRoute('section'), { waitUntil: 'load' });
    const levels = page.getByTestId('section-levels');
    const style = (level: number) =>
      levels.getByRole('heading', { level }).evaluate((element) => {
        const computed = getComputedStyle(element);
        return { size: Number.parseFloat(computed.fontSize), color: computed.color };
      });
    const [two, three, four] = await Promise.all([style(2), style(3), style(4)]);
    expect(three.size).toBe(two.size);
    expect(four.size).toBeLessThan(three.size);
    expect(three.color).toBe(two.color);
    expect(four.color).not.toBe(two.color);
  });

  test('the Section draws no box', async ({ page }) => {
    await page.goto(fixtureRoute('section'), { waitUntil: 'load' });
    const section = page.locator('.cinder-section').first();
    await expect(section).toHaveCSS('border-top-width', '0px');
    await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });
});

test.describe('GroupedList layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('grouped-list'), { waitUntil: 'load' });
  });

  test('separators start at the text and the last row has none', async ({ page }) => {
    const first = page.locator('.cinder-grouped-list-item').first();
    await expect(first.locator('.cinder-grouped-list-item__content')).toHaveCSS(
      'border-bottom-style',
      'solid',
    );
    await expect(first).toHaveCSS('border-bottom-width', '0px');
    const last = page.locator('.cinder-grouped-list-item').last();
    await expect(last.locator('.cinder-grouped-list-item__content')).toHaveCSS(
      'border-bottom-color',
      'rgba(0, 0, 0, 0)',
    );
  });

  // COR-2917 AC4 changed the action's width from fixed to a 44px minimum, so a label such as
  // "Manage" widens it instead of being clipped. The action ends the row, so the stable edge of the
  // click target is its inline-end edge, not its start.
  test('each action is at least 44px wide, and a longer value never moves its end edge', async ({
    page,
  }) => {
    const actions = page.locator('.cinder-grouped-list-item__action');
    const [one, two] = await Promise.all([
      actions.nth(0).boundingBox(),
      actions.nth(1).boundingBox(),
    ]);
    expect(one?.width).toBeGreaterThanOrEqual(44 - 0.5);
    expect(two?.width).toBeGreaterThanOrEqual(44 - 0.5);
    expect((one?.x ?? 0) + (one?.width ?? 0)).toBeCloseTo((two?.x ?? 0) + (two?.width ?? 0), 0);
  });

  test('the whole row is the link', async ({ page }) => {
    const row = page.locator('.cinder-grouped-list-item').first();
    const link = row.locator('.cinder-grouped-list-item__link');
    const [rowBox, overlay] = await Promise.all([
      row.boundingBox(),
      link.evaluate((element) => {
        const rectangle = getComputedStyle(element, '::after');
        return { position: rectangle.position, inset: rectangle.top };
      }),
    ]);
    expect(rowBox).not.toBeNull();
    expect(overlay.position).toBe('absolute');
    expect(overlay.inset).toBe('0px');
  });

  test('a time-led row keeps the basic row’s type, and its number sits on the title’s first line', async ({
    page,
  }) => {
    const rows = page.getByTestId('grouped-list-timed').locator('.cinder-grouped-list-item');
    const basic = rows.nth(0);
    const type = (locator: typeof basic) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.fontSize, style.fontWeight, style.lineHeight].join(' ');
      });
    const basicTitle = await type(basic.locator('.cinder-grouped-list-item__title'));
    const basicSubtitle = await type(basic.locator('.cinder-grouped-list-item__subtitle'));
    // Rows 1 to 3 have a subtitle; row 4's title stands alone beside a taller number and unit.
    for (const index of [1, 2, 3, 4]) {
      const row = rows.nth(index);
      const title = row.locator('.cinder-grouped-list-item__title');
      expect(await type(title), `title of row ${index}`).toBe(basicTitle);
      if (index < 4) {
        expect(
          await type(row.locator('.cinder-grouped-list-item__subtitle')),
          `subtitle of row ${index}`,
        ).toBe(basicSubtitle);
      }
      // The number's line is one title line, at the top of the title: the two share a first line.
      const value = await row.locator('.cinder-grouped-list-item__lead-window').boundingBox();
      const titleTop = (await title.boundingBox())!.y;
      const titleLine = await title.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).lineHeight),
      );
      expect(Math.abs(value!.y - titleTop), `number of row ${index}`).toBeLessThanOrEqual(1);
      expect(Math.abs(value!.height - titleLine), `number of row ${index}`).toBeLessThanOrEqual(1);
    }
    // On a phone, where a row with a trailing value gives its subtitle a line of its own, a
    // time-led row's subtitle still starts under its title, never under the number.
    await resizeAndSettle(page, { width: 375, height: 800 });
    for (const index of [1, 2, 3]) {
      const row = rows.nth(index);
      const title = await row.locator('.cinder-grouped-list-item__title').boundingBox();
      const subtitle = await row.locator('.cinder-grouped-list-item__subtitle').boundingBox();
      expect(Math.abs(subtitle!.x - title!.x), `subtitle of row ${index}`).toBeLessThanOrEqual(1);
    }
  });

  test('the grouped skeleton draws the grouped list surface, and its button block drops under the text on a phone (COR-2329)', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('skeleton'), { waitUntil: 'load' });
    const surface = page.getByTestId('skeleton-grouped').locator('.cinder-skeleton-grouped');
    await expect(surface).toHaveCSS('border-top-width', '0px');
    await expect(surface).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const rows = surface.locator('.cinder-skeleton-grouped-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('.cinder-skeleton-grouped-content')).toHaveCSS(
      'border-bottom-style',
      'solid',
    );
    await resizeAndSettle(page, { width: 1024, height: 800 });
    const wide = await rows.first().locator('.cinder-skeleton-action-bar').boundingBox();
    expect(wide!.width).toBeCloseTo(84, 0);
    // A placeholder row is as tall as a real row with a title, a subtitle and an action, so nothing
    // moves when the rows arrive.
    const placeholderHeight = (await rows.first().boundingBox())!.height;
    await page.goto(fixtureRoute('grouped-list'), { waitUntil: 'load' });
    const real = page
      .getByTestId('grouped-list-actions')
      .locator('.cinder-grouped-list-item')
      .nth(1);
    expect(Math.abs((await real.boundingBox())!.height - placeholderHeight)).toBeLessThanOrEqual(1);
    await page.goto(fixtureRoute('skeleton'), { waitUntil: 'load' });
    await resizeAndSettle(page, { width: 375, height: 800 });
    const text = await rows.first().locator('.cinder-skeleton-grouped-text').boundingBox();
    const block = await rows.first().locator('.cinder-skeleton-action-bar').boundingBox();
    // Under the text, at the button's own 84px, from the text's leading edge, as the real one is.
    expect(block!.y).toBeGreaterThanOrEqual(text!.y + text!.height - 1);
    expect(block!.width).toBeCloseTo(84, 0);
    expect(Math.abs(block!.x - text!.x)).toBeLessThanOrEqual(1);
  });

  test('a slow load’s status line sits above the first placeholder, not under them (COR-2329)', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('skeleton'), { waitUntil: 'load' });
    // COR-2329 round two: the line takes the first row's place; a line inserted above moved the
    // rows when it appeared and again when the data arrived.
    const slow = page.getByTestId('skeleton-still-loading');
    const status = slow.locator('.cinder-skeleton-status');
    await expect(status).toContainText('Still loading reviews.');
    const rowTops = async (testId: string) => {
      const group = await page.getByTestId(testId).boundingBox();
      const rows = page.getByTestId(testId).locator('.cinder-skeleton-grouped-row');
      return Promise.all(
        [0, 1].map(async (index) => (await rows.nth(index).boundingBox())!.y - group!.y),
      );
    };
    // The rows sit where the same rows sit with no line.
    const [withLine, withoutLine] = await Promise.all([
      rowTops('skeleton-still-loading'),
      rowTops('skeleton-grouped'),
    ]);
    for (const index of [0, 1]) {
      expect(Math.abs(withLine[index]! - withoutLine[index]!)).toBeLessThanOrEqual(1);
    }
    // The line lies inside the first row, which shows no bars under it.
    const line = await status.boundingBox();
    const first = await slow.locator('.cinder-skeleton-grouped-row').first().boundingBox();
    expect(line!.y).toBeGreaterThanOrEqual(first!.y - 1);
    expect(line!.y + line!.height).toBeLessThanOrEqual(first!.y + first!.height + 1);
    await expect(
      slow.locator('.cinder-skeleton-grouped-row').first().locator('.cinder-skeleton').first(),
    ).toHaveCSS('visibility', 'hidden');
    // The list variant's line, wrapped on a phone, still fits inside the first row.
    for (const width of [1024, 320]) {
      await resizeAndSettle(page, { width, height: 900 });
      const list = page.getByTestId('skeleton-list-slow');
      const listLine = await list.locator('.cinder-skeleton-status').boundingBox();
      const second = await list.locator('.cinder-skeleton-row').nth(1).boundingBox();
      expect(listLine!.y + listLine!.height, `list at ${width}`).toBeLessThanOrEqual(second!.y + 1);
    }
    await resizeAndSettle(page, { width: 1280, height: 900 });
    // A page's own placeholder: the block that holds the line keeps the page where it was.
    const pageTops = async (testId: string) => {
      const group = await page.getByTestId(testId).boundingBox();
      return (
        (await page.getByTestId(testId).getByTestId('after-place').boundingBox())!.y - group!.y
      );
    };
    await expect(
      page.getByTestId('skeleton-page-slow').locator('.cinder-skeleton-status'),
    ).toContainText('Still loading Home.');
    await expect(
      page.getByTestId('skeleton-page-waiting').locator('.cinder-skeleton-status'),
    ).toHaveText('');
    expect(
      Math.abs((await pageTops('skeleton-page-slow')) - (await pageTops('skeleton-page-waiting'))),
    ).toBeLessThanOrEqual(1);
  });

  test('a narrow failed row drops its action under the words, ending on the list buttons’ edge (COR-2329, COR-2394)', async ({
    page,
  }) => {
    // The fixture's list is 28rem wide, at the row's 28rem container threshold, so on a wide
    // viewport the row takes its narrow form: the action takes a line of its own under the words
    // and ends on the row's trailing edge (trailing-edge actions everywhere, owner 2026-11-13),
    // the edge the list's own buttons end on. An empty list has no row form: it draws Cinder's
    // one EmptyState layout (owner report, 2026-11-19).
    await resizeAndSettle(page, { width: 1024, height: 800 });
    const errorRow = page.getByTestId('grouped-list-error-row');
    const [listButton, retry, errorText] = await Promise.all([
      page.getByTestId('grouped-list-actions').getByRole('link', { name: 'Answer' }).boundingBox(),
      errorRow.getByRole('button', { name: 'Try again' }).boundingBox(),
      errorRow.locator('.cinder-error-state-text').boundingBox(),
    ]);
    const listEdge = listButton!.x + listButton!.width;
    expect(Math.abs(retry!.x + retry!.width - listEdge)).toBeLessThanOrEqual(1);
    expect(retry!.y).toBeGreaterThanOrEqual(errorText!.y + errorText!.height - 1);
  });

  test('a trailing value is one line on the title’s line, the chevron centres on the row, and on a phone the subtitle stops short of it (COR-2329, COR-2688)', async ({
    page,
  }) => {
    const rows = page.getByTestId('grouped-list-trailing').locator('.cinder-grouped-list-item');
    const measure = async (index: number) => {
      const row = rows.nth(index);
      const [title, subtitle, trailing, chevron, content] = await Promise.all(
        [
          '.cinder-grouped-list-item__title',
          '.cinder-grouped-list-item__subtitle',
          '.cinder-grouped-list-item__trailing',
          '.cinder-grouped-list-item__chevron svg',
          '.cinder-grouped-list-item__content',
        ].map(async (selector) => (await row.locator(selector).boundingBox())!),
      );
      const titleLine = await row
        .locator('.cinder-grouped-list-item__title')
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
      return {
        title: title!,
        subtitle: subtitle!,
        trailing: trailing!,
        chevron: chevron!,
        content: content!,
        titleLine,
      };
    };
    for (const width of [1024, 375, 320]) {
      await resizeAndSettle(page, { width, height: 900 });
      for (const index of [0, 1]) {
        const { title, subtitle, trailing, chevron, content, titleLine } = await measure(index);
        const at = `row ${index} at ${width}`;
        // One line, never broken.
        expect(trailing.height, `${at}: the value is one line`).toBeLessThanOrEqual(titleLine + 1);
        // The value is centred on the title's first line, not on the row.
        const firstLine = title.y + titleLine / 2;
        expect(Math.abs(trailing.y + trailing.height / 2 - firstLine), at).toBeLessThanOrEqual(1);
        // COR-2688: the disclosure chevron centres on the row (owner: "Look at the alignment of
        // the caret on these rows").
        const rowBox = (await rows.nth(index).boundingBox())!;
        expect(
          Math.abs(chevron.y + chevron.height / 2 - (rowBox.y + rowBox.height / 2)),
          `${at}: the chevron centres on the row`,
        ).toBeLessThanOrEqual(1);
        if (width < 1024) {
          // The subtitle runs under the title and the value, from the content's start, and stops
          // a gap short of the centred chevron.
          expect(subtitle.y, at).toBeGreaterThanOrEqual(trailing.y + trailing.height - 1);
          expect(subtitle.y, at).toBeGreaterThanOrEqual(title.y + title.height - 1);
          expect(Math.abs(subtitle.x - content.x), at).toBeLessThanOrEqual(1);
          expect(subtitle.x + subtitle.width, at).toBeLessThanOrEqual(chevron.x - 12 + 1);
        }
      }
    }
    // A title alone in a row the 44px minimum makes taller, and a row beside an avatar: the title
    // stays centred in the row, and the chevron and the value sit on its line.
    await resizeAndSettle(page, { width: 1024, height: 900 });
    for (const testId of ['row-title-only', 'row-avatar']) {
      const row = page.getByTestId(testId);
      const [rowBox, titleBox, chevronBox] = await Promise.all(
        [
          row,
          row.locator('.cinder-grouped-list-item__title'),
          row.locator('.cinder-grouped-list-item__chevron svg'),
        ].map(async (locator) => (await locator.boundingBox())!),
      );
      const titleCentre = titleBox!.y + titleBox!.height / 2;
      expect(Math.abs(titleCentre - (rowBox!.y + rowBox!.height / 2)), testId).toBeLessThanOrEqual(
        1,
      );
      expect(
        Math.abs(chevronBox!.y + chevronBox!.height / 2 - titleCentre),
        testId,
      ).toBeLessThanOrEqual(1);
      if (testId === 'row-avatar') {
        const valueBox = await row.locator('.cinder-grouped-list-item__trailing').boundingBox();
        expect(Math.abs(valueBox!.y + valueBox!.height / 2 - titleCentre)).toBeLessThanOrEqual(1);
      }
    }
    // The fixture's longer value beside a lead column: the title never breaks letter by letter.
    await resizeAndSettle(page, { width: 320, height: 900 });
    const indexRebuild = page
      .locator('.cinder-grouped-list-item')
      .filter({ hasText: 'Index rebuild' });
    const title = await indexRebuild.locator('.cinder-grouped-list-item__title').boundingBox();
    expect(title!.width).toBeGreaterThanOrEqual(80);
    const value = await indexRebuild.locator('.cinder-grouped-list-item__trailing').boundingBox();
    const valueLine = await indexRebuild
      .locator('.cinder-grouped-list-item__title')
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
    expect(value!.height).toBeLessThanOrEqual(valueLine + 1);
    const titleLines = await indexRebuild
      .locator('.cinder-grouped-list-item__title')
      .evaluate((element) =>
        Math.round(
          element.getBoundingClientRect().height /
            Number.parseFloat(getComputedStyle(element).lineHeight),
        ),
      );
    expect(titleLines).toBe(1);
  });

  test('text actions trail their row on a wide screen (COR-2329)', async ({ page }) => {
    await resizeAndSettle(page, { width: 1024, height: 800 });
    const rows = page.getByTestId('grouped-list-actions').locator('.cinder-grouped-list-item');
    const row = await rows.nth(0).boundingBox();
    const button = await rows.nth(0).getByRole('link', { name: 'Answer' }).boundingBox();
    expect(button!.x + button!.width).toBeGreaterThan(row!.x + row!.width - 40);
    expect(button!.width).toBeLessThan(row!.width / 3);
  });

  test('text actions drop under the text on a phone at their own width, from the title’s leading edge (COR-2329)', async ({
    page,
  }) => {
    const rows = page.getByTestId('grouped-list-actions').locator('.cinder-grouped-list-item');
    const actions = [
      [0, 'Answer'],
      [1, 'View run'],
    ] as const;
    // The natural width of each button is its width beside the text on a wide screen.
    await resizeAndSettle(page, { width: 1024, height: 800 });
    const natural = new Map<string, number>();
    for (const [index, name] of actions) {
      natural.set(name, (await rows.nth(index).getByRole('link', { name }).boundingBox())!.width);
    }
    for (const width of [320, 375]) {
      await resizeAndSettle(page, { width, height: 800 });
      for (const [index, name] of actions) {
        const text = await rows.nth(index).locator('.cinder-grouped-list-item__text').boundingBox();
        const title = await rows
          .nth(index)
          .locator('.cinder-grouped-list-item__title')
          .boundingBox();
        const button = await rows.nth(index).getByRole('link', { name }).boundingBox();
        expect(button!.y, `${name} is under its text at ${width}`).toBeGreaterThanOrEqual(
          text!.y + text!.height - 1,
        );
        expect(
          Math.abs(button!.width - natural.get(name)!),
          `${name} keeps its natural width at ${width}`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(button!.x - title!.x),
          `${name} starts at the title's leading edge at ${width}`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
});
