import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { Component } from "svelte";
import type { ProductionGeneration } from "../../src/build/manifest-types.ts";
import type { RootProps } from "../../src/data/contract.ts";
import type {
  ApplicationOptions,
  BackgroundContext,
  MountStart,
  ServerRegistry,
} from "../../src/server/types.ts";
import { createApplication, getRequestEvent } from "../../src/server/index.ts";
import { defineRemote } from "../../src/remote/server.ts";
import { encodeRemote, remoteContentType } from "../../src/remote/protocol.ts";
import { throwingRejectionOf } from "@lostgradient/testing/promise-outcome";
import { quietFor, waitUntil } from "@lostgradient/testing/wait-until";
import { connect } from "node:net";

// These cases throw on purpose, which an application without handleError logs.
let logged: { mockRestore(): void };
beforeAll(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => logged.mockRestore());

const component = {} as Component<Record<string, unknown>>;
const manifest = {
  version: 1 as const,
  nodes: [
    {
      id: "/",
      directory: "",
      parentId: null,
      params: [],
      page: { component: "routes/+page.svelte" },
      layout: { component: "routes/+layout.svelte" },
    },
  ],
  routes: [
    {
      id: "/",
      pattern: "^/$",
      params: [],
      node: 0,
      leaf: 0,
      ancestors: [0],
      layouts: [0],
      errors: [null],
    },
  ],
};
const generation = (basePath = ""): ProductionGeneration => ({
  directory: "/tmp/velveteen-security-generation",
  manifest: {
    version: 1,
    basePath,
    routing: manifest,
    client: {
      file: "browser/client.js",
      url: "/client.js",
      stylesheets: [],
      nodes: {},
    },
    server: { file: "server/server.js", nodes: {} },
    routes: { "/": { stylesheets: [] } },
    assets: [],
    outputs: [],
  },
});
const registry = (
  node: ServerRegistry["nodes"][number] = {},
): ServerRegistry => ({
  manifest,
  nodes: [
    {
      layout: async () => ({ default: component }),
      page: async () => ({ default: component }),
      ...node,
    },
  ],
  Root: component as Component<RootProps>,
  render: () => ({ body: "<p>ok</p>", head: "" }),
});
const options = (
  hooks: ApplicationOptions["hooks"],
  node?: ServerRegistry["nodes"][number],
): ApplicationOptions => ({
  publicOrigin: "https://app.test",
  generation: generation(),
  registry: registry(node),
  hooks,
});

test("isolates locals and request context across overlapping awaited requests", async () => {
  const seen: string[] = [];
  const app = await createApplication(
    options({
      handle: async ({ event }) => {
        const id = event.request.headers.get("x-request")!;
        event.locals.id = id;
        await new Promise((resolve) => setTimeout(resolve, id === "a" ? 5 : 0));
        expect(getRequestEvent()).toBe(event);
        seen.push(String(event.locals.id));
        return new Response(id);
      },
    }),
  );
  await Promise.all([
    app.fetch(
      new Request("https://app.test/", { headers: { "x-request": "a" } }),
    ),
    app.fetch(
      new Request("https://app.test/", { headers: { "x-request": "b" } }),
    ),
  ]);
  expect(seen.sort()).toEqual(["a", "b"]);
});

test("runs init once and rejects request context outside a request", async () => {
  let initialized = 0;
  const app = await createApplication(
    options({
      init: () => {
        initialized++;
      },
      handle: async () => new Response("ok"),
    }),
  );
  await app.fetch(new Request("https://app.test/"));
  await app.fetch(new Request("https://app.test/"));
  expect(initialized).toBe(1);
  expect(() => getRequestEvent()).toThrow("outside a request");
});

test("applies secure cookie defaults and propagates multiple Set-Cookie values", async () => {
  const app = await createApplication(
    options({
      handle: async ({ event }) => {
        event.cookies.set("session", "yes", { path: "/account" });
        event.cookies.set("theme", "dark", { path: "/" });
        event.cookies.delete("old", { path: "/" });
        return new Response("ok");
      },
    }),
  );
  const response = await app.fetch(new Request("https://app.test/"));
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(3);
  expect(cookies.join("\n")).toContain("session=yes");
  expect(cookies.join("\n")).toContain("Path=/account");
  expect(cookies.join("\n")).toContain("HttpOnly");
  expect(cookies.join("\n")).toContain("Secure");
  expect(cookies.join("\n")).toContain("old=;");
  expect(cookies.join("\n")).toContain("Max-Age=0");
});

test("preserves internal method, body, headers and credential boundaries", async () => {
  const observations: Array<{
    url: string;
    method: string;
    body: string;
    cookie: string | null;
    authorization: string | null;
  }> = [];
  const app = await createApplication(
    options({
      handleFetch: async ({ request }) => {
        observations.push({
          url: request.url,
          method: request.method,
          body: await request.text(),
          cookie: request.headers.get("cookie"),
          authorization: request.headers.get("authorization"),
        });
        return new Response("captured");
      },
      handle: async ({ event }) => {
        await event.fetch("https://app.test/echo", {
          method: "POST",
          headers: { "x-test": "yes" },
          body: "bytes",
        });
        await event.fetch("https://app.test/omit", {
          method: "POST",
          credentials: "omit",
          body: "no-cookie",
        });
        await event.fetch("https://external.test/remote", {
          headers: { authorization: "explicit" },
        });
        return new Response("ok");
      },
    }),
  );
  await app.fetch(
    new Request("https://app.test/", {
      headers: { cookie: "ambient=1", authorization: "ambient-token" },
    }),
  );
  expect(observations[0]).toMatchObject({
    method: "POST",
    body: "bytes",
    cookie: "ambient=1",
    authorization: "ambient-token",
  });
  expect(observations[1]).toMatchObject({
    method: "POST",
    body: "no-cookie",
    cookie: null,
  });
  expect(observations[2]).toMatchObject({
    url: "https://external.test/remote",
    authorization: "explicit",
    cookie: null,
  });
});

test("aborts waiting loads and response bodies, and disposal rejects new work", async () => {
  let waitingSignal: AbortSignal | undefined;
  const app = await createApplication(
    options({
      handle: async ({ event }) => {
        waitingSignal = event.signal;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
            },
          }),
        );
      },
    }),
  );
  const response = await app.fetch(new Request("https://app.test/"));
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel("consumer canceled");
  expect(waitingSignal?.aborted).toBe(true);
  await app.dispose();
  expect((await app.fetch(new Request("https://app.test/"))).status).toBe(503);
});

test("malformed route encoding is 400 while application URI errors remain 500", async () => {
  const app = await createApplication(
    options(undefined, {
      pageServer: async () => ({
        load() {
          throw new URIError("application failure");
        },
      }),
    }),
  );
  try {
    const malformed = await app.fetch(new Request("https://app.test/%E0"));
    expect(malformed.status).toBe(400);
    await malformed.text();
    const applicationFailure = await app.fetch(
      new Request("https://app.test/"),
    );
    expect(applicationFailure.status).toBe(500);
    await applicationFailure.text();
  } finally {
    await app.dispose();
  }
});

// One public origin and one check on every write (COR-3529).

const publicOrigin = "https://app.test";
const endpointNode = {
  id: "/api",
  directory: "api",
  parentId: "/",
  params: [],
  endpoint: "routes/api/+server.ts",
};
const writableManifest = {
  version: 1 as const,
  nodes: [...manifest.nodes, endpointNode],
  routes: [
    ...manifest.routes,
    {
      id: "/api",
      pattern: "^/api/?$",
      params: [],
      node: 1,
      endpoint: "routes/api/+server.ts",
      ancestors: [0],
      layouts: [0],
      errors: [null],
    },
  ],
};
const reached = () => new Response("reached");
// The browser's projection of the manifest names an endpoint without its file.
const writableRouting = {
  ...writableManifest,
  routes: writableManifest.routes.map((route) => ({
    ...route,
    ...("endpoint" in route ? { endpoint: true as const } : {}),
  })) as ProductionGeneration["manifest"]["routing"]["routes"],
};
const writable = (
  overrides: Partial<ApplicationOptions> = {},
): ApplicationOptions => ({
  publicOrigin,
  generation: {
    ...generation(),
    manifest: { ...generation().manifest, routing: writableRouting },
  },
  registry: {
    ...registry(),
    manifest: writableRouting,
    nodes: [
      ...registry().nodes,
      {
        endpoint: async () => ({
          POST: reached,
          PUT: reached,
          PATCH: reached,
          DELETE: reached,
        }),
      },
    ],
  },
  mounts: { "/mounted": () => reached },
  remotes: {
    echo: defineRemote({
      kind: "command",
      validate: (value: unknown) => value,
      handle: (value: unknown) => value,
    }),
  },
  ...overrides,
});

type Kind =
  | "page GET"
  | "HEAD"
  | "OPTIONS"
  | "form POST"
  | "JSON POST"
  | "POST without content type"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "mount"
  | "remote function"
  | "custom method"
  | "WebSocket upgrade"
  | "upgrade without Connection"
  | "upgrade naming a version"
  | "upgrade in a list";
type Site =
  | "same-origin"
  | "same-site"
  | "cross-site"
  | "none"
  | "empty"
  | "repeated"
  | "odd case"
  | "absent";
type Origin =
  "right" | "wrong" | "null" | "empty" | "repeated" | "odd case" | "absent";
type Cookie = "present" | "empty" | "none";
type Host = "right" | "wrong" | "right with another scheme";
type Case = {
  kind: Kind;
  site: Site;
  origin: Origin;
  cookie: Cookie;
  host: Host;
};

type Shape = {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: () => string | Uint8Array<ArrayBuffer>;
};
const html = { accept: "text/html" };
const json = { "content-type": "application/json" };
const shapes: Record<Kind, Shape> = {
  "page GET": { method: "GET", path: "/", headers: html },
  HEAD: { method: "HEAD", path: "/", headers: html },
  OPTIONS: { method: "OPTIONS", path: "/api" },
  "form POST": {
    method: "POST",
    path: "/api",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: () => "a=b",
  },
  "JSON POST": {
    method: "POST",
    path: "/api",
    headers: json,
    body: () => "{}",
  },
  // Bytes, because a string body would get a content type.
  "POST without content type": {
    method: "POST",
    path: "/api",
    body: () => new TextEncoder().encode("a=b"),
  },
  PUT: { method: "PUT", path: "/api", headers: json, body: () => "{}" },
  PATCH: { method: "PATCH", path: "/api", headers: json, body: () => "{}" },
  DELETE: { method: "DELETE", path: "/api" },
  mount: { method: "POST", path: "/mounted", headers: json, body: () => "{}" },
  "remote function": {
    method: "POST",
    path: "/_remote/echo",
    headers: { "content-type": remoteContentType },
    body: () => encodeRemote({ version: 1, name: "echo", input: 1 }),
  },
  // Sent to a mount. A test cannot construct a 101, so "passes" means the handler answered.
  "WebSocket upgrade": {
    method: "GET",
    path: "/mounted",
    headers: { connection: "Upgrade", upgrade: "websocket" },
  },
  "custom method": { method: "PROPFIND", path: "/mounted" },
  "upgrade without Connection": {
    method: "GET",
    path: "/mounted",
    headers: { upgrade: "WebSocket" },
  },
  // RFC 9110 lets each entry of `Upgrade` carry a version after a slash.
  "upgrade naming a version": {
    method: "GET",
    path: "/mounted",
    headers: { upgrade: "websocket/13" },
  },
  "upgrade in a list": {
    method: "GET",
    path: "/mounted",
    headers: { upgrade: "h2c, WebSocket/13" },
  },
};
// Each header value as it is sent. A header that is present counts, whatever it holds.
const sites: Record<Site, string | undefined> = {
  "same-origin": "same-origin",
  "same-site": "same-site",
  "cross-site": "cross-site",
  none: "none",
  empty: "",
  repeated: "same-origin, same-origin",
  "odd case": "Same-Origin",
  absent: undefined,
};
const origins: Record<Origin, string | undefined> = {
  right: publicOrigin,
  wrong: "https://evil.test",
  null: "null",
  empty: "",
  repeated: `${publicOrigin}, ${publicOrigin}`,
  "odd case": "HTTPS://APP.TEST",
  absent: undefined,
};
const cookies: Record<Cookie, string | undefined> = {
  present: "session=1",
  empty: "",
  none: undefined,
};
const hosts: Record<Host, string> = {
  right: publicOrigin,
  wrong: "https://evil.test",
  "right with another scheme": "http://app.test",
};

const isWrite = (kind: Kind) => !["page GET", "HEAD", "OPTIONS"].includes(kind);
const passes = (kind: Kind) => (kind === "OPTIONS" ? 204 : 200);

/** Each combination must match exactly one row. `open` marks what the issue does not settle. */
const outcomes: {
  row: string;
  when: (value: Case) => boolean;
  status: (kind: Kind) => number;
  open?: string;
}[] = [
  {
    row: "another host, page GET",
    when: ({ kind, host }) => host === "wrong" && kind === "page GET",
    status: () => 307,
    open: "the redirect status, and the redirect winning over 403",
  },
  {
    row: "another host",
    when: ({ kind, host }) => host === "wrong" && kind !== "page GET",
    status: () => 421,
    open: "HEAD is not redirected, and 421 wins over 403",
  },
  {
    row: "a read",
    when: ({ kind, host }) => host !== "wrong" && !isWrite(kind),
    status: passes,
  },
  {
    row: "a write from this origin, as the browser says",
    when: ({ kind, host, site }) =>
      host !== "wrong" && isWrite(kind) && site === "same-origin",
    status: passes,
  },
  {
    row: "a write from anywhere else, as the browser says",
    when: ({ kind, host, site }) =>
      host !== "wrong" &&
      isWrite(kind) &&
      site !== "same-origin" &&
      site !== "absent",
    status: () => 403,
    open: "`none` and `same-site` are refused even with the right Origin",
  },
  {
    row: "no Sec-Fetch-Site, the right Origin",
    when: ({ kind, host, site, origin }) =>
      host !== "wrong" &&
      isWrite(kind) &&
      site === "absent" &&
      origin === "right",
    status: passes,
  },
  {
    row: "no Sec-Fetch-Site, another Origin",
    when: ({ kind, host, site, origin }) =>
      host !== "wrong" &&
      isWrite(kind) &&
      site === "absent" &&
      origin !== "right" &&
      origin !== "absent",
    status: () => 403,
  },
  {
    row: "neither header, a cookie",
    when: ({ kind, host, site, origin, cookie }) =>
      host !== "wrong" &&
      isWrite(kind) &&
      site === "absent" &&
      origin === "absent" &&
      cookie !== "none",
    status: () => 403,
  },
  {
    row: "neither header, no cookie",
    when: ({ kind, host, site, origin, cookie }) =>
      host !== "wrong" &&
      isWrite(kind) &&
      site === "absent" &&
      origin === "absent" &&
      cookie === "none",
    status: passes,
  },
];

function requestFor({ kind, site, origin, cookie, host }: Case) {
  const shape = shapes[kind];
  const headers = new Headers(shape.headers);
  for (const [name, value] of [
    ["sec-fetch-site", sites[site]],
    ["origin", origins[origin]],
    ["cookie", cookies[cookie]],
  ] as const)
    if (value !== undefined) headers.set(name, value);
  return new Request(`${hosts[host]}${shape.path}`, {
    method: shape.method,
    headers,
    ...(shape.body ? { body: shape.body() } : {}),
  });
}

test("answers every combination of request, headers, cookie and host", async () => {
  const cases: Case[] = [];
  for (const kind of Object.keys(shapes) as Kind[])
    for (const site of Object.keys(sites) as Site[])
      for (const origin of Object.keys(origins) as Origin[])
        for (const cookie of Object.keys(cookies) as Cookie[])
          for (const host of Object.keys(hosts) as Host[])
            cases.push({ kind, site, origin, cookie, host });
  expect(cases).toHaveLength(16 * 8 * 7 * 3 * 3);
  const app = await createApplication(writable());
  const wrong: string[] = [];
  try {
    for (const value of cases) {
      const rows = outcomes.filter((outcome) => outcome.when(value));
      expect(rows).toHaveLength(1);
      const expected = rows[0]!.status(value.kind);
      const response = await app.fetch(requestFor(value));
      await response.arrayBuffer();
      if (response.status !== expected)
        wrong.push(
          `${Object.values(value).join(" | ")}: ${response.status}, not ${expected}`,
        );
    }
  } finally {
    await app.dispose();
  }
  expect({ count: wrong.length, first: wrong.slice(0, 8) }).toEqual({
    count: 0,
    first: [],
  });
});

test("accepts exactly an HTTPS origin or an HTTP loopback origin", async () => {
  const accepted = [
    "https://app.test",
    "https://app.test:8443",
    "http://localhost",
    "http://localhost:8787",
    "http://site.localhost:8787",
    "http://127.0.0.1:8787",
    "http://[::1]:8787",
  ];
  for (const value of accepted)
    await (
      await createApplication(writable({ publicOrigin: value }))
    ).dispose();
  const refused = [
    "",
    "app.test",
    "null",
    "ftp://app.test",
    "http://app.test",
    "http://192.168.1.2:8787",
    "http://localhost.app.test",
    "https://app.test/",
    "https://app.test/path",
    "https://app.test?query",
    "https://app.test#fragment",
    "https://app.test:443",
    "http://localhost:80",
    "https://APP.test",
    "HTTPS://app.test",
    "https://user:secret@app.test",
    "http://[0:0:0:0:0:0:0:1]:8787",
    "http://127.1:8787",
    " https://app.test",
  ];
  for (const value of refused) {
    const failure = await throwingRejectionOf(
      createApplication(writable({ publicOrigin: value })),
    );
    expect(failure, value).toThrow("publicOrigin");
  }
  // A caller without types can leave it out.
  const omitted = await throwingRejectionOf(
    createApplication(
      writable({ publicOrigin: undefined as unknown as string }),
    ),
  );
  expect(omitted).toThrow("publicOrigin must be exactly");
});

test("serves a request that differs only by scheme as the public origin", async () => {
  const app = await createApplication(
    writable({
      hooks: {
        handle: ({ event }) =>
          new Response(
            `${event.url.origin} ${new URL(event.request.url).origin}`,
          ),
      },
    }),
  );
  try {
    const response = await app.fetch(new Request("http://app.test/"));
    expect(await response.text()).toBe(`${publicOrigin} ${publicOrigin}`);
  } finally {
    await app.dispose();
  }
});

test("redirects a page only to the public origin, trusting no forwarded host", async () => {
  const app = await createApplication(writable());
  try {
    for (const [from, to] of [
      ["/?next=1", `${publicOrigin}/?next=1`],
      ["//other.test/path", `${publicOrigin}//other.test/path`],
      ["/\\other.test", `${publicOrigin}//other.test`],
    ]) {
      const response = await app.fetch(
        new Request(`https://evil.test${from}`, { headers: html }),
      );
      expect(response.status).toBe(307);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("location")).toBe(to!);
    }
    const forwarded = await app.fetch(
      new Request("https://evil.test/api", {
        method: "POST",
        headers: {
          forwarded: "host=app.test;proto=https",
          "x-forwarded-host": "app.test",
          "x-forwarded-proto": "https",
        },
      }),
    );
    expect(forwarded.status).toBe(421);
  } finally {
    await app.dispose();
  }
});

test("tells a mount the public origin and its full path", async () => {
  const started: MountStart[] = [];
  const app = await createApplication(
    writable({
      generation: generation("/base"),
      registry: registry(),
      mounts: {
        "/plain": (mount) => {
          started.push(mount);
          return reached;
        },
        "/grouped": {
          rootPaths: () => ["/shared"],
          start: (mount) => {
            started.push(mount);
            return reached;
          },
        },
      },
    }),
  );
  await app.dispose();
  expect(started).toEqual([
    { publicOrigin, mountPath: "/base/plain" },
    { publicOrigin, mountPath: "/base/grouped" },
  ]);
});

test("gives background work to the host's waitUntil, from events and mounts", async () => {
  const kept: Promise<unknown>[] = [];
  const context = {
    waitUntil: (work: Promise<unknown>) => void kept.push(work),
  };
  const app = await createApplication(
    writable({
      mounts: {
        "/mounted": () => (_request, arrival) => {
          arrival!.waitUntil(Promise.resolve("mount"));
          return reached();
        },
      },
      hooks: {
        handle: ({ event, resolve }) => {
          event.waitUntil(Promise.resolve("event"));
          return resolve();
        },
      },
    }),
  );
  try {
    const response = await app.fetch(
      new Request(`${publicOrigin}/mounted`),
      context,
    );
    expect(response.status).toBe(200);
    await response.text();
    // The host is given the caught work, so a rejection never reaches it.
    expect(await Promise.all(kept)).toEqual([undefined, undefined]);
  } finally {
    await app.dispose();
  }
});

test("finishes background work after the response, and reports its rejection", async () => {
  const gate = Promise.withResolvers<void>();
  const reported: unknown[] = [];
  let finished = false;
  const failure = new Error("background failure");
  const app = await createApplication(
    writable({
      hooks: {
        handle: ({ event }) => {
          event.waitUntil(
            gate.promise.then(() => {
              finished = true;
              throw failure;
            }),
          );
          return new Response("sent");
        },
        handleError: ({ error }) => void reported.push(error),
      },
    }),
  );
  try {
    const response = await app.fetch(new Request(`${publicOrigin}/`));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("sent");
    expect(finished).toBe(false);
    gate.resolve();
    await waitUntil(() => reported.length === 1);
    expect(finished).toBe(true);
    expect(reported).toEqual([failure]);
  } finally {
    await app.dispose();
  }
});

/** Send one request as bytes, for what a `Request` cannot express, and read the status line. */
async function sendRaw(port: number, request: string): Promise<string> {
  const answered = Promise.withResolvers<string>();
  let received = "";
  const socket = connect(port, "127.0.0.1", () => socket.write(request));
  socket.on("data", (chunk) => {
    received += String(chunk);
    if (!received.includes("\r\n")) return;
    socket.destroy();
    answered.resolve(received.split("\r\n")[0]!);
  });
  socket.on("error", answered.reject);
  return answered.promise;
}

test("answers 421 with no Host, and accepts a default port written out", async () => {
  const app = await createApplication(writable());
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => app.fetch(request),
  });
  try {
    expect(await sendRaw(server.port!, "GET / HTTP/1.0\r\n\r\n")).toContain(
      "421",
    );
    expect(
      await sendRaw(
        server.port!,
        "GET / HTTP/1.1\r\nHost: app.test:443\r\nConnection: close\r\n\r\n",
      ),
    ).toContain("200");
  } finally {
    await server.stop(true);
    await app.dispose();
  }
});

test("ignores a second argument with no waitUntil, as Bun.serve passes", async () => {
  const app = await createApplication(
    writable({
      hooks: {
        handle: ({ event, resolve }) => {
          event.waitUntil(Promise.resolve());
          return resolve();
        },
      },
    }),
  );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, self) =>
      app.fetch(
        new Request(`${publicOrigin}/api`, request),
        self as unknown as BackgroundContext,
      ),
  });
  try {
    const response = await fetch(server.url, { method: "POST", body: "a" });
    expect(await response.text()).toBe("reached");
  } finally {
    await server.stop(true);
    await app.dispose();
  }
});

test("lets the application's own event.fetch carry the page's headers", async () => {
  const app = await createApplication(
    writable({
      hooks: {
        handle: async ({ event, resolve }) => {
          if (event.url.pathname !== "/") return resolve();
          const headers = new Headers(event.request.headers);
          const statuses: number[] = [];
          for (const path of ["/api", "/mounted", "/_remote/echo"]) {
            headers.set("content-type", remoteContentType);
            const response = await event.fetch(path, {
              method: "POST",
              headers,
              body: encodeRemote({ version: 1, name: "echo", input: 1 }),
            });
            statuses.push(response.status);
          }
          return Response.json(statuses);
        },
      },
    }),
  );
  try {
    const response = await app.fetch(
      new Request(`${publicOrigin}/`, {
        headers: {
          "sec-fetch-site": "cross-site",
          origin: "https://evil.test",
          cookie: "session=1",
        },
      }),
    );
    expect(await response.json()).toEqual([200, 200, 200]);
  } finally {
    await app.dispose();
  }
});

test("retires only once an answered request's background work has settled", async () => {
  const gate = Promise.withResolvers<void>();
  const app = await createApplication(
    writable({
      hooks: {
        handle: ({ event }) => {
          event.waitUntil(gate.promise);
          return new Response("sent");
        },
      },
    }),
  );
  const response = await app.fetch(new Request(`${publicOrigin}/`));
  expect(await response.text()).toBe("sent");
  let retired = false;
  const retirement = app.retire().then(() => {
    retired = true;
  });
  await quietFor(20);
  expect(retired).toBe(false);
  gate.resolve();
  await retirement;
  await app.dispose();
});

test("survives a handleError that throws on background work", async () => {
  const handled = Promise.withResolvers<void>();
  const kept: Promise<unknown>[] = [];
  const context = {
    kept,
    // A Worker's waitUntil fails unless it is called as a method.
    waitUntil(this: { kept: Promise<unknown>[] }, work: Promise<unknown>) {
      this.kept.push(work);
    },
  };
  const app = await createApplication(
    writable({
      hooks: {
        handle: ({ event }) => {
          event.waitUntil(Promise.reject(new Error("background")));
          return new Response("sent");
        },
        handleError: () => {
          handled.resolve();
          throw new Error("hook");
        },
      },
    }),
  );
  try {
    await (await app.fetch(new Request(`${publicOrigin}/`), context)).text();
    await handled.promise;
    expect(await Promise.all(kept)).toHaveLength(1);
  } finally {
    await app.dispose();
  }
});

test("refuses a remote call in the remote format, naming the public origin", async () => {
  const app = await createApplication(writable());
  try {
    const response = await app.fetch(
      new Request(`${publicOrigin}/_remote/echo`, {
        method: "POST",
        headers: { "content-type": remoteContentType, cookie: "session=1" },
        body: encodeRemote({ version: 1, name: "echo", input: 1 }),
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toBe(remoteContentType);
    expect(await response.text()).toContain(publicOrigin);
  } finally {
    await app.dispose();
  }
});

test("gives getClientAddress the request the host delivered", async () => {
  const seen: Request[] = [];
  const delivered = new Request("http://app.test/");
  const app = await createApplication(
    writable({
      getClientAddress: (request) => {
        seen.push(request);
        return "address";
      },
      hooks: {
        handle: ({ event }) => new Response(event.getClientAddress()),
      },
    }),
  );
  try {
    expect(await (await app.fetch(delivered)).text()).toBe("address");
    expect(seen[0]).toBe(delivered);
  } finally {
    await app.dispose();
  }
});
