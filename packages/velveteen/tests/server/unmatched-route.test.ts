/** An address no route matches renders inside the root layout, with the root layout's loads. */
import { throwingRejectionOf } from "@lostgradient/testing/promise-outcome";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { dataMediaType } from "../../src/data/contract.ts";
import { readDataResponse } from "../../src/data/transport.ts";
import { prerender } from "../../src/prerender/index.ts";
import { createApplication } from "../../src/server/index.ts";

type Run = { path: string; routeId: string | null; params: number };
const probe = globalThis as typeof globalThis & { unmatchedRuns?: Run[] };

const universal = JSON.stringify(
  join(import.meta.dir, "../../src/universal.ts"),
);
const layout =
  '<script>let { data, children } = $props(); const check = () => { if (data.mode === "layout-render") throw new Error("Layout render failed"); }; check();</script><header>Site header for {data.user}, {data.theme}</header>{@render children()}';
const errorPage =
  '<script>let { status, error, data } = $props(); const check = () => { if (data.mode === "error-render") throw new Error("Error page render failed"); }; check();</script><p>Error page {status} {error.message} for {data.user}</p>';
const serverLoad = `import { error, redirect } from ${universal};
import { getRequestEvent } from "@lostgradient/velveteen/server";
export const load = ({ url, route, params, setHeaders }) => {
  globalThis.unmatchedRuns?.push({ path: url.pathname, routeId: route.id, params: Object.keys(params).length });
  const mode = url.searchParams.get("mode");
  if (mode === "error") error(401, "Sign in first");
  if (mode === "throw") throw new Error("private detail");
  if (mode === "redirect") redirect(303, "/login");
  if (mode === "request-event") getRequestEvent().setHeaders({ "cache-control": "public, max-age=3600" });
  if (mode === "headers") setHeaders({ "Cache-Control": "public, max-age=3600", "x-layout": "yes" });
  return { user: "Ada", mode };
};`;
const universalLoad = `export const load = ({ data, url }) => {
  if (url.searchParams.get("mode") === "universal-throw") throw new Error("private detail");
  return { ...data, theme: "dark" };
};`;

const projects = {
  complete: {
    "routes/+layout.svelte": layout,
    "routes/+layout.server.ts": serverLoad,
    "routes/+layout.ts": universalLoad,
    "routes/+error.svelte": errorPage,
    "routes/+page.svelte": "<h1>Home</h1>",
  },
  withoutErrorPage: {
    "routes/+layout.svelte": layout,
    "routes/+layout.server.ts": serverLoad,
    "routes/+page.svelte": "<h1>Home</h1>",
  },
  withoutLayout: {
    "routes/+error.svelte":
      "<script>let { status } = $props();</script><p>Error page {status}</p>",
    "routes/+page.svelte": "<h1>Home</h1>",
  },
  withRootEndpoint: {
    "routes/+layout.svelte": layout,
    "routes/+layout.server.ts": serverLoad,
    "routes/+error.svelte": errorPage,
    "routes/+server.ts":
      "export const ssr = false; export const csr = false; export const GET = () => new Response();",
  },
  loadWithoutLayoutComponent: {
    "routes/+layout.server.ts": serverLoad,
    "routes/+layout.ts":
      "export const csr = false; export const load = ({ data }) => data;",
    "routes/+error.svelte": errorPage,
    "routes/+page.svelte": "<h1>Home</h1>",
  },
};
type Name = keyof typeof projects;
type Application = Awaited<ReturnType<typeof createApplication>>;

const origin = "https://example.test";
let directory: string;
const applications = new Map<string, Application>();
const generations = new Map<
  string,
  Awaited<ReturnType<typeof buildProduction>>
>();
const failures: unknown[] = [];

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  directory = await mkdtemp(join(parent, "unmatched-"));
  const build = async (name: Name, key: string, basePath?: string) => {
    const project = join(directory, key);
    for (const [file, content] of Object.entries(projects[name])) {
      await mkdir(dirname(join(project, file)), { recursive: true });
      await Bun.write(join(project, file), content);
    }
    const generation = await buildProduction({
      projectDirectory: project,
      routesDirectory: join(project, "routes"),
      outputDirectory: join(project, "output"),
      ...(basePath ? { basePath } : {}),
    });
    generations.set(key, generation);
    applications.set(
      key,
      await createApplication({
        publicOrigin: origin,
        generation,
        hooks: {
          handleError: ({ error }) => {
            failures.push(error);
            return undefined;
          },
        },
      }),
    );
  };
  for (const name of Object.keys(projects) as Name[]) await build(name, name);
  await build("complete", "based", "/base");
});

beforeEach(() => {
  probe.unmatchedRuns = [];
  failures.length = 0;
});

afterAll(async () => {
  for (const application of applications.values()) await application.dispose();
  delete probe.unmatchedRuns;
  if (directory) await rm(directory, { recursive: true, force: true });
});

const request = (
  path: string,
  init: RequestInit & { accept?: string; application?: string } = {},
) => {
  const {
    accept = "text/html",
    application = "complete",
    headers,
    ...rest
  } = init;
  return applications.get(application)!.fetch(
    new Request(`${origin}${path}`, {
      ...rest,
      headers: { accept, ...(headers as Record<string, string>) },
    }),
  );
};
/** The server-rendered markup, without the payload script or Svelte's hydration comments. */
const markup = async (response: Response) =>
  (await response.text())
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
const payloadOf = async (path: string) => {
  const response = await request(path, { accept: dataMediaType });
  const { payload, done } = await readDataResponse(
    response,
    new AbortController().signal,
  );
  await done;
  return payload;
};
const runs = () => probe.unmatchedRuns!.length;

describe("an address no route matches", () => {
  test("renders the root error page inside the root layout with its loads", async () => {
    const response = await request("/no-such-page");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const html = await markup(response);
    expect(html).toContain(
      "<header>Site header for Ada, dark</header><p>Error page 404 Not Found for Ada</p>",
    );
    expect(probe.unmatchedRuns).toEqual([
      { path: "/no-such-page", routeId: null, params: 0 },
    ]);
  });

  test("sends client navigation the root layout's data", async () => {
    const payload = await payloadOf("/no-such-page");
    expect(payload.status).toBe(404);
    expect(payload.routeId).toBeNull();
    expect(payload.nodes.map((node) => [node.role, node.data])).toEqual([
      ["layout", { user: "Ada", mode: null }],
    ]);
    expect(payload.branch.map((node) => node.role)).toEqual([
      "layout",
      "error",
    ]);
  });

  for (const [mode, status, message] of [
    ["error", 401, "Sign in first"],
    ["throw", 500, "Internal Error"],
    ["universal-throw", 500, "Internal Error"],
    ["layout-render", 500, "Internal Error"],
    ["error-render", 500, "Internal Error"],
  ] as const)
    test(`answers with the plain fallback when ${mode} fails`, async () => {
      const response = await request(`/no-such-page?mode=${mode}`);
      expect(response.status).toBe(status);
      const html = await markup(response);
      expect(html).toContain(`${status}: ${message}`);
      expect(html).not.toContain("Site header");
      expect(html).not.toContain("private detail");
      expect(runs()).toBe(1);
      expect(failures.length).toBe(mode === "error" ? 0 : 1);
    });

  test("follows a redirect the root layout's load throws", async () => {
    const response = await request("/no-such-page?mode=redirect");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${origin}/login`);
    const payload = await payloadOf("/no-such-page?mode=redirect");
    expect(payload.redirect).toBe(`${origin}/login`);
  });

  test("stays uncacheable whatever the root layout's load declares", async () => {
    const response = await request("/no-such-page?mode=headers");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-layout")).toBe("yes");
    const context = await request("/no-such-page?mode=request-event");
    expect(context.headers.get("cache-control")).toBe("private, no-store");
    const page = await request("/?mode=headers");
    expect(page.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  test("answers HEAD with the document's status and headers and no body", async () => {
    const response = await request("/no-such-page", { method: "HEAD" });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toStartWith("text/html");
    expect(await response.text()).toBe("");
    expect(runs()).toBe(1);
  });

  test("renders for a client that names no accepted type", async () => {
    const response = await request("/no-such-page", { accept: "*/*" });
    expect(await markup(response)).toContain("Site header");
    expect(runs()).toBe(1);
  });

  test("runs no load for a request that wants no page", async () => {
    const json = await request("/no-such.json", { accept: "application/json" });
    expect(json.status).toBe(406);
    const image = await request("/missing.png", {
      accept: "image/*,*/*;q=0.8",
    });
    expect(image.status).toBe(406);
    for (const response of [
      await request("/missing.js", {
        accept: "*/*",
        headers: { "sec-fetch-dest": "script" },
      }),
      await request("/_assets/stale.js", { accept: "*/*" }),
      await request("/no-such-page", {
        method: "POST",
        headers: { origin },
        body: "a=1",
      }),
      await request("/no-such-page", { method: "OPTIONS", accept: "*/*" }),
    ]) {
      expect(response.status).toBe(404);
      expect(await markup(response)).not.toContain("Site header");
    }
    expect(runs()).toBe(0);
  });

  test("renders the default error text inside the layout without a root error page", async () => {
    const response = await request("/no-such-page", {
      application: "withoutErrorPage",
    });
    expect(response.status).toBe(404);
    expect(await markup(response)).toMatch(
      /<header>Site header for Ada, <\/header><h1 data-velveteen-error(="")?>404: Not Found<\/h1>/,
    );
  });

  test("renders the root error page alone without a root layout", async () => {
    const response = await request("/no-such-page", {
      application: "withoutLayout",
    });
    expect(response.status).toBe(404);
    expect(await markup(response)).toContain("<p>Error page 404</p>");
  });

  test("runs a root load that has no layout component, and keeps the layout's csr", async () => {
    const response = await request("/no-such-page", {
      application: "loadWithoutLayoutComponent",
    });
    expect(response.status).toBe(404);
    const html = await response.text();
    expect(html).toContain("Error page 404 Not Found for Ada");
    expect(html).not.toContain("<script");
    expect(runs()).toBe(1);
  });

  test("takes no options from an endpoint beside the root layout", async () => {
    const response = await request("/no-such-page", {
      application: "withRootEndpoint",
    });
    expect(response.status).toBe(404);
    const html = await response.text();
    expect(html).toContain("Error page 404 Not Found for Ada");
    expect(html).toContain("<script");
  });

  test("is never published by prerendering", async () => {
    const output = join(directory, "static");
    expect(
      await throwingRejectionOf(
        prerender({
          generation: generations.get("complete")!,
          outputDirectory: output,
          entries: ["/no-such-page"],
        }),
      ),
    ).toThrow("does not match a route");
    expect(await Bun.file(join(output, "current.json")).exists()).toBe(false);
    expect(runs()).toBe(0);
  });

  test("works under a base path, and only there", async () => {
    const response = await request("/base/no-such-page", {
      application: "based",
    });
    expect(response.status).toBe(404);
    expect(await markup(response)).toContain("Site header for Ada");
    expect(runs()).toBe(1);
    const outside = await request("/no-such-page", { application: "based" });
    expect(outside.status).toBe(404);
    expect(await outside.text()).toBe("Not Found");
    expect(runs()).toBe(1);
  });
});
