import assert from 'node:assert/strict';
import { join } from 'node:path';

const [output, sha] = Bun.argv.slice(2);
assert.ok(output && sha);
const { chromium } = await import(Bun.resolveSync('@playwright/test', process.cwd()));
const { default: AxeBuilder } = await import(Bun.resolveSync('@axe-core/playwright', join(process.cwd(), 'applications/playground')));
const port = '54232';
const server = Bun.spawn(['bun', 'applications/playground/scripts/serve-static-export.ts', '--port', port], { stdout: 'pipe', stderr: 'inherit' });
try {
  const ready = await server.stdout.getReader().read();
  assert.match(new TextDecoder().decode(ready.value), /serve-static-export/);
  const browser = await chromium.launch();
  try {
    for (const slug of ['copyable-value', 'guidance-region', 'markdown-field']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error: Error) => errors.push(error.stack ?? error.message));
      page.on('console', (event: { type(): string; text(): string }) => {
        if (event.type() === 'error' || event.type() === 'warning') errors.push(`${event.type()}: ${event.text()}`);
      });
      page.on('requestfailed', (request: { url(): string; failure(): { errorText: string } | null }) => errors.push(`request failed ${request.url()} ${request.failure()?.errorText}`));
      page.on('response', (response: { status(): number; url(): string }) => {
        if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
      });
      try {
        const response = await page.goto(`http://127.0.0.1:${port}/page/${slug}`);
        const readySelector = '[data-component-page][data-page-hydrated]';
        let readiness: string | null = null;
        try {
          await page.locator(readySelector).waitFor({ state: 'attached', timeout: 8000 });
        } catch (error) {
          readiness = String(error);
        }
        await Bun.write(join(output, `${slug}-page.json`), JSON.stringify({ sha, slug, status: response?.status(), readiness, errors }, null, 2));
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const targets = violations.map(({ id, nodes }: { id: string; nodes: Array<{ html: string; target: unknown; failureSummary?: string }> }) => ({ id, nodes: nodes.map(({ html, target, failureSummary }) => ({ html, target, failureSummary })) }));
        await Bun.write(join(output, `${slug}.json`), JSON.stringify({ sha, slug, status: response?.status(), readiness, errors, targets }, null, 2));
        await page.screenshot({ path: join(output, `${slug}.png`) });
        await Bun.write(join(output, `${slug}.html`), await page.content());
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
  await server.exited;
}
