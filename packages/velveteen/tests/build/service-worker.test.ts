/** An application's `src/service-worker.ts` in a production generation. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { createProductionAssetRoutes } from "../../src/build/serving.ts";

const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories)
    await rm(directory, { recursive: true, force: true });
});

async function application(files: Record<string, string>, basePath?: string) {
  const directory = await mkdtemp(
    join(import.meta.dir, "../../.service-worker-"),
  );
  directories.push(directory);
  const all = { "routes/+page.svelte": "<h1>Page</h1>", ...files };
  for (const [path, contents] of Object.entries(all))
    await Bun.write(join(directory, path), contents);
  const generation = await buildProduction({
    projectDirectory: directory,
    routesDirectory: join(directory, "routes"),
    outputDirectory: join(directory, "output"),
    ...(files["static/_headers"] !== undefined
      ? { staticDirectory: join(directory, "static") }
      : {}),
    ...(basePath ? { basePath } : {}),
  });
  const asset = (url: string) =>
    generation.manifest.assets.find((candidate) => candidate.url === url);
  const text = (url: string) =>
    Bun.file(join(generation.directory, asset(url)!.file)).text();
  return { generation, asset, text };
}

const worker = (label: string) => `import { label } from "./label";
declare const self: EventTarget;
export type Label = string;
self.addEventListener("install", () => console.log(label, ${JSON.stringify(label)}));
`;

describe("an application's service worker", () => {
  test("is one script at /service-worker.js, revalidated on every request", async () => {
    const built = await application({
      "src/service-worker.ts": worker("first"),
      "src/label.ts": `export const label: string = "from a module";`,
    });
    const source = await built.text("/service-worker.js");

    expect(source).toContain("from a module");
    expect(source).not.toMatch(/^\s*(?:import|export)\b/m);
    expect(await built.text("/_headers")).toBe(
      "/service-worker.js\n  ! Cache-Control\n  Cache-Control: no-cache\n",
    );
    const routes = createProductionAssetRoutes(built.generation);
    const response = await routes["/service-worker.js"]!(
      new Request("https://application.example.test/service-worker.js"),
    );
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("content-type")).toContain("javascript");
  });

  test("keeps the application's own header rules, under a base path", async () => {
    const built = await application(
      {
        "src/service-worker.ts": `console.log("worker");`,
        "static/_headers": "/*\n  Cache-Control: max-age=600\n",
      },
      "/app",
    );

    expect(built.asset("/app/service-worker.js")).toBeDefined();
    expect(await built.text("/_headers")).toBe(
      "/*\n  Cache-Control: max-age=600\n\n/app/service-worker.js\n  ! Cache-Control\n  Cache-Control: no-cache\n",
    );
  });

  test("refuses a rule of the application's own for the same address", async () => {
    await expect(
      application({
        "src/service-worker.ts": `console.log("worker");`,
        "static/_headers": "/service-worker.js\n  Cache-Control: immutable\n",
      }),
    ).rejects.toThrow("must leave /service-worker.js to the build");
  });

  test("is absent without a source", async () => {
    const built = await application({});

    expect(built.asset("/service-worker.js")).toBeUndefined();
    expect(built.asset("/_headers")).toBeUndefined();
  });
});
