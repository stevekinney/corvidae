/**
 * `velveteen dev` as a developer meets it: an installed copy, run from its command, serving an
 * application through the installed Wrangler to a real browser, while its sources are edited.
 * The steps share one session and run in order.
 */
import {
  HANG_GUARD_MILLISECONDS,
  HangGuardProgress,
  runWithHangGuard,
  spawnWithHangGuard,
} from "@lostgradient/testing/hang-guard";
import { waitUntil } from "@lostgradient/testing/wait-until";
import { afterAll, expect, test } from "bun:test";
import { chromium } from "@playwright/test";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { searchPath } from "../../src/development/environment-configuration.ts";
import { writeApplication } from "./application-fixture.ts";

const framework = resolve(import.meta.dir, "../..");
const directory = await mkdtemp(join(tmpdir(), "velveteen-dev-"));

async function run(command: string[], cwd: string) {
  const result = await runWithHangGuard(command, { cwd });
  if (result.exitCode !== 0)
    throw new Error(`${command.join(" ")}\n${result.stderr.toString()}`);
}

const archive = join(directory, "velveteen.tgz");
await run(
  [process.execPath, "pm", "pack", "--ignore-scripts", "--filename", archive],
  framework,
);
await writeApplication(directory, archive);
await run([process.execPath, "install", "--ignore-scripts"], directory);

// `bun --bun` and `[run] bun = true` put a `node` that is really Bun ahead of Node.
const standIn = join(directory, "stand-in");
await mkdir(standIn);
await symlink(process.execPath, join(standIn, "node"));

/** This fixture's processes: every one names its directory on its command line. */
async function fixtureProcesses(): Promise<string[]> {
  const table = await runWithHangGuard(["ps", "-ax", "-o", "command="]);
  return table.stdout
    .toString()
    .split("\n")
    .filter((line) => line.includes(directory));
}

// A session whose front port is taken fails after starting Wrangler, which must not outlive it.
// It runs before the main session, which shares this directory.
const portTaken = await (async () => {
  const holder = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("taken"),
  });
  try {
    const result = await runWithHangGuard(
      [
        join(directory, "node_modules/.bin/velveteen"),
        "dev",
        "--port",
        String(holder.port),
      ],
      {
        cwd: directory,
        env: { ...process.env, PATH: [standIn, searchPath()].join(delimiter) },
      },
    );
    let leftovers: string[] = [];
    // Wrangler's workerd children may still be exiting; anything left after that is a leak.
    await waitUntil(
      async () => (leftovers = await fixtureProcesses()).length === 0,
      {
        message: "no Wrangler left from the failed session",
      },
    ).catch(() => undefined);
    return {
      port: holder.port,
      exitCode: result.exitCode,
      stderr: result.stderr.toString(),
      leftovers,
    };
  } finally {
    await holder.stop(true);
  }
})();

const progress = new HangGuardProgress();
const session = spawnWithHangGuard(
  [join(directory, "node_modules/.bin/velveteen"), "dev", "--port", "0"],
  {
    cwd: directory,
    env: {
      ...process.env,
      PATH: [standIn, searchPath()].join(delimiter),
    },
    stdout: "pipe",
    stderr: "pipe",
    progress,
  },
);
let output = "";
for (const stream of [session.stdout, session.stderr])
  void (async () => {
    for await (const chunk of stream) output += Buffer.from(chunk).toString();
  })();
await waitUntil(
  () => {
    if (session.exitCode !== null) throw new Error(output);
    return /velveteen: serving \S+/.test(output);
  },
  { message: "the development server" },
);
const url = new URL(/velveteen: serving (\S+)/.exec(output)![1]!);

const browser = await chromium.launch();
const page = await browser.newPage();
// Playwright's own defaults are deadlines a loaded host can miss.
page.setDefaultTimeout(HANG_GUARD_MILLISECONDS);
page.setDefaultNavigationTimeout(HANG_GUARD_MILLISECONDS);
const problems: string[] = [];
page.on("pageerror", (error) => problems.push(error.message));
page.on("console", (message) => {
  if (["error", "warning"].includes(message.type()))
    problems.push(message.text());
});

afterAll(async () => {
  await browser.close();
  session.kill("SIGTERM");
  await session.exited;
  await rm(directory, { recursive: true, force: true });
});

async function shows(expression: string) {
  await waitUntil(
    // The document may be navigating, which is not an answer either way.
    async () => (await page.evaluate(expression).catch(() => false)) === true,
    { message: `${expression}\n${output}` },
  );
  progress.progressed();
}

const text = (selector: string, expected: string) =>
  shows(
    `document.querySelector(${JSON.stringify(selector)})?.textContent === ${JSON.stringify(expected)}`,
  );
const color = (selector: string, expected: string) =>
  shows(
    `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).color === ${JSON.stringify(expected)}`,
  );

/** Hydrated and listening for rebuilds, in a document this test can recognize again. */
async function open(path: string) {
  await page.goto(new URL(path, url).href);
  await shows(
    "document.documentElement.dataset.velveteenRevision !== undefined",
  );
  await page.evaluate("window.sameDocument = true");
}
const sameDocument = () => page.evaluate("window.sameDocument === true");

async function edit(path: string, from: string, to: string) {
  const file = Bun.file(join(directory, path));
  const before = await file.text();
  expect(before).toContain(from);
  await Bun.write(join(directory, path), before.replace(from, to));
}

/** A document as the server renders it now. */
async function rendered(path: string) {
  const response = await fetch(new URL(path, url), {
    headers: { accept: "text/html" },
  });
  progress.progressed();
  return { status: response.status, body: await response.text() };
}
const rebuilds = () => output.split("velveteen: Worker rebuilt").length - 1;

test("serves localhost and gives the Worker that address, whatever is configured", async () => {
  expect(url.hostname).toBe("localhost");
  // The Worker redirects another host to the address it was given.
  const other = new URL(url);
  other.hostname = "127.0.0.1";
  const response = await fetch(other, {
    headers: { accept: "text/html" },
    redirect: "manual",
  });
  expect([response.status, response.headers.get("location")]).toEqual([
    307,
    url.href,
  ]);
});

test("serves the application with its bindings and hydrates it", async () => {
  await open("/");
  await text("#count", "count 0");
  await text("#label", "resolved by the svelte condition");
  // Server code runs in workerd, so it resolves the Workers build even when `bun` is listed first.
  await text("#runtime", "workerd build");
  await color("#title", "rgb(1, 2, 3)");
  await color("#outer", "rgb(10, 10, 10)");
  await page.click("#outer");
  await page.click("#inner");
  await page.click("#child");
  await text("#outer", "outer 1");
  await text("#inner", "inner 1");
  await text("#child", "child 1");
  expect(
    await readdir(join(directory, ".wrangler/state/v3/do")),
  ).not.toHaveLength(0);
});

test("updates styles in place, keeping state and the Worker", async () => {
  const before = rebuilds();
  await edit("routes/+page.svelte", "rgb(1, 2, 3)", "rgb(7, 8, 9)");
  await color("#title", "rgb(7, 8, 9)");
  await edit("routes/app.css", "rgb(10, 10, 10)", "rgb(11, 11, 11)");
  await color("#outer", "rgb(11, 11, 11)");
  await text("#inner", "inner 1");
  await text("#child", "child 1");
  expect(await sameDocument()).toBe(true);
  // A document request waits for the rebuild those edits caused.
  expect((await rendered("/")).status).toBe(200);
  expect(rebuilds()).toBe(before);
});

test("updates markup in place, keeping the state around the component", async () => {
  await edit("routes/+page.svelte", "First title", "Second title");
  await text("#title", "Second title");
  await text("#outer", "outer 1");
  expect(await sameDocument()).toBe(true);
});

test("applies a child's edit after its parent was replaced", async () => {
  await edit("components/Child.svelte", "child {child}", "kid {child}");
  await text("#child", "kid 0");
  await edit("components/Child.svelte", "kid {child}", "youngster {child}");
  await text("#child", "youngster 0");
  await text("#outer", "outer 1");
  expect(await sameDocument()).toBe(true);
});

test("shows an edit to a module a component imports", async () => {
  await edit("components/greeting.ts", "first greeting", "second greeting");
  await text("#greeting", "second greeting");
  // An edit to styles keeps the importer; the next module edit must still reach it.
  await edit("routes/+page.svelte", "rgb(7, 8, 9)", "rgb(12, 12, 12)");
  await color("#title", "rgb(12, 12, 12)");
  await edit("components/greeting.ts", "second greeting", "third greeting");
  await text("#greeting", "third greeting");
  await text("#outer", "outer 1");
  expect(await sameDocument()).toBe(true);
});

test("submits a form to the Worker", async () => {
  await page.click("#add");
  await text("#submitted", "submitted");
  await text("#count", "count 1");
});

test("refreshes data after a server edit, keeping state and the Durable Object", async () => {
  await open("/");
  await page.click("#inner");
  await text("#inner", "inner 1");
  await edit("routes/+page.server.ts", "first note", "second note");
  await text("#note", "second note");
  await text("#count", "count 1");
  await text("#inner", "inner 1");
  expect(await sameDocument()).toBe(true);
});

test("renders the new Worker for a request made right after an edit", async () => {
  await edit("routes/+page.server.ts", "second note", "third note");
  expect((await rendered("/")).body).toContain("third note");
});

test("answers with the build's failure, then recovers", async () => {
  await page.goto("about:blank");
  await edit(
    "routes/+page.server.ts",
    "export const load",
    "export const load =(",
  );
  const failed = await rendered("/");
  expect(failed.status).toBe(500);
  expect(failed.body).toContain("Build failed");
  await page.goto(url.href);
  await text("h1", "Build failed");
  await edit(
    "routes/+page.server.ts",
    "export const load =(",
    "export const load",
  );
  await text("#note", "third note");
  // The failed document's own status is the one problem the browser may report.
  expect(problems.filter((problem) => !problem.includes("500"))).toEqual([]);
  problems.length = 0;
});

test("loads a new document for a universal load edit", async () => {
  await open("/");
  await text("#kind", "first kind");
  await edit("routes/+page.ts", "first kind", "second kind");
  await text("#kind", "second kind");
  expect(await sameDocument()).toBe(false);
});

test("serves a route added while it runs", async () => {
  // Away from the application, so the reload a new route causes cannot interrupt the visit.
  await page.goto("about:blank");
  await mkdir(join(directory, "routes/added"));
  await Bun.write(
    join(directory, "routes/added/+page.svelte"),
    `<script>let count = $state(0);</script>\n<button id="added" onclick={() => count++}>added {count}</button>\n`,
  );
  expect((await rendered("/added")).body).toContain("added 0");
  await open("/added");
  await page.click("#added");
  await text("#added", "added 1");
});

test("reloads a document that has no client code", async () => {
  await page.goto(new URL("/plain", url).href);
  await color("#title", "rgb(4, 5, 6)");
  await edit("routes/plain/+page.svelte", "Plain first", "Plain second");
  await text("#title", "Plain second");
  // Styles alone keep the Worker, and this document has nothing that could replace them in place.
  await edit("routes/plain/+page.svelte", "rgb(4, 5, 6)", "rgb(14, 15, 16)");
  await color("#title", "rgb(14, 15, 16)");
  await edit("routes/app.css", "rgb(11, 11, 11)", "rgb(17, 18, 19)");
  await color("#outer", "rgb(17, 18, 19)");
});

test("forwards a WebSocket to the Worker with the browser's own headers", async () => {
  await open("/");
  await page
    .context()
    .addCookies([{ name: "session", value: "obviously-fake", url: url.href }]);
  // Opened by the page, so the headers are the ones a browser chooses.
  const seen = await page.evaluate(
    () =>
      new Promise<Record<string, string>>((resolve, reject) => {
        const socket = new WebSocket(
          `${location.origin.replace("http", "ws")}/live`,
        );
        socket.onmessage = ({ data }) => resolve(JSON.parse(String(data)));
        socket.onerror = () => reject(new Error("the socket failed"));
      }),
  );

  expect(seen).toMatchObject({
    host: url.host,
    origin: url.origin,
    cookie: expect.stringContaining("session=obviously-fake"),
  });
});

test("serves the service worker, revalidated, and replaces it after an edit", async () => {
  const served = () => fetch(new URL("/service-worker.js", url));
  const first = await served();
  expect(first.headers.get("cache-control")).toBe("no-cache");
  expect(await first.text()).toContain("first worker");

  await open("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      updateViaCache: "all",
    });
    await navigator.serviceWorker.ready;
  });
  const version = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return new Promise<string>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => resolve(String(data));
        registration.active!.postMessage("version", [channel.port2]);
      });
    });
  expect(await version()).toBe("first worker");

  const before = rebuilds();
  await edit("src/service-worker.ts", "first worker", "second worker");
  await waitUntil(() => rebuilds() > before, { message: output });
  progress.progressed();
  // The new script is served, without a restart or a second edit.
  await waitUntil(
    async () => (await (await served()).text()).includes("second worker"),
    { message: "the rebuilt service worker" },
  );
  progress.progressed();
  // Nothing messages the old worker meanwhile: a busy worker is not replaced.
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const activated = new Promise<void>((resolve) => {
      registration.addEventListener(
        "updatefound",
        () => {
          const next = registration.installing!;
          next.addEventListener("statechange", () => {
            if (next.state === "activated") resolve();
          });
        },
        { once: true },
      );
    });
    await registration.update();
    await activated;
  });
  progress.progressed();
  expect(await version()).toBe("second worker");
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.unregister();
  });
});

test("navigates between pages in the client and reports no problems", async () => {
  await open("/");
  await page.click('a[href="/plain"]');
  await text("#title", "Plain second");
  expect(problems).toEqual([]);
});

test("stops its Wrangler when the front port is taken", () => {
  expect(portTaken.exitCode).toBe(1);
  expect(portTaken.stderr).toContain(String(portTaken.port));
  expect(portTaken.leftovers).toEqual([]);
});
