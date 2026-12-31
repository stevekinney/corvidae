/** Which `Accept` headers a page answers, and which get 406. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { createApplication } from "../../src/server/index.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

const origin = "https://example.test";
let directory: string;
let application: Awaited<ReturnType<typeof createApplication>>;

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  directory = await makeTemporaryDirectory(join(parent, "accept-"));
  await mkdir(join(directory, "routes"));
  await Bun.write(
    join(directory, "routes/+layout.svelte"),
    "<script>let { children } = $props();</script><header>Site header</header>{@render children()}",
  );
  await Bun.write(join(directory, "routes/+page.svelte"), "<h1>Home</h1>");
  application = await createApplication({
    publicOrigin: origin,
    generation: await buildProduction({
      projectDirectory: directory,
      routesDirectory: join(directory, "routes"),
      outputDirectory: join(directory, "output"),
    }),
  });
});

afterAll(async () => {
  await application?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const get = (path: string, accept: string) =>
  application.fetch(new Request(`${origin}${path}`, { headers: { accept } }));

describe("a page and the types a client accepts", () => {
  test.each([
    "text/html",
    "TEXT/HTML;charset=utf-8",
    "text/*",
    "*/*",
    // What Google's inspection tool sends.
    "*/*,application/signed-exchange;v=b3",
    "application/json, */*;q=0.1",
    "image/avif,image/webp,*/*;q=0.8",
    "*/*;q=0, text/html",
  ])("answers %s", async (accept) => {
    const response = await get("/", accept);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("text/html");
  });

  test.each([
    "application/json",
    "image/*",
    "*/*;q=0",
    "text/html;q=0, */*",
    "text/*;q=0.0, */*;q=0.5",
    "application/x-text/html",
  ])("refuses %s", async (accept) => {
    expect((await get("/", accept)).status).toBe(406);
  });

  test("renders a missing address in the layout for Google's inspection tool", async () => {
    const response = await get(
      "/missing",
      "*/*,application/signed-exchange;v=b3",
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Site header");
  });
});
