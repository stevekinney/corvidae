/**
 * The server a developer's browser talks to. Bun's development server answers for the browser
 * bundle and its hot updates; every other request goes on to the Worker in Wrangler.
 */
import { eventsPath } from "./client-files.ts";
import {
  failureDocument,
  readShellTags,
  rewriteDocument,
  type Revision,
} from "./documents.ts";
import {
  forwardedSockets,
  forwardWebSocket,
  type Pairing,
} from "./websocket-forwarding.ts";

const shellPath = "/__velveteen/client";

export function serveFront(options: {
  hostname: string;
  port: number;
  upstream: URL;
  shell: Bun.HTMLBundle;
  /** Bring the Worker up to date with the sources and say where that left the session. */
  current: () => Promise<Revision>;
  revision: Revision;
}) {
  const listeners = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let revision = options.revision;
  const frame = () => encoder.encode(`data: ${JSON.stringify(revision)}\n\n`);

  function events(): Response {
    let listener: ReadableStreamDefaultController<Uint8Array>;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          listener = controller;
          listeners.add(controller);
          controller.enqueue(frame());
        },
        cancel() {
          listeners.delete(listener);
        },
      }),
      {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        },
      },
    );
  }

  async function proxy(request: Request, url: URL, origin: URL) {
    const state = url.pathname.startsWith("/_assets/")
      ? revision
      : await options.current();
    const acceptsDocument = request.headers
      .get("accept")
      ?.includes("text/html");
    if (state.error && acceptsDocument) return failureDocument(state);
    const headers = new Headers(request.headers);
    // The Worker answers at its public origin only, and checks each write against it.
    headers.set("host", url.host);
    headers.set("accept-encoding", "identity");
    const response = await fetch(
      new URL(url.pathname + url.search, options.upstream),
      {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
        signal: request.signal,
      },
    );
    if (
      !acceptsDocument ||
      !response.headers.get("content-type")?.startsWith("text/html")
    )
      return response;
    // Bun renames the bundle on every update, so each document asks for the shell's tags afresh.
    const shell = await fetch(new URL(shellPath, origin));
    const shellText = await shell.text();
    const tags = readShellTags(shellText);
    // Without a bundle, Bun's answer is its own error page, which updates once the code compiles.
    if (!tags)
      return new Response(shellText, {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    return rewriteDocument(response, tags, state);
  }

  const server = Bun.serve<Pairing>({
    hostname: options.hostname,
    port: options.port,
    // Event streams stay open between edits.
    idleTimeout: 0,
    development: { hmr: true, console: false },
    routes: { [shellPath]: options.shell },
    websocket: forwardedSockets,
    fetch(request, self) {
      const url = new URL(request.url);
      if (url.pathname === eventsPath) return events();
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket")
        return forwardWebSocket(request, self, options.upstream);
      return proxy(request, url, self.url);
    },
  });

  return {
    server,
    publish(next: Revision) {
      revision = next;
      for (const listener of listeners) {
        try {
          listener.enqueue(frame());
        } catch {
          // The browser went away without cancelling its stream.
          listeners.delete(listener);
        }
      }
    },
  };
}
