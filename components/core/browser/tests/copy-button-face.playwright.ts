/// <reference lib="dom" />
/**
 * CopyButton's default face is the Copy icon alone, named by its label, which shows in a tooltip
 * on hover; the text face leads with the icon; and a copy changes neither face's width, so
 * nothing beside the button moves.
 */

import { freezePageTimers } from '@lostgradient/testing/playwright/page-timers';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('the icon face shows its name in a tooltip and both faces keep their width', async ({
  browser,
}) => {
  const context = await browser.newContext({
    permissions: ['clipboard-read', 'clipboard-write'],
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await context.newPage();
    await page.goto(fixtureRoute('copy-button'), { waitUntil: 'load' });
    const buttons = page.locator('.example-preview-row-layout button.cinder-copy-button');
    await expect(buttons).toHaveCount(2);
    const [icon, text] = [buttons.nth(0), buttons.nth(1)];

    await expect(icon).toHaveAttribute('aria-label', 'Copy install command');
    await expect(icon.locator('svg.lucide-copy')).toHaveCount(1);
    await expect(icon).toHaveText('');
    // The glyph is one rem in every icon-only face, inside a 24px box.
    const iconGeometry = await icon.evaluate((button) => {
      const glyph = button.querySelector<SVGElement>('.cinder-copy-button__icon');
      if (glyph === null) throw new Error('Missing CopyButton glyph.');
      const { fontSize } = getComputedStyle(document.documentElement);
      const paint = glyph.getBoundingClientRect();
      const face = button.getBoundingClientRect();
      return {
        fontSize: Number.parseFloat(fontSize),
        paint: [paint.width, paint.height],
        face: [face.width, face.height],
      };
    });
    expect(iconGeometry.paint[0]).toBeCloseTo(iconGeometry.fontSize, 1);
    expect(iconGeometry.paint[1]).toBeCloseTo(iconGeometry.fontSize, 1);
    expect(iconGeometry.face[0]).toBeGreaterThanOrEqual(24 - 0.5);
    expect(iconGeometry.face[1]).toBeGreaterThanOrEqual(24 - 0.5);
    await expect(icon).toHaveCSS('border-top-width', '0px');
    await icon.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Copy install command');

    // The text face: the icon first, then the words.
    await expect(text.locator(':scope > svg.lucide-copy')).toHaveCount(1);
    await expect(text.locator('[data-cinder-current]')).toHaveText('Copy');

    // The copied state lasts 1.5s on a page timer; under load it can clear before the assertions
    // below read it, so the timers stop before the clicks (COR-2644).
    await freezePageTimers(page);
    for (const button of [icon, text]) {
      const before = await button.boundingBox();
      await button.click();
      await expect(button).toHaveAttribute('data-cinder-copied');
      await expect(button.locator('svg.lucide-check')).toHaveCount(1);
      const after = await button.boundingBox();
      expect(after?.width).toBeCloseTo(before?.width ?? 0, 1);
      expect(after?.height).toBeCloseTo(before?.height ?? 0, 1);
    }
    await expect(icon.locator('.cinder-copy-button__icon')).toHaveCSS(
      'width',
      `${iconGeometry.fontSize}px`,
    );
    await expect(text.locator('[data-cinder-current]')).toHaveText('Copied');
  } finally {
    await context.close();
  }
});

test('the inline copy face fits the text and keeps a visible keyboard ring', async ({ page }) => {
  await page.goto(`${fixtureRoute('copyable-value')}&hints=1`, { waitUntil: 'load' });
  const value = page.getByTestId('hinted-address');
  const button = value.getByRole('button');
  await expect(button).toHaveAttribute('data-cinder-appearance', 'inline');
  // The face keeps the 24px target floor and hands the room beyond the line back through negative
  // margins, so the control is 24px tall and the line it sits in is no taller than without it.
  const face = (await button.boundingBox())!;
  expect(face.height).toBeGreaterThanOrEqual(24 - 0.5);
  const { lineHeight, marginBlock } = await button.evaluate((node) => ({
    lineHeight: Number.parseFloat(getComputedStyle(node.parentElement!).lineHeight),
    marginBlock:
      Number.parseFloat(getComputedStyle(node).marginTop) +
      Number.parseFloat(getComputedStyle(node).marginBottom),
  }));
  expect(face.height + marginBlock).toBeLessThanOrEqual(lineHeight);
  await expect(button).toHaveCSS('border-top-width', '0px');
  await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await button.hover();
  await expect(button).toHaveCSS('border-top-width', '0px');
  // Hover gives the inline face a surface like every other copy button.
  await expect(button).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).not.toHaveCSS('box-shadow', 'none');
});

test('a DescriptionList identifier has a text-sized ghost copy icon', async ({ page }) => {
  await page.goto(`${fixtureRoute('description-list')}&wrapping=1`, { waitUntil: 'load' });
  const button = page.getByRole('button', { name: 'Copy Run ID' });
  const { rem, face, glyph } = await button.evaluate((node) => {
    const icon = node.querySelector('svg');
    if (icon === null) throw new Error('Missing CopyButton glyph.');
    return {
      rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      face: node.getBoundingClientRect().height,
      glyph: icon.getBoundingClientRect().height,
    };
  });
  // The face is the 24px box and the glyph inside it is one rem, whatever the surrounding text.
  expect(face).toBeCloseTo(rem * 1.5, 1);
  expect(glyph).toBeCloseTo(rem, 1);
  await expect(button).toHaveCSS('border-top-width', '0px');
});

test('a stretched 32px text face gives its label enough real side room without moving the icon', async ({
  page,
}) => {
  await page.goto(fixtureRoute('copy-button'), { waitUntil: 'load' });
  const text = page.getByTestId('stretched-action-row').getByRole('button');
  const geometry = await text.evaluate((button) => {
    const label = button.querySelector<HTMLElement>(
      '.cinder-copy-button__word[data-cinder-current]',
    );
    const icon = button.querySelector<SVGElement>('svg');
    if (label === null || icon === null) throw new Error('Missing CopyButton text face.');
    const face = button.getBoundingClientRect();
    const words = label.getBoundingClientRect();
    const glyph = icon.getBoundingClientRect();
    return {
      faceHeight: face.height,
      sideRoom: Math.min(words.left - face.left, face.right - words.right),
      verticalRoom: Math.min(words.top - face.top, face.bottom - words.bottom),
      glyphCenter: (glyph.top + glyph.bottom) / 2,
      labelCenter: (words.top + words.bottom) / 2,
    };
  });
  expect(geometry.faceHeight).toBeCloseTo(32, 0);
  expect(geometry.sideRoom / geometry.verticalRoom).toBeGreaterThanOrEqual(1.5);
  expect(Math.abs(geometry.glyphCenter - geometry.labelCenter)).toBeLessThanOrEqual(0.5);
});

test('the ColorPicker format buttons keep their unpadded text faces', async ({ page }) => {
  await page.goto(fixtureRoute('color-picker'), { waitUntil: 'load' });
  const formats = page.getByRole('group', { name: 'Copy color formats' }).getByRole('button');
  await expect(formats).toHaveCount(3);
  const padding = await formats.evaluateAll((buttons) =>
    buttons.map((button) => {
      const { paddingInlineStart, paddingInlineEnd } = getComputedStyle(button);
      return [paddingInlineStart, paddingInlineEnd];
    }),
  );
  expect(padding).toEqual([
    ['0px', '0px'],
    ['0px', '0px'],
    ['0px', '0px'],
  ]);
});

test('a long label never squeezes the text face icon', async ({ page }) => {
  await page.goto(fixtureRoute('copy-button'), { waitUntil: 'load' });
  const text = page.locator('.example-preview-row-layout button.cinder-copy-button').nth(1);
  const icon = text.locator('.cinder-copy-button__icon');
  const before = (await icon.boundingBox())!;
  // A 60-character unbroken label in a button narrower than it: the words give way, not the icon.
  await text.evaluate((button) => {
    button.style.maxInlineSize = '8rem';
    button.style.overflow = 'hidden';
    for (const word of button.querySelectorAll('.cinder-copy-button__word')) {
      word.textContent = 'x'.repeat(60);
    }
  });
  const after = (await icon.boundingBox())!;
  expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
});
