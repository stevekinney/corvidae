/**
 * A Workers application for the development command's tests: a layout and page holding state, a
 * child component, global and scoped styles, a package that publishes only a `svelte` condition, a
 * package whose `bun` build comes before its `workerd` one, a form action, a document without client code, and a SQLite Durable Object.
 */
import { join } from "node:path";

const files: Record<string, string> = {
  "wrangler.jsonc": `{
  // The development command reads "main" and leaves the rest to Wrangler.
  "name": "velveteen-development-fixture",
  "main": "worker.ts",
  "compatibility_date": "2026-01-01",
  "compatibility_flags": ["nodejs_compat"],
  // Both are replaced by the development command: the variable names this session's address,
  // and the route's host is not the one the Worker sees.
  "vars": { "PUBLIC_ORIGIN": "https://configured.example" },
  "routes": [{ "pattern": "configured.example/*", "zone_name": "configured.example" }],
  "assets": { "binding": "ASSETS" },
  "durable_objects": { "bindings": [{ "name": "COUNTER", "class_name": "Counter" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }]
}
`,
  "worker.ts": `import { createApplication, fetchAssetSource } from "@lostgradient/velveteen/server";
import { manifest } from "./velveteen-manifest.js";
import { registry } from "./velveteen-registry.js";

export class Counter {
  constructor(state) {
    this.state = state;
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, count INTEGER NOT NULL)");
  }
  async fetch(request) {
    const change = new URL(request.url).pathname === "/add" ? 1 : 0;
    const row = this.state.storage.sql
      .exec("INSERT INTO visits (id, count) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET count = count + ?1 RETURNING count", change)
      .one();
    return new Response(String(row.count));
  }
}

let application;

export default {
  async fetch(request, env) {
    // What the Worker was sent on an upgrade, for the development server's forwarding.
    if (request.headers.get("upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      server.send(JSON.stringify(Object.fromEntries(request.headers)));
      return new Response(null, { status: 101, webSocket: client });
    }
    application ??= createApplication({
      publicOrigin: env.PUBLIC_ORIGIN,
      generation: { directory: "", manifest },
      registry,
      assets: fetchAssetSource(env.ASSETS),
      platform: env,
    });
    return (await application).fetch(request);
  },
};
`,
  "routes/+layout.svelte": `<script>
  import "./app.css";
  let { children } = $props();
  let outer = $state(0);
</script>

<nav><a href="/">Home</a> <a href="/plain">Plain</a></nav>
<button id="outer" onclick={() => outer++}>outer {outer}</button>
{@render children()}
`,
  "routes/app.css": `#outer { color: rgb(10, 10, 10); }
`,
  "routes/+page.svelte": `<script>
  import Child from "../components/Child.svelte";
  import { label } from "conditional-label";
  let { data, form } = $props();
  let inner = $state(0);
</script>

<h1 id="title">First title</h1>
<p id="count">count {data.count}</p>
<p id="note">{data.note}</p>
<p id="label">{label}</p>
<p id="kind">{data.kind}</p>
<p id="runtime">{data.runtime}</p>
<p id="submitted">{form?.submitted ?? "nothing submitted"}</p>
<button id="inner" onclick={() => inner++}>inner {inner}</button>
<form method="POST"><button id="add">Add</button></form>
<Child />

<style>
  #title { color: rgb(1, 2, 3); }
</style>
`,
  "routes/+page.server.ts": `import { runtime } from "runtime-probe";

export const load = async ({ platform }) => {
  const counter = platform.COUNTER.get(platform.COUNTER.idFromName("visits"));
  const response = await counter.fetch("https://counter.invalid/");
  return { count: await response.text(), note: "first note", runtime };
};

export const actions = {
  default: async ({ platform }) => {
    const counter = platform.COUNTER.get(platform.COUNTER.idFromName("visits"));
    await counter.fetch("https://counter.invalid/add");
    return { submitted: "submitted" };
  },
};
`,
  "src/service-worker.ts": `const scope = self as unknown as EventTarget & { skipWaiting(): void };
scope.addEventListener("install", () => scope.skipWaiting());
scope.addEventListener("message", (event) =>
  (event as MessageEvent).ports[0]!.postMessage("first worker"),
);
`,
  "routes/+page.ts": `export const load = ({ data }) => ({ ...data, kind: "first kind" });
`,
  "routes/plain/+page.ts": `export const csr = false;
`,
  "routes/plain/+page.svelte": `<h1 id="title">Plain first</h1>

<style>
  #title { color: rgb(4, 5, 6); }
</style>
`,
  "components/Child.svelte": `<script>
  import { greeting } from "./greeting";
  let child = $state(0);
</script>

<button id="child" onclick={() => child++}>child {child}</button>
<p id="greeting">{greeting}</p>
`,
  "components/greeting.ts": `export const greeting = "first greeting";
`,
  "static/robots.txt": `User-agent: *
`,
  // Server code runs in workerd, so it gets this package's Workers build though `bun` is first.
  "runtime/package.json": JSON.stringify({
    name: "runtime-probe",
    version: "1.0.0",
    type: "module",
    exports: {
      ".": {
        bun: "./bun.js",
        workerd: "./workerd.js",
        default: "./default.js",
      },
    },
  }),
  "runtime/bun.js": `export const runtime = "bun build";
`,
  "runtime/workerd.js": `export const runtime = "workerd build";
`,
  "runtime/default.js": `export const runtime = "default build";
`,
  "label/package.json": JSON.stringify({
    name: "conditional-label",
    version: "1.0.0",
    type: "module",
    sideEffects: false,
    exports: { ".": { svelte: "./index.js" } },
  }),
  "label/index.js": `export { label } from "./label.js";
export { default as Unused } from "./Unused.svelte";
`,
  "label/label.js": `export const label = "resolved by the svelte condition";
`,
  // The production build drops this component; the development bundle compiles it and its warning.
  "label/Unused.svelte": `<script>
  let { value } = $props();
  const initial = value;
</script>

<p>{initial}</p>
`,
};

export async function writeApplication(
  directory: string,
  velveteenArchive: string,
): Promise<void> {
  for (const [path, contents] of Object.entries(files))
    await Bun.write(join(directory, path), contents);
  await Bun.write(
    join(directory, "package.json"),
    JSON.stringify({
      name: "velveteen-development-fixture",
      private: true,
      type: "module",
      dependencies: {
        "@lostgradient/velveteen": velveteenArchive,
        "conditional-label": "file:./label",
        "runtime-probe": "file:./runtime",
        svelte: "5.57.1",
      },
      devDependencies: { wrangler: "4.170.0" },
    }),
  );
}
