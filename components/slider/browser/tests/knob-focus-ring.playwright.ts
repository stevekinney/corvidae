/// <reference lib="dom" />
/**
 * The Knob's keyboard focus ring takes the ring token, not the accent, and stays visible under
 * forced colors (COR-3490).
 */
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const ROUTE = fixtureRoute('slider-control-options');
const RING = 'rgb(0, 128, 0)';
const ACCENT = 'rgb(255, 224, 138)';

async function focusKnob(page: Page) {
  await page.goto(ROUTE, { waitUntil: 'load' });
  await page.addStyleTag({
    content: `.cinder-knob { --cinder-accent-solid: ${ACCENT}; --cinder-ring-color: ${RING}; }`,
  });
  const knob = page.getByRole('slider', { name: 'Mix' });
  // Only keyboard focus draws the ring; a scripted focus would not prove it.
  await page.keyboard.press('Tab');
  await expect(knob).toBeFocused();
  return knob;
}

test('a keyboard-focused Knob draws its ring in the ring color', async ({ page }) => {
  const knob = await focusKnob(page);
  await expect(knob).toHaveCSS('box-shadow', new RegExp(RING.replace(/[()]/gu, '\\$&'), 'u'));
  await expect(knob).not.toHaveCSS('box-shadow', new RegExp(ACCENT.replace(/[()]/gu, '\\$&'), 'u'));
  await expect(knob).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
});

test("a disabled Knob's icon takes the disabled text color", async ({ page }) => {
  await page.goto(ROUTE, { waitUntil: 'load' });
  const icon = page.locator('.cinder-knob[data-cinder-disabled]').locator('.cinder-knob__icon');
  const disabledText = await icon.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--cinder-text-disabled)';
    element.parentElement!.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(icon).toHaveCSS('color', disabledText);
});

test('a focused Knob keeps a Highlight outline under forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  const knob = await focusKnob(page);
  const highlight = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'Highlight';
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(knob).toHaveCSS('outline-style', 'solid');
  await expect(knob).toHaveCSS('outline-width', '2px');
  await expect(knob).toHaveCSS('outline-color', highlight);
});
