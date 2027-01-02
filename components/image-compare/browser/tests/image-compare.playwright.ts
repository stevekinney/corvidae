import { loadManifest, VIEWPORTS } from '@lostgradient/testing';
import { PNG } from 'pngjs';

import {
  expect,
  test,
  type ComponentPageFixture,
} from '@lostgradient/testing/playwright/component-page-fixture';

const entries = loadManifest();

async function openFixture(componentPage: ComponentPageFixture) {
  const entry = entries.find((candidate) => candidate.slug === 'image-compare');
  const fixture = entry?.fixtures?.find((candidate) => candidate.name === 'assertion');
  if (entry === undefined || fixture === undefined) {
    throw new Error('image-compare must expose its assertion fixture');
  }
  return componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORTS.find((viewport) => viewport.name === 'desktop')!,
    fixtureName: fixture.name,
    fixtureContentHash: fixture.fixtureContentHash,
  });
}

test('ImageCompare side by side: the panes scroll together and stack in a narrow container', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  const sideBySide = page.getByTestId('image-compare-side-by-side');
  const panes = sideBySide.locator('.cinder-image-compare__pane');
  await expect(panes).toHaveCount(2);
  const first = panes.nth(0);
  const second = panes.nth(1);

  // The captures are taller than a pane once they have loaded, so both panes can scroll 120px.
  for (const pane of [first, second]) {
    await expect
      .poll(() => pane.evaluate((element) => element.scrollHeight - element.clientHeight))
      .toBeGreaterThan(120);
  }

  await first.evaluate((element) => {
    element.scrollTop = 120;
  });
  await expect.poll(() => second.evaluate((element) => element.scrollTop)).toBe(120);
  await expect.poll(() => first.evaluate((element) => element.scrollTop)).toBe(120);

  // In a 600px-wide container the panes stack: the second starts at or below the first's end.
  await sideBySide.evaluate((element) => {
    element.style.inlineSize = '600px';
  });
  await expect
    .poll(async () => {
      const firstBox = await first.boundingBox();
      const secondBox = await second.boundingBox();
      if (firstBox === null || secondBox === null) return false;
      return secondBox.y >= firstBox.y + firstBox.height;
    })
    .toBe(true);
});

test('ImageCompare wipe: the handle follows a mouse drag and the slider steps by keyboard', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  const wipe = page.getByTestId('image-compare-wipe');
  const frame = wipe.locator('.cinder-image-compare__frame');
  const handle = wipe.locator('.cinder-image-compare__handle');
  const position = async () => Number(await wipe.getAttribute('data-position'));

  for (const image of await wipe.locator('img').all()) {
    await expect(image).toHaveJSProperty('complete', true);
  }
  await frame.scrollIntoViewIfNeeded();
  await expect.poll(position).toBe(0.5);

  const frameBox = await frame.boundingBox();
  const handleBox = await handle.boundingBox();
  if (frameBox === null || handleBox === null) throw new Error('The wipe frame must be laid out');
  // The handle starts at the frame's centre.
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  expect(Math.abs(startX - (frameBox.x + frameBox.width / 2))).toBeLessThanOrEqual(1);

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(frameBox.x + frameBox.width * 0.25, startY, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await position()) - 0.25)).toBeLessThanOrEqual(0.02);

  const slider = wipe.getByRole('slider', { name: 'Wipe position' });
  await slider.focus();
  const beforeKey = await position();
  await page.keyboard.press('ArrowRight');
  await expect.poll(position).toBeGreaterThan(beforeKey);
});

test('difference retains wipe framing for images of different heights and an offset', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  const difference = page.getByTestId('image-compare-difference');
  const frame = difference.locator('.cinder-image-compare__frame');
  const layer = difference.locator('.cinder-image-compare__layer');
  const image = layer.locator('img');
  await expect(
    difference.getByRole('region', { name: 'Difference between Round 2 and Round 3' }),
  ).toBeVisible();
  await expect(layer).toHaveCSS('mix-blend-mode', 'difference');
  await expect(image).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 4, -2)');
  const geometry = await frame.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const after = element
      .querySelector('.cinder-image-compare__image--after')!
      .getBoundingClientRect();
    const beforeLayer = element
      .querySelector('.cinder-image-compare__layer')!
      .getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      afterWidth: after.width,
      afterHeight: after.height,
      layerWidth: beforeLayer.width,
      layerHeight: beforeLayer.height,
    };
  });
  expect(geometry).toEqual({
    width: 480,
    height: 240,
    afterWidth: 480,
    afterHeight: 240,
    layerWidth: 480,
    layerHeight: 240,
  });
  const screenshot = PNG.sync.read(await frame.screenshot());
  const pixel = (x: number, y: number) => {
    const index = (y * screenshot.width + x) * 4;
    return [...screenshot.data.subarray(index, index + 3)];
  };
  expect(pixel(10, 10)).toEqual([0, 0, 0]);
  expect(pixel(30, 170)).not.toEqual([0, 0, 0]);
});
