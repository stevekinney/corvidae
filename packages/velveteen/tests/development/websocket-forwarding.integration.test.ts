/**
 * A browser behind an HTTPS-terminating proxy opening a socket through `velveteen dev`'s front
 * server: the Worker, stood in for by a server that echoes what it was sent, sees the browser's
 * own headers. The certificate is generated for the run.
 */
import { runWithHangGuard } from "@lostgradient/testing/hang-guard";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveFront } from "../../src/development/front.ts";
import { createApplication } from "../../src/server/index.ts";

type Echo = { headers: Record<string, string>; path: string };

/** The origins the stand-in refused, and the close codes it was sent. */
const refused: (string | undefined)[] = [];
const closes: number[] = [];
const closed = new Set<() => void>();

const worker = Bun.serve<Echo>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    const url = new URL(request.url);
    const headers = Object.fromEntries(request.headers);
    // The stand-in's own policy: its application's origin and no other.
    if (headers.origin !== `https://${headers.host}`) {
      refused.push(headers.origin);
      return new Response("cross-site", { status: 403 });
    }
    const offered = request.headers.get("sec-websocket-protocol")?.split(",");
    const chosen = offered?.at(-1)?.trim();
    const upgraded = server.upgrade(request, {
      data: { headers, path: url.pathname + url.search },
      ...(chosen ? { headers: { "sec-websocket-protocol": chosen } } : {}),
    });
    return upgraded ? undefined : new Response("no", { status: 400 });
  },
  websocket: {
    open(socket) {
      socket.send(JSON.stringify(socket.data));
    },
    message(socket, message) {
      if (message === "close") socket.close(4001, "asked");
      else socket.send(message);
    },
    close(_socket, code) {
      closes.push(code);
      for (const wake of closed) wake();
    },
  },
});

const front = serveFront({
  hostname: "127.0.0.1",
  port: 0,
  upstream: worker.url,
  shell: new Response("shell") as unknown as Bun.HTMLBundle,
  current: async () => ({ id: 1 }) as never,
  revision: { id: 1 } as never,
}).server;

const directory = await mkdtemp(join(tmpdir(), "velveteen-proxy-"));
const pairs = new Map<WebSocket, Bun.ServerWebSocket<WebSocket>>();
const earlyFrames = new Map<WebSocket, string[]>();

// Made at module scope, outside any test's clock.
const key = join(directory, "key.pem");
const certificate = join(directory, "certificate.pem");
const generated = await runWithHangGuard([
  "openssl",
  "req",
  "-x509",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-keyout",
  key,
  "-out",
  certificate,
  "-days",
  "1",
  "-subj",
  "/CN=localhost",
]);
if (generated.exitCode !== 0) throw new Error(generated.stderr.toString());
// Ends TLS and opens a plain socket to the front server, headers as the browser sent them.
const proxy = Bun.serve<WebSocket>({
  hostname: "127.0.0.1",
  port: 0,
  tls: {
    key: await Bun.file(key).text(),
    cert: await Bun.file(certificate).text(),
  },
  async fetch(request, server) {
    const url = new URL(request.url);
    const headers = Object.fromEntries(request.headers);
    const protocols = headers["sec-websocket-protocol"]?.split(", ") ?? [];
    for (const name of Object.keys(headers))
      if (/^(connection|upgrade|sec-websocket-)/.test(name))
        delete headers[name];
    headers["x-forwarded-proto"] = "https";
    const onward = new WebSocket(
      new URL(url.pathname + url.search, front.url.href.replace("http", "ws")),
      { headers, protocols } as never,
    );
    const early: string[] = [];
    onward.onmessage = ({ data }) => early.push(String(data));
    const opened = await new Promise<boolean>((resolve) => {
      onward.onopen = () => resolve(true);
      onward.onclose = () => resolve(false);
    });
    if (!opened) return new Response("refused", { status: 502 });
    const chosen = onward.protocol;
    server.upgrade(request, {
      data: onward,
      ...(chosen ? { headers: { "sec-websocket-protocol": chosen } } : {}),
    });
    onward.addEventListener("close", ({ code, reason }) =>
      pairs.get(onward)?.close(code, reason),
    );
    earlyFrames.set(onward, early);
    return undefined;
  },
  websocket: {
    open(socket) {
      const onward = socket.data;
      pairs.set(onward, socket);
      for (const frame of earlyFrames.get(onward) ?? []) socket.send(frame);
      onward.onmessage = ({ data }) => socket.send(String(data));
    },
    message(socket, message) {
      socket.data.send(message);
    },
    close(socket, code, reason) {
      socket.data.close(code, reason);
    },
  },
});

afterAll(async () => {
  await Promise.all([proxy.stop(true), front.stop(true), worker.stop(true)]);
  await rm(directory, { recursive: true, force: true });
});

/** A browser's socket to the proxy, with the Origin a page there would send. */
function browse(origin?: string) {
  const host = `localhost:${proxy.port}`;
  const socket = new WebSocket(`wss://${host}/live?room=1`, {
    headers: {
      origin: origin ?? `https://${host}`,
      cookie: "session=obviously-fake",
    },
    protocols: ["first", "second"],
    tls: { rejectUnauthorized: false },
  } as never);
  const frames: string[] = [];
  const waiting = new Set<() => void>();
  const ended = Promise.withResolvers<{ code: number; reason: string }>();
  socket.onmessage = ({ data }) => {
    frames.push(String(data));
    for (const wake of waiting) wake();
  };
  let closed = false;
  socket.onclose = ({ code, reason }) => {
    closed = true;
    ended.resolve({ code, reason });
    for (const wake of waiting) wake();
  };
  return {
    socket,
    host,
    ended: ended.promise,
    async frame(index: number) {
      while (frames.length <= index) {
        if (closed) throw new Error("The socket closed first");
        await new Promise<void>((resolve) => waiting.add(resolve));
      }
      return frames[index]!;
    },
  };
}

describe("velveteen dev forwarding a WebSocket", () => {
  test("carries cookies, Origin, Host and subprotocols through an HTTPS proxy", async () => {
    const browser = browse();
    const seen = JSON.parse(await browser.frame(0)) as Echo;

    expect(seen.path).toBe("/live?room=1");
    expect(seen.headers).toMatchObject({
      host: browser.host,
      origin: `https://${browser.host}`,
      cookie: "session=obviously-fake",
      "x-forwarded-proto": "https",
      "sec-websocket-protocol": "first, second",
    });
    expect(browser.socket.protocol).toBe("second");
    browser.socket.send("hello");
    expect(await browser.frame(1)).toBe("hello");
    browser.socket.send("close");
    expect(await browser.ended).toEqual({ code: 4001, reason: "asked" });
  });

  test("leaves a request from another site refused", async () => {
    const browser = browse("https://elsewhere.example.test");

    expect((await browser.ended).code).not.toBe(1000);
    // The Worker did the refusing, having been sent the other site's own Origin.
    expect(refused).toEqual(["https://elsewhere.example.test"]);
  });

  // A tab that navigates away closes with 1001.
  test.each([1000, 1001, 4002])(
    "tells the Worker a browser closed with %i",
    async (code) => {
      const browser = browse();
      await browser.frame(0);
      const before = closes.length;
      browser.socket.close(code, "left");
      while (closes.length === before)
        await new Promise<void>((resolve) => closed.add(resolve));

      expect(closes.at(-1)).toBe(code);
    },
  );
});

/**
 * The same front server with a real application behind it: the upstream admits an upgrade only
 * when the application does, so the headers the front server carries decide it.
 */
describe("velveteen dev forwarding a WebSocket to an application", () => {
  let application: Awaited<ReturnType<typeof createApplication>>;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const admitted = await application.fetch(request);
      if (admitted.status !== 200) return admitted;
      return server.upgrade(request) ? undefined : new Response("no");
    },
    websocket: {
      open(socket) {
        socket.send("live");
      },
      message() {},
    },
  });
  const served = serveFront({
    hostname: "127.0.0.1",
    port: 0,
    upstream: upstream.url,
    shell: new Response("shell") as unknown as Bun.HTMLBundle,
    current: async () => ({ id: 1 }) as never,
    revision: { id: 1 } as never,
  }).server;
  const publicOrigin = `http://localhost:${served.port}`;

  beforeAll(async () => {
    application = await createApplication({
      publicOrigin,
      generation: {
        directory,
        manifest: {
          version: 1,
          basePath: "",
          routing: { version: 1, nodes: [], routes: [] },
          client: {
            file: "client.js",
            url: "/client.js",
            stylesheets: [],
            nodes: {},
          },
          server: { file: "server.js", nodes: {} },
          routes: {},
          assets: [],
          outputs: [],
        },
      },
      registry: {
        manifest: { version: 1, nodes: [], routes: [] },
        nodes: [],
        Root: {} as never,
        render: () => ({ body: "", head: "" }),
      },
      mounts: { "/live": () => () => new Response("admitted") },
    });
  });
  afterAll(async () => {
    await Promise.all([served.stop(true), upstream.stop(true)]);
    await application.dispose();
  });

  /** Whether the socket carried the feed's first message, or was refused. */
  function connect(headers: Record<string, string>, host = "localhost") {
    const socket = new WebSocket(`ws://${host}:${served.port}/live`, {
      headers,
    } as never);
    const outcome = Promise.withResolvers<string>();
    socket.onmessage = ({ data }) => outcome.resolve(String(data));
    socket.onclose = () => outcome.resolve("refused");
    return outcome.promise.finally(() => socket.close());
  }

  test.each<[string, Record<string, string>]>([
    [
      "the page's own Origin and a cookie",
      { origin: publicOrigin, cookie: "a=1" },
    ],
    ["a browser saying same-origin", { "sec-fetch-site": "same-origin" }],
    ["neither header and no cookie", {}],
  ])("connects a live feed with %s", async (_name, headers) => {
    expect(await connect(headers)).toBe("live");
  });

  test.each<[string, Record<string, string>]>([
    ["another Origin", { origin: "https://elsewhere.example.test" }],
    ["a null Origin", { origin: "null" }],
    ["a cookie and neither header", { cookie: "a=1" }],
    [
      "a browser saying cross-site",
      { origin: publicOrigin, "sec-fetch-site": "cross-site" },
    ],
  ])("refuses a socket with %s", async (_name, headers) => {
    expect(await connect(headers)).toBe("refused");
  });

  test("refuses a socket opened at another host", async () => {
    expect(await connect({}, "127.0.0.1")).toBe("refused");
  });
});
