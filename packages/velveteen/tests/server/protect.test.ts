/**
 * `protect`: everything is private unless listed (COR-3530). The first table is the specification,
 * one row for each kind of request and one column for each kind of caller. A row's request is
 * built once and only the column changes it: who signed in, and what `public` lists.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { stringify, parse } from "devalue";
import { buildProduction } from "../../src/build/index.ts";
import { dataMediaType } from "../../src/data/contract.ts";
import { readDataResponse } from "../../src/data/transport.ts";
import { redirect } from "../../src/data/errors.ts";
import { prerender } from "../../src/prerender/index.ts";
import { defineRemoteForm } from "../../src/remote/forms.ts";
import { defineRemote } from "../../src/remote/server.ts";
import {
  createApplication,
  protect,
  sequence,
} from "../../src/server/index.ts";
import type {
  ApplicationOptions,
  RequestEvent,
} from "../../src/server/types.ts";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

const probe = globalThis as typeof globalThis & { protectRuns?: string[] };
const ran = (name: string) => probe.protectRuns?.push(name);

const origin = "https://protect.test";
const base = "/base";
const universal = JSON.stringify(
  resolve(import.meta.dir, "../../src/universal.ts"),
);

const page = (title: string) =>
  `<script>let { data } = $props();</script><h1>${title} {data.value}</h1>`;
const server = (name: string) =>
  `export const load = () => { globalThis.protectRuns?.push("load:${name}"); return { value: "SECRET-${name}" }; };
export const actions = { default: () => { globalThis.protectRuns?.push("action:${name}"); return {}; } };`;
const endpoint = (name: string) =>
  `export const GET = () => { globalThis.protectRuns?.push("endpoint:${name}"); return new Response("endpoint ${name}", { headers: { "cache-control": "public, max-age=60" } }); };
export const POST = GET;`;

const files: Record<string, string> = {
  "+layout.server.ts": `export const load = () => { globalThis.protectRuns?.push("load:layout"); return {}; };`,
  "+error.svelte": "<p>Error page</p>",
  "sign-in/+page.svelte": page("Sign in"),
  "sign-in/+page.server.ts": server("sign-in"),
  "secret/+page.svelte": page("Secret"),
  "secret/+page.server.ts": server("secret"),
  "open/+page.svelte": page("Open"),
  "open/+page.server.ts": server("open"),
  "items/[id]/+page.svelte": page("Item"),
  "items/[id]/+page.server.ts": server("item"),
  "items/special/+page.svelte": page("Special"),
  "items/special/+page.server.ts": server("special"),
  "cached/+page.svelte": page("Cached"),
  "cached/+page.server.ts": `export const load = ({ setHeaders }) => { setHeaders({ "cache-control": "public, max-age=3600", "cdn-cache-control": "max-age=3600" }); return { value: "cached" }; };`,
  "away/+page.svelte": page("Away"),
  "away/+page.ts": `import { redirect } from ${universal}; export const load = () => redirect(303, "/base/open");`,
  "api/+server.ts": endpoint("api"),
  // Answers with whatever cache header the address asks for.
  "header/+server.ts": `export const GET = ({ url }) => new Response("header", { headers: { "cache-control": url.searchParams.get("cache") } });`,
  // A page that declares itself public and reads the private endpoint, at once or after its
  // headers have gone out.
  "proxy/+page.svelte": page("Proxy"),
  "proxy/+page.server.ts": `export const load = async ({ fetch, setHeaders, url }) => {
  setHeaders({ [url.searchParams.get("header") ?? "cache-control"]: url.searchParams.get("value") ?? "public, max-age=3600" });
  const read = async () => (await fetch(url.searchParams.has("public") ? "/base/cached" : "/base/api")).text();
  if (url.searchParams.has("late")) return { later: globalThis.protectLate.then(read) };
  return { value: await read() };
};`,
};

const user = { cookie: "user=ada" };
const signedIn = (event: RequestEvent) => event.cookies.get("user") === "ada";

const remotes = {
  open: defineRemote({
    kind: "query",
    validate: (value: unknown) => value,
    handle: () => (ran("remote:open"), "open value"),
  }),
  secret: defineRemote({
    kind: "query",
    validate: (value: unknown) => (ran("validate:secret"), value),
    handle: () => (ran("remote:secret"), "SECRET-query"),
  }),
  touch: defineRemote({
    kind: "command",
    validate: (value: unknown) => value,
    handle: () => (ran("remote:touch"), "touched"),
    refresh: () => [
      { name: "open", input: 1 },
      { name: "secret", input: 1 },
    ],
  }),
};
const form = (name: string) =>
  defineRemoteForm({
    validate: () => (ran(`validate:${name}`), {}),
    handle: () => (ran(`form:${name}`), {}),
  });
const remoteForms = {
  openForm: form("openForm"),
  secretForm: form("secretForm"),
};

let directory: string;
let routes: string;
let generation: Awaited<ReturnType<typeof buildProduction>>;
const applications: Array<{ dispose(): Promise<void> }> = [];
const cache = new Map<string, ReturnType<typeof createApplication>>();

beforeAll(async () => {
  const parent = resolve(".velveteen/protect");
  directory = await makeTemporaryDirectory(join(parent, "integration-"));
  routes = join(directory, "routes");
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(routes, file)), { recursive: true });
    await Bun.write(join(routes, file), content);
  }
  generation = await buildProduction({
    projectDirectory: directory,
    routesDirectory: routes,
    outputDirectory: join(directory, "output"),
    basePath: base,
  });
});
beforeEach(() => {
  probe.protectRuns = [];
});
afterAll(async () => {
  for (const application of applications) await application.dispose();
  delete probe.protectRuns;
  if (directory) await rm(directory, { recursive: true, force: true });
});

const mounts: ApplicationOptions["mounts"] = {
  "/checked": {
    rootPaths: () => ["/checked-root"],
    checksOwnCallers: true,
    start: () => () => (ran("mount:checked"), new Response("checked")),
  },
  "/guarded": {
    rootPaths: () => ["/guarded-root"],
    start: () => () => (ran("mount:guarded"), new Response("guarded")),
  },
  "/plain": () => () => (ran("mount:plain"), new Response("plain")),
};
/** Both directions: a listed-looking address onto a private page, and the reverse. */
const reroute = ({ url }: { url: URL }) => {
  if (url.pathname === `${base}/welcome`) return `${base}/secret`;
  if (url.pathname === `${base}/hidden`) return `${base}/open`;
  return undefined;
};

async function create(
  listed: readonly string[],
  hooks: Partial<NonNullable<ApplicationOptions["hooks"]>> = {},
  allow: (event: RequestEvent) => boolean | Promise<boolean> = signedIn,
) {
  const application = await createApplication({
    publicOrigin: origin,
    generation,
    mounts,
    remotes,
    remoteForms,
    hooks: {
      reroute,
      handleError: () => undefined,
      handle: protect({ public: listed, allow, signIn: "/sign-in" }),
      ...hooks,
    },
  });
  applications.push(application);
  return application;
}
function listing(listed: readonly string[]) {
  const key = JSON.stringify(listed);
  let application = cache.get(key);
  if (!application) cache.set(key, (application = create(listed)));
  return application;
}

type Ask = {
  path: string;
  method?: string;
  accept?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
};
const request = ({ path, accept = "text/html", headers, ...init }: Ask) =>
  new Request(`${origin}${path}`, {
    ...init,
    headers: { accept, "sec-fetch-site": "same-origin", ...headers },
  });
const get = (path: string, extra: Partial<Ask> = {}) => ({ path, ...extra });
const query = (name: string): Ask => ({
  path: `${base}/_remote/${name}`,
  method: "POST",
  headers: { "content-type": "application/x-velveteen-remote" },
  body: stringify({ version: 1, name, input: 1 }),
});
const batch = (names: string[], path = "_batch"): Ask => ({
  path: `${base}/_remote/${path}`,
  method: "POST",
  headers: { "content-type": "application/x-velveteen-remote" },
  body: stringify({
    version: 1,
    kind: "batch",
    entries: names.map((name) => ({ name, input: 1 })),
  }),
});
const post = (path: string): Ask => ({
  path,
  method: "POST",
  body: new URLSearchParams({ field: "value" }),
});

async function send(listed: readonly string[], ask: Ask, signed = false) {
  const application = await listing(listed);
  const response = await application.fetch(
    request(signed ? { ...ask, headers: { ...ask.headers, ...user } } : ask),
  );
  const body = await response.clone().text();
  return { response, body, runs: [...probe.protectRuns!] };
}

type Refusal = "redirect" | "data" | 401;
type Row = {
  name: string;
  ask: Ask;
  /** The `public` list of the "listed" column. */
  lists: string[];
  /** What runs when the request is let through. */
  runs: string;
  refusal: Refusal;
  status?: number;
};
const signInAddress = (returnTo: string) =>
  `${origin}${base}/sign-in?returnTo=${encodeURIComponent(returnTo)}`;

const rows: Row[] = [
  {
    name: "page GET",
    ask: get(`${base}/secret`),
    lists: ["/secret"],
    runs: "load:secret",
    refusal: "redirect",
  },
  {
    name: "page data request",
    ask: get(`${base}/secret`, { accept: dataMediaType }),
    lists: ["/secret"],
    runs: "load:secret",
    refusal: "data",
  },
  {
    name: "HEAD",
    ask: get(`${base}/secret`, { method: "HEAD" }),
    lists: ["/secret"],
    runs: "load:secret",
    refusal: "redirect",
  },
  {
    name: "page action",
    ask: post(`${base}/secret`),
    lists: ["/secret"],
    runs: "action:secret",
    refusal: 401,
  },
  {
    name: "endpoint GET",
    ask: get(`${base}/api`, { accept: "application/json" }),
    lists: ["/api"],
    runs: "endpoint:api",
    refusal: 401,
  },
  {
    name: "endpoint GET asking for HTML",
    ask: get(`${base}/api`),
    lists: ["/api"],
    runs: "endpoint:api",
    refusal: 401,
  },
  {
    name: "endpoint POST",
    ask: post(`${base}/api`),
    lists: ["/api"],
    runs: "endpoint:api",
    refusal: 401,
  },
  {
    name: "dynamic route by id",
    ask: get(`${base}/items/7`),
    lists: ["/items/[id]"],
    runs: "load:item",
    refusal: "redirect",
  },
  {
    name: "dynamic route by path",
    ask: get(`${base}/items/7`),
    lists: ["/items/7"],
    runs: "load:item",
    refusal: "redirect",
  },
  {
    name: "one remote query",
    ask: query("secret"),
    lists: ["secret"],
    runs: "remote:secret",
    refusal: 401,
  },
  {
    name: "batch",
    ask: batch(["open", "secret"]),
    lists: ["open", "secret"],
    runs: "remote:secret",
    refusal: 401,
  },
  {
    name: "batch at an encoded address",
    ask: batch(["open", "secret"], "%5Fbatch"),
    lists: ["open", "secret"],
    runs: "remote:secret",
    refusal: 401,
  },
  {
    name: "remote form posted to a public page",
    ask: post(`${base}/open?/remote=secretForm`),
    lists: ["/open", "secretForm"],
    runs: "form:secretForm",
    refusal: 401,
  },
  {
    name: "listed remote form posted to a private page",
    ask: post(`${base}/secret?/remote=openForm`),
    lists: ["/secret", "openForm"],
    runs: "form:openForm",
    refusal: 401,
  },
  {
    name: "rerouted public-looking address to a private page",
    ask: get(`${base}/welcome`),
    lists: ["/secret"],
    runs: "load:secret",
    refusal: "redirect",
  },
  {
    name: "rerouted private-looking address to a public page",
    ask: get(`${base}/hidden`),
    lists: ["/open"],
    runs: "load:open",
    refusal: "redirect",
  },
  {
    name: "unknown address",
    ask: get(`${base}/nowhere`),
    lists: ["/nowhere"],
    runs: "load:layout",
    refusal: "redirect",
    status: 404,
  },
  {
    name: "unknown subresource",
    ask: get(`${base}/nowhere.png`, { accept: "image/png" }),
    lists: ["/nowhere.png"],
    runs: "",
    refusal: 401,
    // Let through, it is answered as any client that takes no HTML is.
    status: 406,
  },
  {
    name: "unknown address outside the base path",
    ask: post("/elsewhere"),
    lists: [],
    runs: "",
    refusal: 401,
    status: 404,
  },
];

async function expectRefusal(
  result: Awaited<ReturnType<typeof send>>,
  ask: Ask,
  refusal: Refusal,
) {
  const { response, runs } = result;
  expect(runs).toEqual([]);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(result.body).not.toContain("SECRET");
  const returnTo = ask.path;
  if (refusal === "redirect") {
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(signInAddress(returnTo));
    return;
  }
  if (refusal === "data") {
    const { payload, done } = await readDataResponse(response);
    await done;
    expect(payload.redirect).toBe(signInAddress(returnTo));
    expect(payload.status).toBe(303);
    expect(payload.nodes).toEqual([]);
    expect(payload.params).toEqual({});
    expect(payload.routeId).toBeNull();
    return;
  }
  expect(response.status).toBe(401);
  expect(response.headers.get("location")).toBeNull();
}

describe.each(rows)("$name", (row) => {
  // A request that runs nothing, such as for an unknown address outside the base, has only a status.
  const passed = (result: Awaited<ReturnType<typeof send>>) => {
    expect(result.response.status).toBe(row.status ?? 200);
    if (row.runs) expect(result.runs).toContain(row.runs);
  };
  test("signed in: passes", async () => {
    passed(await send([], row.ask, true));
  });
  test("signed out and listed: passes", async () => {
    if (row.ask.path === "/elsewhere") return;
    passed(await send(row.lists, row.ask));
  });
  test("signed out and not listed: refused, and nothing runs", async () => {
    await expectRefusal(await send([], row.ask), row.ask, row.refusal);
  });
});

describe("the signIn page", () => {
  test.each([
    ["signed in", [], true],
    ["signed out and listed", ["/sign-in"], false],
    ["signed out and not listed", [], false],
  ] as const)("%s: passes", async (_name, listed, signed) => {
    const result = await send(listed, get(`${base}/sign-in`), signed);
    expect(result.response.status).toBe(200);
    expect(result.runs).toContain("load:sign-in");
  });
  test("its action passes signed out", async () => {
    const result = await send([], post(`${base}/sign-in`));
    expect(result.response.status).toBe(200);
    expect(result.runs).toContain("action:sign-in");
  });
  test("a private remote form posted to it is refused", async () => {
    const ask = post(`${base}/sign-in?/remote=secretForm`);
    await expectRefusal(await send([], ask), ask, 401);
  });
  test("a reroute of its address does not send it round in a loop", async () => {
    const application = await create([], {
      reroute: ({ url }) =>
        url.pathname === `${base}/sign-in` ? `${base}/open` : undefined,
    });
    const response = await application.fetch(request(get(`${base}/sign-in`)));
    expect(response.status).toBe(200);
  });
});

describe.each([
  [
    "a mount that checks its own callers",
    `${base}/checked/x`,
    "mount:checked",
    true,
  ],
  ["its root path", "/checked-root", "mount:checked", true],
  [
    "a mount without the declaration",
    `${base}/guarded/x`,
    "mount:guarded",
    false,
  ],
  [
    "its root path without the declaration",
    "/guarded-root",
    "mount:guarded",
    false,
  ],
  ["a function mount", `${base}/plain/x`, "mount:plain", false],
] as const)("%s", (_name, path, runs, open) => {
  const ask = get(path);
  test("signed in: passes", async () => {
    expect((await send([], ask, true)).runs).toEqual([runs]);
  });
  test("signed out, with its path listed: only the declaration opens it", async () => {
    const result = await send([path.replace(base, "")], ask);
    if (open) expect(result.runs).toEqual([runs]);
    else await expectRefusal(result, ask, 401);
  });
  test("signed out and not listed", async () => {
    const result = await send([], ask);
    if (open) expect(result.runs).toEqual([runs]);
    else await expectRefusal(result, ask, 401);
  });
});

describe("an address written another way", () => {
  test.each([
    `${base}/%73ecret`,
    `${base}/secret/`,
    `${base}//secret`,
    `${base}/%2573ecret`,
    `${base}/secret%2F`,
    `${base}/secret/__data.json`,
    `${base}/_page-data/secret.txt`,
    `${base}/%5Fremote/secret`,
    `/secret`,
    `/%62ase/secret`,
    `${base}/items/special%2F..`,
    `${base}/%zz`,
  ])("%s stays private", async (path) => {
    const { response, runs, body } = await send(["/open"], get(path));
    expect([303, 401]).toContain(response.status);
    expect(runs).toEqual([]);
    expect(body).not.toContain("SECRET");
  });
  test.each([`${base}/%6Fpen`, `${base}/open?tab=1`])(
    "%s is public as its plain form is",
    async (path) => {
      const { response, runs } = await send(["/open"], get(path));
      expect(response.status).toBe(200);
      expect(runs).toContain("load:open");
    },
  );
  test("a trailing slash on a public page redirects as its plain form is public", async () => {
    const { response } = await send(["/open"], get(`${base}/open/`));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(`${origin}${base}/open`);
  });
  test("an encoded data request is private as its plain form is", async () => {
    const ask = get(`${base}/%73ecret`, { accept: dataMediaType });
    await expectRefusal(await send([], ask), ask, "data");
  });
  test("a listed route id does not open another route through its spelling", async () => {
    const { response, runs } = await send(
      ["/items/[id]"],
      get(`${base}/items/special`),
    );
    expect(response.status).toBe(303);
    expect(runs).toEqual([]);
    const literal = await send(
      ["/items/special"],
      get(`${base}/items/%5Bid%5D`),
    );
    expect(literal.response.status).toBe(303);
  });
});

describe("returnTo", () => {
  const location = async (path: string) => {
    const { response } = await send([], get(path));
    expect(response.status).toBe(303);
    return new URL(response.headers.get("location")!);
  };
  test("is the path and query", async () => {
    const target = await location(`${base}/secret?tab=1&next=//other.example`);
    expect(target.origin).toBe(origin);
    expect(target.searchParams.get("returnTo")).toBe(
      `${base}/secret?tab=1&next=//other.example`,
    );
  });
  test.each([
    "//other.example",
    "//other.example/base/secret",
    "/\\other.example",
    "/\\/other.example",
    "/%2F%2Fother.example",
    "/%2fother.example",
    "/%5Cother.example",
  ])("is left out for %s, which could name another site", async (path) => {
    const target = await location(path);
    expect(target.origin).toBe(origin);
    expect(target.pathname).toBe(`${base}/sign-in`);
    expect(target.search).toBe("");
  });
});

describe("caching", () => {
  test("a private page's own public cache header does not reach a signed-in caller", async () => {
    const { response } = await send([], get(`${base}/cached`), true);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("cdn-cache-control")).toBeNull();
  });
  test("a listed page keeps its own", async () => {
    const { response } = await send(["/cached"], get(`${base}/cached`));
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
  });
  test("a private endpoint's public cache header is replaced", async () => {
    const { response } = await send([], get(`${base}/api`), true);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  test("a refusal is not stored, whatever an earlier handler declared", async () => {
    const application = await create([], {
      handle: sequence(
        ({ event, resolve: next }) => {
          event.setHeaders({ "cache-control": "private, max-age=60" });
          return next(event);
        },
        protect({ public: [], allow: signedIn, signIn: "/sign-in" }),
      ),
    });
    const response = await application.fetch(request(get(`${base}/secret`)));
    expect(response.status).toBe(303);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("allow", () => {
  const throwing = () => {
    throw new Error("session store is down");
  };
  test.each([
    ["page", get(`${base}/secret`), 500],
    // A data response carries its page's status in its payload.
    ["data request", get(`${base}/secret`, { accept: dataMediaType }), 200],
    ["remote query", query("secret"), 500],
    ["mount", get(`${base}/guarded/x`), 500],
  ])("throwing refuses a %s", async (_name, ask, status) => {
    const application = await create([], {}, throwing);
    const response = await application.fetch(request(ask));
    const body = await response.text();
    expect(body).not.toContain("SECRET");
    expect(body).not.toContain("session store is down");
    expect(probe.protectRuns).toEqual([]);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.status).toBe(status);
    if (ask.accept === dataMediaType) expect(body).toContain("Internal Error");
  });
  test("a redirect it throws is followed", async () => {
    const application = await create([], {}, () => redirect(303, "/elsewhere"));
    const response = await application.fetch(request(get(`${base}/secret`)));
    expect(response.headers.get("location")).toBe(`${origin}/elsewhere`);
    expect(probe.protectRuns).toEqual([]);
  });
  test.each(["yes", 1, {}, undefined])(
    "answering %p refuses",
    async (value) => {
      const application = await create(
        [],
        {},
        () => value as unknown as boolean,
      );
      const response = await application.fetch(request(get(`${base}/api`)));
      expect(response.status).toBe(401);
      expect(probe.protectRuns).toEqual([]);
    },
  );
});

describe("remote functions", () => {
  const answer = (body: string) => parse(body) as Record<string, unknown>;
  test("an unknown name is answered as a private one is", async () => {
    const secret = await send([], query("secret"));
    const unknown = await send([], query("missing"));
    expect(unknown.response.status).toBe(secret.response.status);
    expect(unknown.body).toBe(secret.body);
    expect((await send([], batch(["missing"]))).body).toBe(secret.body);
    expect(answer(secret.body)).toEqual({
      version: 1,
      ok: false,
      error: { message: "Unauthorized" },
    });
  });
  test("one private name refuses the batch before any validator runs", async () => {
    const { response, runs } = await send(["open"], batch(["open", "secret"]));
    expect(response.status).toBe(401);
    expect(runs).toEqual([]);
  });
  test("a batch of listed names passes", async () => {
    const { response, runs } = await send(["open"], batch(["open", "open"]));
    expect(response.status).toBe(200);
    expect(runs).toEqual(["remote:open"]);
  });
  test("a public command does not refresh a private query for a signed-out caller", async () => {
    const { body, runs } = await send(["touch", "open"], query("touch"));
    expect(runs).toEqual(["remote:touch", "remote:open"]);
    expect(body).not.toContain("SECRET");
    expect(answer(body)["refresh"]).toHaveLength(1);
  });
  test("and does for a signed-in one", async () => {
    const { body } = await send(["touch"], query("touch"), true);
    expect(body).toContain("SECRET-query");
    expect(answer(body)["refresh"]).toHaveLength(2);
  });
  test("a second form selector cannot slip a private form past a listed one", async () => {
    const ask = post(`${base}/open?/remote=openForm&/remote=secretForm`);
    await expectRefusal(await send(["/open", "openForm"], ask), ask, 401);
  });
  test("a listed form on a listed page runs", async () => {
    const result = await send(
      ["/open", "openForm"],
      post(`${base}/open?/remote=openForm`),
    );
    expect(result.response.status).toBe(200);
    expect(result.runs).toContain("form:openForm");
  });
});

describe("composed with other handlers", () => {
  const rewrite =
    (to: string) =>
    ({
      event,
      resolve: next,
    }: Parameters<
      NonNullable<NonNullable<ApplicationOptions["hooks"]>["handle"]>
    >[0]) =>
      next({ ...event, url: new URL(to, event.url) });
  const guard = () =>
    protect({ public: ["/open"], allow: signedIn, signIn: "/sign-in" });
  test.each([
    ["after", () => sequence(guard(), rewrite(`${base}/secret`))],
    ["before", () => sequence(rewrite(`${base}/secret`), guard())],
  ])(
    "a handler %s it that changes the address does not slip past",
    async (_name, handle) => {
      const application = await create([], { handle: handle() });
      const response = await application.fetch(request(get(`${base}/open`)));
      expect(response.status).toBe(303);
      expect(probe.protectRuns).toEqual([]);
    },
  );
  test("both of two protect handlers apply to a changed address", async () => {
    const application = await create([], {
      handle: sequence(
        protect({ public: ["/open"], allow: signedIn, signIn: "/sign-in" }),
        rewrite(`${base}/secret`),
        protect({
          public: ["/open", "/secret"],
          allow: signedIn,
          signIn: "/sign-in",
        }),
      ),
    });
    const response = await application.fetch(request(get(`${base}/open`)));
    expect(response.status).toBe(303);
    expect(probe.protectRuns).toEqual([]);
  });
  test("an event built without the application's record is private", async () => {
    const handle = guard();
    const application = await create([], {
      handle: ({ event, resolve: next }) =>
        handle({
          event: {
            request: event.request,
            url: event.url,
            cookies: event.cookies,
          } as RequestEvent,
          resolve: () => next(event),
        }),
    });
    const response = await application.fetch(request(get(`${base}/open`)));
    expect(response.status).toBe(401);
    expect(probe.protectRuns).toEqual([]);
  });
});

test.each([
  [{ signIn: "sign-in", public: [] }],
  [{ signIn: "//other.example", public: [] }],
  [{ signIn: "/sign-in?next=1", public: [] }],
  [{ signIn: "/sign-in", public: ["not a name"] }],
])("protect rejects %p", (options) => {
  expect(() => protect({ ...options, allow: signedIn })).toThrow(TypeError);
});

test("prerender fails for a prerendered route that protect keeps private", async () => {
  const project = join(directory, "prerendered");
  await mkdir(join(project, "routes"), { recursive: true });
  await Bun.write(
    join(project, "routes/+page.ts"),
    "export const prerender = true;",
  );
  await Bun.write(join(project, "routes/+page.svelte"), "<h1>Home</h1>");
  const built = await buildProduction({
    projectDirectory: project,
    routesDirectory: join(project, "routes"),
    outputDirectory: join(project, "output"),
  });
  const run = (listed: string[], output: string) =>
    prerender({
      generation: built,
      outputDirectory: join(project, output),
      hooks: {
        handle: protect({
          public: listed,
          allow: signedIn,
          signIn: "/sign-in",
        }),
      },
    });
  await run(["/"], "listed");
  let failure: unknown;
  await run([], "unlisted").catch((cause) => (failure = cause));
  expect(String(failure)).toContain("Prerender");
});

describe("a public address rerouted to a private route", () => {
  // Listing the address itself grants nothing: what `reroute` serves it from decides.
  test.each([
    ["page", get(`${base}/welcome`), "redirect"],
    ["data request", get(`${base}/welcome`, { accept: dataMediaType }), "data"],
    ["action", post(`${base}/welcome`), 401],
  ] as const)("stays private for its %s", async (_name, ask, refusal) => {
    await expectRefusal(await send(["/welcome"], ask), ask, refusal);
  });
});

describe("a private response's cache header", () => {
  const declared = async (value: string) => {
    const path = `${base}/header?cache=${encodeURIComponent(value)}`;
    const { response } = await send([], get(path), true);
    return response.headers.get("cache-control");
  };
  test.each([
    "public, max-age=60, x-private",
    "x-no-store, public",
    'public, note="a, private, b"',
    'public, private="set-cookie"',
  ])("is replaced when %s", async (value) => {
    expect(await declared(value)).toBe("private, no-store");
  });
  test.each(["private, max-age=60", "max-age=60, No-Store"])(
    "is kept when %s",
    async (value) => {
      expect(await declared(value)).toBe(value);
    },
  );
});

/** Each is read by some shared cache ahead of `cache-control`. */
const sharedCacheHeaders = [
  "cdn-cache-control",
  "cloudflare-cdn-cache-control",
  "netlify-cdn-cache-control",
  "vercel-cdn-cache-control",
  "example-cache-control",
  "surrogate-control",
  "edge-control",
  "x-accel-expires",
];

describe.each(sharedCacheHeaders)("a shared cache's own %s", (header) => {
  const answer = async (listed: string[], signed: boolean, value = "600") => {
    const application = await create(listed, {
      handle: sequence(
        ({ event, resolve: next }) => {
          event.setHeaders({ [header]: value });
          return next(event);
        },
        protect({ public: listed, allow: signedIn, signIn: "/sign-in" }),
      ),
    });
    return application.fetch(
      request(get(`${base}/open`, signed ? { headers: user } : {})),
    );
  };
  test.each([
    ["private", true, 200],
    ["refused", false, 303],
  ] as const)("is not on a %s answer", async (_name, signed, status) => {
    const response = await answer([], signed);
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toMatch(/private|no-store/);
    expect(response.headers.has(header)).toBe(false);
  });
  test.each([
    ["private", true],
    ["refused", false],
  ] as const)("holding 0 on a %s answer", async (_name, signed) => {
    const response = await answer([], signed, "0");
    // Zero tells nginx to keep nothing. In any other header it is no directive.
    expect(response.headers.get(header)).toBe(
      header === "x-accel-expires" ? "0" : null,
    );
  });
  test("stays on a public answer", async () => {
    const response = await answer(["/open"], false);
    expect(response.status).toBe(200);
    expect(response.headers.get(header)).toBe("600");
  });
});

test.each(["00", "0, 600", "@0"])(
  "x-accel-expires holding %s is not on a private answer",
  async (value) => {
    const application = await create([], {
      handle: sequence(
        ({ event, resolve: next }) => {
          event.setHeaders({ "x-accel-expires": value });
          return next(event);
        },
        protect({ public: [], allow: signedIn, signIn: "/sign-in" }),
      ),
    });
    const response = await application.fetch(
      request(get(`${base}/open`, { headers: user })),
    );
    expect(response.status).toBe(200);
    expect(response.headers.has("x-accel-expires")).toBe(false);
  },
);

describe("a listed page that reads a private route", () => {
  test.each([
    ["signed in", true],
    ["signed out", false],
  ] as const)("is not publicly cacheable, %s", async (_name, signed) => {
    const result = await send(["/proxy"], get(`${base}/proxy`), signed);
    expect(result.response.headers.get("cache-control")).toBe(
      "private, no-store",
    );
  });
  test("keeps its own header when what it reads is public", async () => {
    const result = await send(
      ["/proxy", "/cached"],
      get(`${base}/proxy?public`),
      true,
    );
    expect(result.response.headers.get("cache-control")).toBe(
      "public, max-age=3600",
    );
  });
  // A CDN reads its own headers over `cache-control`, which a document declares private.
  test.each(["cache-control", ...sharedCacheHeaders])(
    "reads nothing private once a shared cache was told by %s to keep it",
    async (header) => {
      const late = Promise.withResolvers<void>();
      Object.assign(globalThis, { protectLate: late.promise });
      const application = await listing(["/proxy"]);
      const response = await application.fetch(
        request(get(`${base}/proxy?late&header=${header}`, { headers: user })),
      );
      expect(response.headers.get(header)).toBe("public, max-age=3600");
      late.resolve();
      const body = await response.text();
      expect(body).not.toContain("endpoint api");
      expect(probe.protectRuns).not.toContain("endpoint:api");
    },
  );
  test("reads it when nginx was told to keep nothing", async () => {
    Object.assign(globalThis, { protectLate: Promise.resolve() });
    const application = await listing(["/proxy"]);
    const response = await application.fetch(
      request(
        get(`${base}/proxy?late&header=x-accel-expires&value=0`, {
          headers: user,
        }),
      ),
    );
    expect(await response.text()).toContain("endpoint api");
  });
});

test("every protect handler applies to an earlier event resolved later", async () => {
  let first: RequestEvent | undefined;
  const application = await create([], {
    handle: sequence(
      // The first lets both pages through; only the second keeps one of them private.
      protect({
        public: ["/secret", "/open"],
        allow: signedIn,
        signIn: "/sign-in",
      }),
      ({ event, resolve: next }) => {
        first = event;
        return next({ ...event, url: new URL(`${base}/open`, event.url) });
      },
      protect({ public: ["/open"], allow: signedIn, signIn: "/sign-in" }),
      ({ resolve: next }) => next(first),
    ),
  });
  const response = await application.fetch(request(get(`${base}/secret`)));
  expect(response.status).toBe(303);
  expect(probe.protectRuns).toEqual([]);
});

test("a reroute that throws for the signIn address still refuses", async () => {
  const failures: unknown[] = [];
  const application = await create([], {
    reroute: ({ url }) => {
      if (url.pathname === `${base}/sign-in`) throw new Error("no locale");
      return undefined;
    },
    handleError: ({ error }) => void failures.push(error),
  });
  const response = await application.fetch(request(get(`${base}/secret`)));
  expect(response.status).toBe(303);
  expect(await response.text()).not.toContain("no locale");
  expect(probe.protectRuns).toEqual([]);
  expect(failures).toHaveLength(1);
});

test.each(["image/png", "application/json"])(
  "asking for %s, a private page is refused as an unknown address is",
  async (accept) => {
    const secret = await send([], get(`${base}/secret`, { accept }));
    const unknown = await send([], get(`${base}/nowhere`, { accept }));
    expect(secret.response.status).toBe(401);
    expect(unknown.response.status).toBe(401);
    expect(secret.body).toBe(unknown.body);
    expect([...secret.response.headers]).toEqual([...unknown.response.headers]);
  },
);
