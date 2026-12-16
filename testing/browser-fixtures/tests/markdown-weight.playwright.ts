/// <reference lib="dom" />
/**
 * Rendered Markdown asks for a heavier weight on `strong` and headings, and for Cinder's link colour
 * token on a bare anchor (COR-3172). Those come from the foundation layer's element rules, so this
 * spec reads the computed style the browser resolved for the `markdown` fixture in each theme. It
 * guards the cascade: a later layer or an unlayered rule that flattens the weight, or a bare link
 * that falls back to the browser's blue, fails here. It cannot see the renderer's font face: a face
 * with no heavier weight still reports the weight the stylesheet asked for.
 */

import { THEMES, VIEWPORTS } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';

const entry = fixtureEntry('markdown');
const desktop = VIEWPORTS.find((viewport) => viewport.name === 'desktop')!;

for (const theme of THEMES) {
  test(`Markdown strong text and heading are heavier than body text in ${theme}`, async ({
    componentPage,
  }) => {
    const page = await componentPage.open({
      entry,
      theme,
      viewport: desktop,
      fixtureName: 'assertion',
    });
    const markdown = page.locator('.cinder-markdown');
    await expect(markdown).toHaveAttribute('data-state', 'rendered');

    const weights = await markdown.evaluate((root) => {
      const weight = (selector: string): number => {
        const element = root.querySelector(selector);
        if (element === null) throw new Error(`The Markdown fixture renders no ${selector}.`);
        return Number(getComputedStyle(element).fontWeight);
      };
      const probe = document.createElement('span');
      probe.style.fontWeight = 'var(--cinder-font-semibold)';
      root.append(probe);
      const semibold = Number(getComputedStyle(probe).fontWeight);
      probe.remove();
      return {
        paragraph: weight('p'),
        strong: weight('strong'),
        heading: weight('h1'),
        semibold,
      };
    });

    expect(weights.strong).toBe(weights.semibold);
    expect(weights.heading).toBe(weights.semibold);
    expect(weights.strong).toBeGreaterThan(weights.paragraph);
    expect(weights.heading).toBeGreaterThan(weights.paragraph);
  });

  test(`A bare Markdown link uses the accent text token in ${theme}`, async ({ componentPage }) => {
    const page = await componentPage.open({
      entry,
      theme,
      viewport: desktop,
      fixtureName: 'assertion',
    });
    const markdown = page.locator('.cinder-markdown');
    await expect(markdown).toHaveAttribute('data-state', 'rendered');

    const colors = await markdown.evaluate((root) => {
      const link = root.querySelector('a');
      if (link === null) throw new Error('The Markdown fixture renders no link.');
      const probe = document.createElement('span');
      probe.style.color = 'var(--cinder-accent-text)';
      root.append(probe);
      const token = getComputedStyle(probe).color;
      probe.remove();
      return { link: getComputedStyle(link).color, token };
    });

    expect(colors.link).toBe(colors.token);
  });
}
