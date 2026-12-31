import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { routeStylesheets } from "../../src/build/stylesheets.ts";
import { dataMediaType } from "../../src/data/contract.ts";
import { createErrorPayload } from "../../src/data/errors.ts";
import { readDataResponse } from "../../src/data/transport.ts";
import { buildRouteManifest } from "../../src/routing/index.ts";
import { createApplication } from "../../src/server/index.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

/** A component whose one rule names it, so a linked sheet says which components it came from. */
const styled = (name: string, script = "", children = false) =>
  `<script>${script}${children ? "let { children } = $props();" : ""}</script><div class="${name}">${name}${children ? "{@render children()}" : ""}</div><style>.${name} { color: red; }</style>`;
const failing = (status: number) =>
  `import { error } from ${JSON.stringify(join(import.meta.dir, "../../src/universal.ts"))}; export const load = () => error(${status}, "Failed");`;

const sources: Record<string, string> = {
  "routes/+layout.svelte": styled("root-layout", "", true),
  // Only the error component uses the shared sheet, which must still come first.
  "routes/+error.svelte": styled("root-error", 'import "./shared.css";'),
  "routes/shared.css": ".shared-rule { display: block }",
  "routes/+page.svelte": styled("home-page"),
  "routes/place/+page.svelte": styled("place-page"),
  "routes/place/+page.server.ts": failing(404),
  "routes/section/+layout.svelte": styled("section-layout", "", true),
  "routes/section/+error.svelte": styled("section-error"),
  "routes/section/page/+page.svelte": styled("section-page"),
  "routes/section/page/+page.server.ts": failing(403),
  "routes/section/page/+error.svelte": styled("nested-error"),
  "routes/section/inner/+layout.svelte": styled("inner-layout", "", true),
  "routes/section/inner/+layout.server.ts": failing(409),
  "routes/section/inner/+error.svelte": styled("inner-error"),
  "routes/section/inner/+page.svelte": styled("inner-page"),
  "routes/section/universal/+page.svelte": styled("universal-page"),
  "routes/section/universal/+page.ts": failing(418),
};

let project: string;
let generation: Awaited<ReturnType<typeof buildProduction>>;
let application: Awaited<ReturnType<typeof createApplication>>;

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  project = await makeTemporaryDirectory(join(parent, "error-styles-"));
  for (const [file, content] of Object.entries(sources)) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await Bun.write(join(project, file), content);
  }
  generation = await buildProduction({
    projectDirectory: project,
    routesDirectory: join(project, "routes"),
    outputDirectory: join(project, "output"),
    sharedStylesheets: ["./routes/shared.css"],
  });
  application = await createApplication({
    publicOrigin: "https://example.test",
    generation,
  });
});

afterAll(async () => {
  await application?.dispose();
  if (project) await rm(project, { recursive: true, force: true });
});

const names = [
  "shared-rule",
  "root-layout",
  "root-error",
  "home-page",
  "place-page",
  "section-layout",
  "section-error",
  "section-page",
  "nested-error",
  "inner-layout",
  "inner-error",
  "inner-page",
  "universal-page",
];

/** Which components' rules each sheet holds, in the order the sheets apply. */
const rules = async (urls: string[], from = application) => {
  const sheets = await Promise.all(
    urls.map(async (url) =>
      (await from.fetch(new Request(`https://example.test${url}`))).text(),
    ),
  );
  return sheets.flatMap((sheet) =>
    names.filter((name) => sheet.includes(`.${name}`)),
  );
};
const document = async (path: string) => {
  const response = await application.fetch(
    new Request(`https://example.test${path}`, {
      headers: { accept: "text/html" },
    }),
  );
  const html = await response.text();
  return {
    status: response.status,
    html,
    rules: await rules(
      [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(
        (match) => match[1]!,
      ),
    ),
  };
};
/** The payload client-side navigation receives. */
const data = async (path: string) => {
  const response = await application.fetch(
    new Request(`https://example.test${path}`, {
      headers: { accept: dataMediaType },
    }),
  );
  const { payload, done } = await readDataResponse(
    response,
    new AbortController().signal,
  );
  await done;
  return payload;
};

const failures = [
  {
    name: "a page load",
    path: "/place",
    status: 404,
    component: "root-error",
    expected: ["shared-rule", "root-layout", "root-error"],
  },
  {
    name: "a page load beside its own error component",
    path: "/section/page",
    status: 403,
    component: "nested-error",
    expected: ["root-layout", "section-layout", "nested-error"],
  },
  {
    name: "a layout load, which moves the boundary up",
    path: "/section/inner",
    status: 409,
    component: "section-error",
    expected: ["root-layout", "section-layout", "section-error"],
  },
  {
    name: "a universal load",
    path: "/section/universal",
    status: 418,
    component: "section-error",
    expected: ["root-layout", "section-layout", "section-error"],
  },
  {
    name: "an address no route matches",
    path: "/nowhere",
    status: 404,
    component: "root-error",
    expected: ["shared-rule", "root-layout", "root-error"],
  },
];

describe("error page stylesheets", () => {
  for (const failure of failures)
    test(`links what renders for ${failure.name}`, async () => {
      const result = await document(failure.path);
      expect(result.status).toBe(failure.status);
      expect(result.html).toContain(`class="${failure.component} `);
      expect(result.rules).toEqual(failure.expected);
    });

  test("leaves a successful page without the error component's styles", async () => {
    const result = await document("/");
    expect(result.status).toBe(200);
    expect(result.rules).toEqual(["root-layout", "home-page"]);
  });

  for (const failure of failures.filter(
    (candidate) => candidate.path !== "/section/universal",
  ))
    test(`sends client navigation the styles for ${failure.name}`, async () => {
      const payload = await data(failure.path);
      expect(payload.status).toBe(failure.status);
      expect(await rules(payload.stylesheets)).toEqual(failure.expected);
    });

  test("gives the browser the styles for a load that fails there", async () => {
    // A data response leaves universal loads to the browser, which selects the boundary itself.
    const payload = await data("/section/universal");
    expect(payload.status).toBe(200);
    const failed = createErrorPayload(
      payload,
      generation.manifest.routing,
      418,
      { message: "Failed" },
      {
        node: payload.nodes.find((node) => node.role === "page")!.node,
        role: "page",
      },
    );
    expect(await rules(failed.stylesheets)).toEqual([
      "root-layout",
      "section-layout",
      "section-error",
    ]);
  });

  test("links the same styles under a base path", async () => {
    const based = await createApplication({
      publicOrigin: "https://example.test",
      generation: await buildProduction({
        projectDirectory: project,
        routesDirectory: join(project, "routes"),
        outputDirectory: join(project, "output-with-base"),
        sharedStylesheets: ["./routes/shared.css"],
        basePath: "/base",
      }),
    });
    try {
      for (const failure of failures) {
        const response = await based.fetch(
          new Request(`https://example.test/base${failure.path}`, {
            headers: { accept: "text/html" },
          }),
        );
        expect(response.status).toBe(failure.status);
        const urls = [
          ...(await response.text()).matchAll(
            /<link rel="stylesheet" href="([^"]+)">/g,
          ),
        ].map((match) => match[1]!);
        expect(urls.every((url) => url.startsWith("/base/"))).toBe(true);
        expect(await rules(urls, based)).toEqual(failure.expected);
      }
    } finally {
      await based.dispose();
    }
  });

  test("leaves every route's styles to a hot-updating bundle", async () => {
    const manifest = await buildRouteManifest(join(project, "routes"));
    const { routes, unmatchedStylesheets } = routeStylesheets(
      {
        projectDirectory: project,
        stagingDirectory: project,
        manifest,
        hotUpdates: { compileCache: new Map() },
      },
      {},
      undefined,
    );
    expect(unmatchedStylesheets).toBeUndefined();
    expect(Object.values(routes)).toEqual(
      manifest.routes.map(() => ({ stylesheets: [] })),
    );
  });
});
