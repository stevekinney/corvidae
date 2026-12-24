import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type Browser } from "playwright";
import { buildProduction } from "../../src/build/index.ts";
import { createApplication } from "../../src/server/index.ts";

const color = "rgb(255, 0, 0)";
const styled = (name: string) =>
  `<p class="${name}">${name}</p><style>.${name} { color: ${color}; }</style>`;

const sources: Record<string, string> = {
  "routes/+layout.svelte": `<script>let { children } = $props();</script><a href="/universal">universal</a><a href="/render">render</a>{@render children()}`,
  "routes/+page.svelte": "<h1>Home</h1>",
  "routes/universal/+page.svelte": "<p>Universal</p>",
  "routes/universal/+page.ts": `import { error } from ${JSON.stringify(join(import.meta.dir, "../../src/universal.ts"))}; export const load = () => error(418, "Failed");`,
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
  await mkdir(parent, { recursive: true });
  project = await mkdtemp(join(parent, "error-styles-browser-"));
  for (const [file, content] of Object.entries(sources)) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await Bun.write(join(project, file), content);
  }
  const generation = await buildProduction({
    projectDirectory: project,
    routesDirectory: join(project, "routes"),
    outputDirectory: join(project, "output"),
  });
  application = await createApplication({ generation });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => application.fetch(request),
  });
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
  ["render", "render-error"],
] as const)
  test(`client navigation styles the error page for a ${route} failure`, async () => {
    const page = await browser.newPage();
    try {
      await page.goto(server.url.href, { waitUntil: "networkidle" });
      await page.click(`a[href="/${route}"]`);
      await page.waitForFunction(
        ([className, expected]) => {
          const element = document.querySelector(`.${className}`);
          return !!element && getComputedStyle(element).color === expected;
        },
        [name, color] as const,
      );
    } finally {
      await page.close();
    }
  });
