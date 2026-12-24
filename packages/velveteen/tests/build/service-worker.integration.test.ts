/**
 * A new production build replaces the service worker a browser already runs. The registration
 * checks for updates through the HTTP cache, so only the response's own headers make it look again.
 */
import { HANG_GUARD_MILLISECONDS } from "@lostgradient/testing/hang-guard";
import { chromium } from "@playwright/test";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { createProductionAssetRoutes } from "../../src/build/serving.ts";

const directory = await mkdtemp(
  join(import.meta.dir, "../../.service-worker-browser-"),
);
await Bun.write(join(directory, "routes/+page.svelte"), "<h1>Page</h1>");

/** Builds a worker that answers with `version`, and returns its production routes. */
async function build(version: string) {
  await Bun.write(
    join(directory, "src/service-worker.ts"),
    `const scope = self as unknown as { skipWaiting(): void; clients: { claim(): Promise<void> } } & EventTarget;
scope.addEventListener("install", () => scope.skipWaiting());
scope.addEventListener("activate", (event) => (event as unknown as { waitUntil(done: Promise<void>): void }).waitUntil(scope.clients.claim()));
scope.addEventListener("message", (event) => (event as MessageEvent).ports[0]!.postMessage(${JSON.stringify(version)}));
`,
  );
  return createProductionAssetRoutes(
    await buildProduction({
      projectDirectory: directory,
      routesDirectory: join(directory, "routes"),
      outputDirectory: join(directory, "output"),
    }),
  );
}

let routes = await build("first");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const route = routes[new URL(request.url).pathname];
    return (
      route?.(request) ??
      new Response("<!doctype html><title>Application</title>", {
        headers: { "content-type": "text/html" },
      })
    );
  },
});
const browser = await chromium.launch();

afterAll(async () => {
  await browser.close();
  await server.stop(true);
  await rm(directory, { recursive: true, force: true });
});

test("a new build replaces the worker the browser runs", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(HANG_GUARD_MILLISECONDS);
  await page.goto(server.url.href);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      updateViaCache: "all",
    });
    if (!navigator.serviceWorker.controller)
      await new Promise((resolve) =>
        navigator.serviceWorker.addEventListener("controllerchange", resolve, {
          once: true,
        }),
      );
  });
  const version = () =>
    page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = ({ data }) => resolve(String(data));
          navigator.serviceWorker.controller!.postMessage("version", [
            channel.port2,
          ]);
        }),
    );
  expect(await version()).toBe("first");

  routes = await build("second");
  await page.evaluate(async () => {
    const replaced = new Promise((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", resolve, {
        once: true,
      }),
    );
    const registration = await navigator.serviceWorker.getRegistration();
    await registration!.update();
    await replaced;
  });

  expect(await version()).toBe("second");
});
