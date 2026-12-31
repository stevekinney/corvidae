import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type Browser } from "playwright";
import { buildProduction } from "../../src/build/index.ts";
import { createApplication } from "../../src/server/index.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

const color = "rgb(255, 0, 0)";
const styled = (name: string) =>
  `<p class="${name}">${name}</p><style>.${name} { color: ${color}; }</style>`;

const failing = `import { error } from ${JSON.stringify(join(import.meta.dir, "../../src/universal.ts"))}; export const load = () => error(418, "Failed");`;

const sources: Record<string, string> = {
  "routes/+layout.svelte": `<script>let { children } = $props();</script><a href="/universal">universal</a><a href="/server">server</a><a href="/render">render</a><a href="/nowhere">nowhere</a>{@render children()}`,
  "routes/+page.svelte": "<h1>Home</h1>",
  "routes/+error.svelte": styled("root-error"),
  "routes/server/+page.svelte": "<p>Server</p>",
  "routes/server/+page.server.ts": failing,
  "routes/server/+error.svelte": styled("server-error"),
  "routes/universal/+page.svelte": "<p>Universal</p>",
  "routes/universal/+page.ts": failing,
  "routes/universal/+error.svelte": styled("universal-error"),
  "routes/render/+page.svelte": `<script>if (typeof window !== "undefined") throw new Error("Fixture render failed");</script>`,
  "routes/render/+error.svelte": styled("render-error"),
};

let project: string;
let application: Awaited<ReturnType<typeof createApplication>>;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  project = await makeTemporaryDirectory(join(parent, "error-styles-browser-"));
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

for (const [route, name] of [
  ["universal", "universal-error"],
  ["server", "server-error"],
  ["nowhere", "root-error"],
  ["render", "render-error"],
] as const)
  test(`client navigation styles the error page for the ${route} link`, async () => {
    const page = await browser.newPage();
    let documents = 0;
    page.on("request", (request) => {
      if (request.resourceType() === "document") documents++;
    });
    try {
      await page.goto(server.url.href);
      // Rendered only once the client has mounted. An earlier click would load a document, which
      // the server styles without any client code.
      await page.waitForSelector("#svelte-announcer", { state: "attached" });
      await page.click(`a[href="/${route}"]`);
      await page.waitForFunction(
        ([className, expected]) => {
          const element = document.querySelector(`.${className}`);
          return !!element && getComputedStyle(element).color === expected;
        },
        [name, color] as const,
      );
      expect(documents).toBe(1);
    } finally {
      await page.close();
    }
  });
