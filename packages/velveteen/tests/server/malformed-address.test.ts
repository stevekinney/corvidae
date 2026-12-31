/** An address that fails before routing, such as broken percent-encoding, still reaches `handle`. */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildProduction } from "../../src/build/index.ts";
import { dataMediaType } from "../../src/data/contract.ts";
import { readDataResponse } from "../../src/data/transport.ts";
import { createApplication } from "../../src/server/index.ts";
import type { ApplicationOptions } from "../../src/server/types.ts";
import { error, redirect } from "../../src/universal.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

const probe = globalThis as typeof globalThis & { malformedLoads?: string[] };

const files = {
  "src/params.ts": `export const params = {
  checked: (value) => { if (value === "boom") throw new Error("private detail"); return value; },
};`,
  "routes/+layout.svelte":
    "<script>let { children } = $props();</script><header>Site header</header>{@render children()}",
  "routes/+layout.server.ts":
    "export const load = ({ url }) => { globalThis.malformedLoads?.push(url.pathname); return {}; };",
  "routes/+page.svelte": "<h1>Home</h1>",
  "routes/item/[id=checked]/+page.svelte": "<h1>Item</h1>",
};

const origin = "https://example.test";
const malformed = "/%E0%A4%A";
let directory: string;
let generation: Awaited<ReturnType<typeof buildProduction>>;
let based: Awaited<ReturnType<typeof buildProduction>>;
const applications: Awaited<ReturnType<typeof createApplication>>[] = [];
const reported: unknown[] = [];
const seen: unknown[] = [];

beforeAll(async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  directory = await makeTemporaryDirectory(join(parent, "malformed-"));
  const build = async (name: string, basePath?: string) => {
    const project = join(directory, name);
    for (const [file, content] of Object.entries(files)) {
      await mkdir(dirname(join(project, file)), { recursive: true });
      await Bun.write(join(project, file), content);
    }
    return buildProduction({
      projectDirectory: project,
      routesDirectory: join(project, "routes"),
      outputDirectory: join(project, "output"),
      ...(basePath ? { basePath } : {}),
    });
  };
  generation = await build("root");
  based = await build("based", "/base");
});

beforeEach(() => {
  probe.malformedLoads = [];
  reported.length = 0;
  seen.length = 0;
});

afterAll(async () => {
  for (const application of applications) await application.dispose();
  delete probe.malformedLoads;
  if (directory) await rm(directory, { recursive: true, force: true });
});

type Hooks = NonNullable<ApplicationOptions["hooks"]>;

/** The hook an application writes to set a header on every response. */
const tagging: Hooks["handle"] = async ({ event, resolve }) => {
  seen.push({
    pathname: event.url.pathname,
    routeId: event.route.id,
    params: { ...event.params },
  });
  const response = await resolve();
  response.headers.set("x-hook", "yes");
  return response;
};

const application = async (
  hooks: Hooks = {},
  options: Partial<ApplicationOptions> = {},
) => {
  const created = await createApplication({
    publicOrigin: origin,
    generation,
    hooks: {
      handle: tagging,
      handleError: ({ error }) => {
        reported.push(error);
      },
      ...hooks,
    },
    ...options,
  });
  applications.push(created);
  return (path: string, init: RequestInit & { accept?: string } = {}) => {
    const { accept = "text/html", ...rest } = init;
    return created.fetch(
      new Request(`${origin}${path}`, { ...rest, headers: { accept } }),
    );
  };
};

const expectPlainFallback = async (response: Response, text: string) => {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const html = await response.text();
  expect(html).toContain(text);
  expect(html).not.toContain("Site header");
  expect(html).not.toContain("private detail");
  expect(probe.malformedLoads).toEqual([]);
};

describe("a malformed address", () => {
  test("passes through handle as a 400 with no route and no load", async () => {
    const request = await application();
    const response = await request(malformed);
    expect(response.status).toBe(400);
    expect(response.headers.get("x-hook")).toBe("yes");
    await expectPlainFallback(response, "400: Malformed URL");
    expect(seen).toEqual([{ pathname: malformed, routeId: null, params: {} }]);
    expect(reported).toEqual([]);
  });

  test("passes through handle for HEAD, JSON and client navigation", async () => {
    const request = await application();
    const head = await request(malformed, { method: "HEAD" });
    expect(head.status).toBe(400);
    expect(head.headers.get("x-hook")).toBe("yes");
    expect(await head.text()).toBe("");
    const json = await request(malformed, { accept: "application/json" });
    expect(json.status).toBe(400);
    expect(json.headers.get("x-hook")).toBe("yes");
    expect(await json.json()).toEqual({ message: "Malformed URL" });
    const data = await request(malformed, { accept: dataMediaType });
    expect(data.headers.get("x-hook")).toBe("yes");
    expect(data.headers.get("cache-control")).toBe("private, no-store");
    const { payload, done } = await readDataResponse(
      data,
      new AbortController().signal,
    );
    await done;
    expect([payload.status, payload.routeId]).toEqual([400, null]);
    expect(probe.malformedLoads).toEqual([]);
  });

  test("stays uncacheable whatever handle declares, and keeps its other headers", async () => {
    const request = await application({
      handle: ({ event, resolve }) => {
        event.setHeaders({ "Cache-Control": "public", "x-set": "yes" });
        return resolve();
      },
    });
    const response = await request(malformed);
    expect(response.status).toBe(400);
    expect(response.headers.get("x-set")).toBe("yes");
    await expectPlainFallback(response, "400: Malformed URL");
    // An address that routes keeps what the hook declared.
    const page = await request("/");
    expect(page.headers.get("cache-control")).toBe("public");
  });

  test("gets the plain fallback when handle throws", async () => {
    const failure = new Error("private detail");
    const request = await application({
      handle: () => {
        throw failure;
      },
    });
    const response = await request(malformed);
    expect(response.status).toBe(500);
    await expectPlainFallback(response, "500: Internal Error");
    expect(reported).toEqual([failure]);
  });

  test("sends a response handle returns without resolving, and runs no load", async () => {
    const request = await application({
      handle: () => new Response("Held", { status: 418 }),
    });
    const response = await request(malformed);
    expect(response.status).toBe(418);
    expect(await response.text()).toBe("Held");
    expect(probe.malformedLoads).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("is still a 400 when handle resolves a copy of the event", async () => {
    const request = await application({
      handle: ({ event, resolve }) => resolve({ ...event }),
    });
    const response = await request(malformed);
    expect(response.status).toBe(400);
    await expectPlainFallback(response, "400: Malformed URL");
  });

  test("never reaches a mount through a copy of the event", async () => {
    let mounted = 0;
    const request = await application(
      { handle: ({ event, resolve }) => resolve({ ...event }) },
      {
        mounts: {
          "/service": () => () => {
            mounted++;
            return new Response("mounted");
          },
        },
      },
    );
    const response = await request(`/service${malformed}`);
    expect(response.status).toBe(400);
    expect(mounted).toBe(0);
  });

  test("routes an event that handle gave another address", async () => {
    const request = await application({
      handle: ({ event, resolve }) =>
        resolve({ ...event, url: new URL("/", event.url) }),
    });
    const response = await request(malformed);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<h1>Home</h1>");
  });

  test("passes through handle under a base path", async () => {
    const request = await application({}, { generation: based });
    const response = await request(`/base${malformed}`);
    expect(response.status).toBe(400);
    expect(response.headers.get("x-hook")).toBe("yes");
    await expectPlainFallback(response, "400: Malformed URL");
  });

  test("never reaches a mount", async () => {
    let mounted = 0;
    const request = await application(
      {},
      {
        mounts: {
          "/service": () => () => {
            mounted++;
            return new Response("mounted");
          },
        },
      },
    );
    const response = await request(`/service${malformed}`);
    expect(response.status).toBe(400);
    expect(response.headers.get("x-hook")).toBe("yes");
    expect(mounted).toBe(0);
  });
});

describe("an address that fails before routing for another reason", () => {
  const failure = new Error("private detail");
  for (const [name, path, reroute] of [
    [
      "reroute throws",
      "/",
      () => {
        throw failure;
      },
    ],
    ["reroute leaves the origin", "/", () => "https://elsewhere.test/"],
    ["a parameter matcher throws", "/item/boom", undefined],
  ] as const) {
    const hooks: Hooks = reroute ? { reroute } : {};

    test(`passes through handle when ${name}`, async () => {
      const request = await application(hooks);
      const response = await request(path);
      expect(response.status).toBe(500);
      expect(response.headers.get("x-hook")).toBe("yes");
      await expectPlainFallback(response, "500: Internal Error");
      expect(reported.length).toBe(1);
    });

    test(`still reports it when handle answers by itself and ${name}`, async () => {
      const request = await application({
        ...hooks,
        handle: () => new Response("Held"),
      });
      expect(await (await request(path)).text()).toBe("Held");
      expect(reported.length).toBe(1);
    });
  }

  test("passes an error() reroute throws through handle", async () => {
    const request = await application({
      reroute: () => error(403, "Closed"),
    });
    const response = await request("/");
    expect(response.status).toBe(403);
    expect(response.headers.get("x-hook")).toBe("yes");
    await expectPlainFallback(response, "403: Closed");
    expect(reported).toEqual([]);
  });

  test("passes a redirect reroute throws through handle", async () => {
    const request = await application({
      reroute: () => redirect(303, "/login"),
    });
    const response = await request("/");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${origin}/login`);
    expect(response.headers.get("x-hook")).toBe("yes");
    expect(reported).toEqual([]);
  });
});
