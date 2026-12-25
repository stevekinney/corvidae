/// <reference lib="dom" />
/**
 * A ButtonGroup is one continuous shape: only its outer corners are rounded, every inner join is
 * square with one hairline seam, a vertical group's outer corners are capped at the control
 * radius (never a pill's), a member wrapped in a Tooltip or a Dropdown fills its place like a bare
 * Button, and a split button's two halves are the same variant and height. Read in a browser on
 * the `joins` fixture in both themes, for two to four members in three variants.
 */

import { loadManifest } from '@lostgradient/testing';
import { test } from '@lostgradient/testing/playwright/component-page-fixture';
import { expect, type Page } from '@playwright/test';

const entry = loadManifest().find((candidate) => candidate.slug === 'button-group');
const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'joins');

type Member = {
  /** Top-left, top-right, bottom-right, bottom-left radius in pixels. */
  radii: number[];
  /** Top, right, bottom, left border colour. */
  borders: string[];
  /** Top, right, bottom, left border width in pixels. */
  widths: number[];
  background: string;
  variant: string | undefined;
  box: { left: number; top: number; right: number; bottom: number };
};

const CONTROL_RADIUS = 8;

async function members(page: Page, testId: string): Promise<Member[]> {
  return page.getByTestId(testId).evaluate((host) =>
    [...host.querySelectorAll('.cinder-button-group > *')].map((item) => {
      const control = item.matches('button') ? item : item.querySelector('button');
      if (control === null) throw new Error('A member has no button.');
      const style = getComputedStyle(control);
      const box = control.getBoundingClientRect();
      return {
        radii: [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomRightRadius,
          style.borderBottomLeftRadius,
        ].map((value) => Number.parseFloat(value)),
        borders: [
          style.borderTopColor,
          style.borderRightColor,
          style.borderBottomColor,
          style.borderLeftColor,
        ],
        widths: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ].map((value) => Number.parseFloat(value)),
        background: style.backgroundColor,
        variant: [...control.classList].find((name) => name.startsWith('button-variant-')),
        box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
      };
    }),
  );
}

function expectVertical(list: Member[], id: string): void {
  list.forEach((member, index) => {
    const first = index === 0;
    const last = index === list.length - 1;
    const [topLeft, topRight, bottomRight, bottomLeft] = member.radii;
    expect([topLeft, topRight], `${id} #${index} top corners`).toEqual(
      first ? [CONTROL_RADIUS, CONTROL_RADIUS] : [0, 0],
    );
    expect([bottomRight, bottomLeft], `${id} #${index} bottom corners`).toEqual(
      last ? [CONTROL_RADIUS, CONTROL_RADIUS] : [0, 0],
    );
    // One straight column: every member as wide as the first, each starting where the last ends.
    expect(Math.round(member.box.left), `${id} #${index} left`).toBe(Math.round(list[0]!.box.left));
    expect(Math.round(member.box.right), `${id} #${index} right`).toBe(
      Math.round(list[0]!.box.right),
    );
    if (!first) {
      expect(Math.abs(member.box.top - list[index - 1]!.box.bottom)).toBeLessThanOrEqual(0.5);
      // The seam is the group's 1px line, never a doubled border: the facing edges have none.
      expect(member.widths[0], `${id} #${index} top border`).toBe(0);
      expect(list[index - 1]!.widths[2], `${id} #${index - 1} bottom border`).toBe(0);
    }
  });
}

function expectHorizontal(list: Member[], id: string, rightToLeft = false): void {
  list.forEach((member, index) => {
    const first = index === 0;
    const last = index === list.length - 1;
    const [topLeft, topRight, bottomRight, bottomLeft] = member.radii;
    const leading = rightToLeft ? [topRight, bottomRight] : [topLeft, bottomLeft];
    const trailing = rightToLeft ? [topLeft, bottomLeft] : [topRight, bottomRight];
    for (const corner of leading) {
      if (first) expect(corner, `${id} #${index} outer start`).toBeGreaterThan(0);
      else expect(corner, `${id} #${index} inner start`).toBe(0);
    }
    for (const corner of trailing) {
      if (last) expect(corner, `${id} #${index} outer end`).toBeGreaterThan(0);
      else expect(corner, `${id} #${index} inner end`).toBe(0);
    }
    expect(Math.round(member.box.top), `${id} #${index} top`).toBe(Math.round(list[0]!.box.top));
    expect(Math.round(member.box.bottom), `${id} #${index} bottom`).toBe(
      Math.round(list[0]!.box.bottom),
    );
  });
}

/**
 * How far the drawn edge along one side of a group is from the colour it starts with, column by
 * column, and whether each join shows a divider. A border that is clear on the joining side is cut
 * at an angle there, which leaves a gap in the outline that no computed style shows.
 */
async function drawnEdges(
  page: Page,
  testId: string,
): Promise<{ outline: number[]; dividers: number[] }> {
  const group = page.getByTestId(testId).locator('.cinder-button-group');
  const box = await group.boundingBox();
  if (box === null) throw new Error('The group is not drawn.');
  const screenshot = await group.screenshot({ animations: 'disabled' });
  const picture = screenshot.toString('base64');
  const drawn = await members(page, testId);
  const joins = drawn.slice(1).map((member) => member.box.left - box.x);
  return page.evaluate(
    async ({ picture, joins, width }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${picture}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const pixel = (x: number, y: number): number[] => {
        const at = (y * image.width + x) * 4;
        return [data[at]!, data[at + 1]!, data[at + 2]!];
      };
      const apart = (left: number[], right: number[]): number =>
        Math.max(...left.map((channel, index) => Math.abs(channel - right[index]!)));
      const scale = image.width / width;
      // The strongest line in the first two rows: a group can start part-way through a pixel.
      const middle = Math.round(image.width / 2);
      const fill = pixel(middle, 6);
      const row = apart(pixel(middle, 0), fill) >= apart(pixel(middle, 1), fill) ? 0 : 1;
      const line = pixel(middle, row);
      const outline: number[] = [];
      const dividers: number[] = [];
      for (const join of joins) {
        const center = Math.round(join * scale);
        for (let x = center - 4; x <= center + 4; x += 1) outline.push(apart(pixel(x, row), line));
        // The closest any column around the join comes to the outline's own colour, below the edge.
        const columns = [-2, -1, 0, 1, 2].map((offset) => apart(pixel(center + offset, 6), line));
        dividers.push(Math.min(...columns));
      }
      return { outline, dividers };
    },
    { picture, joins, width: box.width },
  );
}

for (const theme of ['light', 'dark'] as const) {
  test(`the outline and the dividers stay whole at rest, hovered and clicked (${theme})`, async ({
    componentPage,
  }) => {
    if (entry === undefined || fixture === undefined) throw new Error('No button group fixture.');
    const page = await componentPage.open({
      entry,
      theme,
      viewport: { name: 'desktop', width: 1280, height: 1400 },
      fixtureName: 'joins',
      fixtureContentHash: fixture.fixtureContentHash,
    });
    const id = 'horizontal-secondary-3';
    const middle = page.getByTestId(id).getByRole('button', { name: 'Duplicate' });
    const expectWhole = async (state: string): Promise<void> => {
      const { outline, dividers } = await drawnEdges(page, id);
      expect(dividers, state).toHaveLength(2);
      expect(Math.max(...dividers), `${state}: a divider at both joins`).toBeLessThanOrEqual(24);
      expect(Math.max(...outline), `${state}: no gap in the outline`).toBeLessThanOrEqual(24);
    };

    await expectWhole('at rest');
    await middle.hover();
    await expectWhole('hovered');
    // A click leaves focus on the button without a focus ring, so its dividers stay.
    await middle.click();
    await page.mouse.move(0, 0);
    await expectWhole('clicked');

    // A keyboard focus ring takes the dividers' place.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(middle).toBeFocused();
    const opacities = await page
      .getByTestId(id)
      .getByRole('button')
      .evaluateAll((buttons) =>
        buttons.slice(1).map((button) => getComputedStyle(button, '::before').opacity),
      );
    expect(opacities).toEqual(['0', '0']);
  });

  test(`button group joins (${theme})`, async ({ componentPage }) => {
    if (entry === undefined || fixture === undefined) throw new Error('No button group fixture.');
    const page = await componentPage.open({
      entry,
      theme,
      viewport: { name: 'desktop', width: 1280, height: 1400 },
      fixtureName: 'joins',
      fixtureContentHash: fixture.fixtureContentHash,
    });
    await page.getByTestId('split-vertical').locator('.cinder-dropdown-trigger').waitFor();

    for (const variant of ['secondary', 'primary', 'soft']) {
      for (const count of [2, 3, 4]) {
        const vertical = await members(page, `vertical-${variant}-${count}`);
        expect(vertical).toHaveLength(count);
        expectVertical(vertical, `vertical-${variant}-${count}`);
        expectHorizontal(
          await members(page, `horizontal-${variant}-${count}`),
          `horizontal-${variant}-${count}`,
        );
      }
    }
    expectVertical(await members(page, 'vertical-wrapped'), 'vertical-wrapped');
    expectHorizontal(await members(page, 'horizontal-wrapped'), 'horizontal-wrapped', true);

    // A split button's halves are one control: the same variant, fill, edges and height.
    for (const id of ['split-default', 'split-primary']) {
      const [action, trigger] = await members(page, id);
      expect(trigger!.variant, id).toBe(action!.variant);
      expect(trigger!.background, id).toBe(action!.background);
      expect(trigger!.borders[0], id).toBe(action!.borders[0]);
      expect(Math.round(trigger!.box.bottom - trigger!.box.top), id).toBe(
        Math.round(action!.box.bottom - action!.box.top),
      );
      expectHorizontal([action!, trigger!], id);
    }
    const split = await members(page, 'split-vertical');
    expect(split[1]!.variant).toBe('button-variant-secondary');
    expectVertical(split, 'split-vertical');
  });
}
