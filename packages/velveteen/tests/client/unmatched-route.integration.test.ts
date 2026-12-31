/** The 404 for an unmatched address hydrates and navigates inside the root layout. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { buildProduction } from "../../src/build/index.ts";
import { createApplication } from "../../src/server/index.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

const color = "rgb(255, 0, 0)";
const universal = JSON.stringify(
  join(import.meta.dir, "../../src/universal.ts"),
);
const sources: Record<string, string> = {
  "routes/+layout.svelte": `<script>let { data, children } = $props(); let count = $state(0);</script><header class="shell">Site header</header><button onclick={() => count++}>count {count}</button><output>{data.path}</output><nav><a href="/">home</a><a href="/missing">missing</a><a href="/moved">moved</a><a href="/refused">refused</a><a href="/unloadable">unloadable</a></nav>{@render children()}<style>.shell { color: ${color}; }</style>`,
  "routes/+layout.server.ts": `import { error, redirect } from ${universal}; export const load = ({ url }) => { if (url.pathname === "/moved") redirect(303, "/"); if (url.pathname === "/refused") error(403, "Refused"); return { path: url.pathname }; };`,
  "routes/+layout.ts": `export const load = ({ data, url }) => { if (typeof window !== "undefined" && url.pathname === "/unloadable") throw new Error("Fixture load failed"); return data; };`,
  "routes/+error.svelte": `<script>let { status } = $props();</script><p class="failure">Error page {status}</p><style>.failure { color: ${color}; }</style>`,
  "routes/+page.svelte": "<h1>Home</h1>",
};

let project: string;
let application: Awaited<ReturnType<typeof createApplication>>;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  project = await makeTemporaryDirectory(join(parent, "unmatched-browser-"));
  for (const [file, content] of Object.entries(sources)) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await Bun.write(join(project, file), content);
  }
  const generation = await buildProduction({
    projectDirectory: project,
    routesDirectory: join(project, "routes"),
    outputDirectory: join(project, "output"),
  });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 503 }),
  });
  application = await createApplication({
    publicOrigin: server.url.origin,
    generation,
  });
  server.reload({ fetch: (request) => application.fetch(request) });
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await application?.dispose();
  if (project) await rm(project, { recursive: true, force: true });
});

const styled = (page: Page, selector: string) =>
  page.waitForFunction(
    ([query, expected]) => {
      const element = document.querySelector(query!);
      return !!element && getComputedStyle(element).color === expected;
    },
    [selector, color] as const,
  );
const open = async (path: string) => {
  const page = await browser.newPage();
  const seen = { documents: 0, errors: [] as string[] };
  page.on("request", (request) => {
    if (request.resourceType() === "document") seen.documents++;
  });
  page.on("pageerror", (error) => seen.errors.push(error.message));
  await page.goto(new URL(path, server.url).href);
  // Rendered only once the client has mounted.
  await page.waitForSelector("#svelte-announcer", { state: "attached" });
  return { page, seen };
};
const shows = async (page: Page, path: string, body: string) => {
  await page.waitForFunction(
    ([expectedPath, expectedBody]) =>
      document.querySelector("output")?.textContent === expectedPath &&
      document.body.innerText.includes(expectedBody!),
    [path, body] as const,
  );
  expect(await page.locator("header").count()).toBe(1);
  expect(await page.locator("button").innerText()).toBe("count 1");
};

test("an unmatched document styles the layout and error page with scripts off", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const response = await page.goto(new URL("/missing", server.url).href);
    expect(response?.status()).toBe(404);
    await styled(page, ".shell");
    await styled(page, ".failure");
  } finally {
    await context.close();
  }
});

test("the hydrated 404 navigates away and back without remounting the layout", async () => {
  const { page, seen } = await open("/missing");
  try {
    await page.click("button");
    await shows(page, "/missing", "Error page 404");
    await page.click('a[href="/"]');
    await shows(page, "/", "Home");
    await page.goBack();
    await shows(page, "/missing", "Error page 404");
    expect(seen).toEqual({ documents: 1, errors: [] });
  } finally {
    await page.close();
  }
});

test("client navigation to an unmatched address keeps the layout and styles it", async () => {
  const { page, seen } = await open("/");
  try {
    await page.click("button");
    await page.click('a[href="/missing"]');
    await shows(page, "/missing", "Error page 404");
    await styled(page, ".failure");
    await styled(page, ".shell");
    await page.click('a[href="/moved"]');
    await shows(page, "/", "Home");
    await page.click('a[href="/refused"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes("403: Refused"),
    );
    expect(await page.locator("header").count()).toBe(0);
    expect(seen).toEqual({ documents: 1, errors: [] });
  } finally {
    await page.close();
  }
});

test("a root layout load that fails in the browser leaves the plain fallback", async () => {
  const { page, seen } = await open("/");
  try {
    await page.click('a[href="/unloadable"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes("500: Internal Error"),
    );
    expect(await page.locator("header").count()).toBe(0);
    expect(seen).toEqual({ documents: 1, errors: [] });
  } finally {
    await page.close();
  }
});
