import assert from 'node:assert/strict';
import { join } from 'node:path';

const [output, sha] = Bun.argv.slice(2);
assert.ok(output && sha);
const { chromium } = await import(Bun.resolveSync('@playwright/test', process.cwd()));
const { default: AxeBuilder } = await import(Bun.resolveSync('@axe-core/playwright', join(process.cwd(), 'applications/playground')));
const { startStaticServer, loadStaticHostConfiguration } = await import(join(process.cwd(), 'applications/playground/scripts/static-playground-server.ts'));
const server = startStaticServer({
  directory: join(process.cwd(), 'applications/playground/build'),
  configuration: await loadStaticHostConfiguration(),
});
const baselineMediaResponse = await fetch(`${server.origin}/media/briefing.mp3`, { headers: { Range: 'bytes=0-1023' } });
const rangeProbe = {
  status: baselineMediaResponse.status,
  contentRange: baselineMediaResponse.headers.get('content-range'),
  bytes: (await baselineMediaResponse.arrayBuffer()).byteLength,
};
try {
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
        const response = await page.goto(`${server.origin}/page/${slug}`);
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
    const audioTrials = await Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        const mediaIds = new Set<string>();
        const events: unknown[] = [];
        cdp.on('Network.requestWillBeSent', event => {
          if (!event.request.url.endsWith('/media/briefing.mp3')) return;
          mediaIds.add(event.requestId);
          events.push({ request: event.requestId, range: event.request.headers.Range });
        });
        cdp.on('Network.responseReceived', event => {
          if (!mediaIds.has(event.requestId)) return;
          events.push({ response: event.requestId, status: event.response.status, fromDiskCache: event.response.fromDiskCache });
        });
        cdp.on('Network.loadingFailed', event => {
          if (mediaIds.has(event.requestId)) events.push({ failed: event.requestId, error: event.errorText, canceled: event.canceled });
        });
        await page.goto(`${server.origin}/page/audio-player`, { waitUntil: 'load' });
        await page.locator('.dx-stage__canvas [data-example-preview-ready]').first().waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const media = await page.locator('audio').evaluateAll(elements => elements.map(element => ({
          src: element.currentSrc, readyState: element.readyState, networkState: element.networkState,
          duration: element.duration, error: element.error?.code ?? null,
        })));
        const beforePlay = [...events];
        let playback: unknown;
        try {
          const player = page.locator('.cinder-audio-player').filter({
            has: page.locator('audio[src="/media/briefing.mp3"]'),
          }).first();
          const nativeAudio = player.locator('audio');
          await player.getByRole('button', { name: 'Play or pause', exact: true }).click({ timeout: 8000 });
          await page.waitForFunction((media: HTMLAudioElement) => !media.paused && media.currentTime > 0,
            await nativeAudio.elementHandle(), { timeout: 8000 });
          playback = await nativeAudio.evaluate(element => ({ currentTime: element.currentTime, duration: element.duration, error: element.error?.code ?? null }));
        } catch (error) {
          playback = { error: String(error) };
        }
        return { index, beforePlay, events, media, playback, violations: violations.map(violation => violation.id) };
      } finally {
        await context.close();
      }
    }));
    await Bun.write(join(output, 'audio-player.json'), JSON.stringify({ sha, rangeProbe, audioTrials }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  await server.stop();
}
