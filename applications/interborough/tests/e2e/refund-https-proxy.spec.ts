import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';
import { expect, test, type Page } from '@playwright/test';
import { startRefundProxy } from './refund-https-proxy.test-support.ts';

/** Sends a call from the page and leaves it under way; `abandon` is the page's own cancellation. */
const send = (page: Page, method: string) =>
  page.evaluate((name) => {
    const controller = new AbortController();
    Reflect.set(window, 'abandon', () => controller.abort());
    void fetch('/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: name, params: {} }),
      signal: controller.signal,
    }).catch(() => undefined);
  }, method);

for (const { title, method, end, forgiven } of [
  {
    title: 'forgives a read dropped by loading the same address again',
    method: 'bureau.reviews.list',
    end: (page: Page) => page.goto(page.url()),
    forgiven: true,
  },
  {
    title: 'forgives a read dropped by closing its page',
    method: 'bureau.deployment.get',
    end: (page: Page) => page.close(),
    forgiven: true,
  },
  {
    title: 'keeps a read its living page dropped fatal',
    method: 'bureau.reviews.list',
    // The address changes too, which is no new document.
    end: (page: Page) =>
      page.evaluate(() => {
        history.pushState(null, '', '/elsewhere');
        (Reflect.get(window, 'abandon') as () => void)();
      }),
    forgiven: false,
  },
  {
    title: 'keeps a mutation dropped by leaving its page fatal',
    method: 'bureau.reviews.resolve',
    end: (page: Page) => page.goto(page.url()),
    forgiven: false,
  },
]) {
  test(title, async ({ browser }) => {
    const directory = createTemporaryDirectory('refund-proxy-drop');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method === 'GET')
          return new Response('<!doctype html><title>Held read</title>', {
            headers: { 'content-type': 'text/html' },
          });
        entered.resolve();
        await release.promise;
        return Response.json({ result: {} });
      },
    });
    const proxy = await startRefundProxy(directory);
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { 'x-refund-fixture-host': '0' },
    });
    try {
      proxy.setTargets([upstream.url.toString()]);
      await proxy.watch(context);
      const page = await context.newPage();
      await page.goto(proxy.origin);
      await send(page, method);
      await entered.promise;
      await end(page);
      await proxy.ingressAborted;
      const failure = await proxy.drain().then(
        () => undefined,
        (error: unknown) => error,
      );
      if (forgiven) {
        expect(failure).toBeUndefined();
        expect(proxy.departed).toHaveLength(1);
      } else {
        expect(failure).toBeInstanceOf(AggregateError);
        expect(proxy.departed).toEqual([]);
      }
    } finally {
      release.resolve();
      await context.close();
      await proxy.close();
      await upstream.stop(true);
      removeTemporaryPath(directory);
    }
  });
}
