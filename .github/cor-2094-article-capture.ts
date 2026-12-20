import assert from 'node:assert/strict';
import { join } from 'node:path';

const [directory, sha] = Bun.argv.slice(2);
const { BASE: base, CANDIDATE: candidate } = Bun.env;
assert.ok(directory && sha && base && candidate && (sha === base || sha === candidate));
const headingLevel = sha === base ? 1 : 2;
const { chromium } = await import(Bun.resolveSync('@playwright/test', process.cwd()));
const server = Bun.spawn(['bun', 'applications/playground/scripts/serve-static-export.ts', '--port', '54232'], {
  stdout: 'pipe',
  stderr: 'inherit',
});
try {
  const ready = await server.stdout.getReader().read();
  assert.match(new TextDecoder().decode(ready.value), /serve-static-export.*54232/);
  const browser = await chromium.launch();
  try {
    const captures: string[] = [];
    const geometry: Record<string, unknown> = {};
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const width of [320, 375, 1280, 1920]) {
        const page = await browser.newPage({ colorScheme, viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
        try {
          const errors: string[] = [];
          page.on('pageerror', (error: Error) => errors.push(error.message));
          page.on('console', (message: { type(): string; text(): string }) => {
            if (message.type() === 'error') errors.push(message.text());
          });
          const response = await page.goto(`http://127.0.0.1:54232/page/article-header?theme=${colorScheme}`);
          assert.ok(response?.ok(), 'ArticleHeader documentation page did not load');
          let h1s = 0;
          const document = await response.text();
          await new HTMLRewriter().on('h1', { element() { h1s += 1; } }).transform(new Response(document)).arrayBuffer();
          assert.equal(h1s, headingLevel === 1 ? 2 : 1, 'Server-rendered document heading count');
          await page.locator('[data-component-page][data-page-hydrated]').waitFor({ state: 'attached' });
          const preview = page.getByRole('region', { name: 'Overview preview', exact: true }).locator('[data-example-preview-ready]');
          const group = preview.locator('.cinder-article-header');
          const title = group.getByRole('heading', { name: 'Shipping a design system in a week', level: headingLevel, exact: true });
          await title.waitFor();
          assert.equal(await title.count(), 1);
          // The hydrated Overview preview is the real page entry point. Fence the viewport
          // on its stable scroll position before screenshotting the complete header.
          await group.evaluate(async (element: HTMLElement) => {
            await document.fonts.ready;
            element.scrollIntoView({ block: 'center', behavior: 'instant' });
            const bounds = () => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return [x, y, width, height, scrollY];
            };
            const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            let previous = '';
            for (;;) {
              const [x, y, width, height] = bounds();
              if (x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight) {
                element.scrollIntoView({ block: 'center', behavior: 'instant' });
              }
              await frame();
              const current = bounds();
              const [nextX, nextY, nextWidth, nextHeight] = current;
              if (
                current.join() === previous && nextX >= 0 && nextY >= 0 &&
                nextX + nextWidth <= innerWidth && nextY + nextHeight <= innerHeight
              ) return;
              previous = current.join();
            }
          });
          const rect = await group.boundingBox();
          assert.ok(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= 1000);
          const name = `${colorScheme}-${width}.png`;
          await page.screenshot({ path: join(directory, name) });
          const afterward = await group.boundingBox();
          assert.deepEqual(afterward, rect, 'Article header geometry changed during the capture');
          assert.deepEqual(errors, []);
          captures.push(name);
          geometry[name] = rect;
        } finally {
          await page.close();
        }
      }
    }
    await Bun.write(join(directory, 'receipt.json'), JSON.stringify({ sha, captures, geometry, headingLevel }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
  await server.exited;
}
