/// <reference lib="dom" />
/**
 * COR-3484: the markup `markup-reference.md` publishes for CodeBlock, Table, Link and Pagination,
 * drawn with the published stylesheet and no script, looks as the component does once hydrated.
 */
import { renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildEnhancePage } from '../../../examples/browser/fixture-support/scripts/enhance-page.ts';

// The server render is a child process that compiles Svelte for development unless NODE_ENV says
// otherwise, and a mix of development and production output cannot render.
process.env['NODE_ENV'] ??= 'test';

const reference = resolve(import.meta.dirname, '../../markup-reference.md');
const examples = resolve(import.meta.dirname, '../../../examples/src/components');
const components = ['code-block', 'table', 'link', 'pagination'] as const;

type Component = (typeof components)[number];
type Subject = { directory: string; published: string; rendered: string };

const subjects = new Map<Component, Subject>();

test.beforeAll(async () => {
  const markdown = await Bun.file(reference).text();
  await Promise.all(
    components.map(async (component) => {
      const published = new RegExp(
        `Example \`${component}/static-markup\`:\\n\\n\`\`\`html\\n([\\s\\S]*?)\\n\`\`\``,
      ).exec(markdown)?.[1];
      if (published === undefined) throw new Error(`No published markup for ${component}`);
      const source = join(examples, component, 'examples/static-markup.example.svelte');
      const directory = await mkdtemp(join(tmpdir(), 'cinder-markup-'));
      await buildEnhancePage(directory, source);
      const rendered = await renderSvelteOnServer(source, {}, { conditions: ['svelte'] });
      subjects.set(component, { directory, published, rendered });
    }),
  );
});

test.afterAll(async () => {
  await Promise.all(
    [...subjects.values()].map(({ directory }) => rm(directory, { recursive: true, force: true })),
  );
});

/** Serves one page of `body` with the stylesheet, and the hydration module when `script` is set. */
async function open(
  page: Page,
  subject: Subject,
  options: { body: string; theme: 'light' | 'dark'; script: boolean },
): Promise<void> {
  const script = options.script ? '<script type="module" src="scripts/hydrate.js"></script>' : '';
  const document = `<!doctype html><html data-theme="${options.theme}" style="color-scheme: ${options.theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="styles/all.css"></head><body><div id="app" style="inline-size: 40rem">${options.body}</div>${script}</body></html>`;
  await page.unrouteAll();
  await page.route(`${FIXTURE_ORIGIN}/markup/**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice('/markup/'.length);
    if (path === '')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: document });
    return route.fulfill({ path: join(subject.directory, path) });
  });
  await page.goto(`${FIXTURE_ORIGIN}/markup/`, { waitUntil: 'load' });
}

/** Box, color and type of every element the markup holds. What a script adds is left out. */
async function measure(page: Page) {
  return page.locator('#app').evaluate((root) => {
    const origin = root.getBoundingClientRect();
    return [...root.querySelectorAll('*')]
      .filter((element) => element.closest('.cinder-code-block__copy-slot > *') === null)
      .map((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return {
          element: `${element.localName}.${element.getAttribute('class') ?? ''}`,
          box: [box.x - origin.x, box.y - origin.y, box.width, box.height].map(Math.round),
          color: style.color,
          background: style.backgroundColor,
          border: style.borderTopColor,
          fontSize: style.fontSize,
        };
      });
  });
}

for (const component of components) {
  for (const theme of ['light', 'dark'] as const) {
    test(`${component} markup matches the component in the ${theme} theme`, async ({ page }) => {
      const subject = subjects.get(component)!;
      // No transitions, so a color is never read on its way to another.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await resizeAndSettle(page, { width: 800, height: 900 });

      await open(page, subject, { body: subject.published, theme, script: false });
      const published = await measure(page);

      await open(page, subject, { body: subject.rendered, theme, script: true });
      await page.waitForFunction(() => 'hydrateFixture' in window);
      await page.evaluate(() => {
        (window as unknown as { hydrateFixture: (props: object) => void }).hydrateFixture({});
      });
      if (component === 'code-block') {
        await expect(page.locator('.cinder-code-block__copy-slot button')).toBeVisible();
      }

      expect(published.length).toBeGreaterThan(1);
      expect(await measure(page)).toEqual(published);
    });
  }
}
