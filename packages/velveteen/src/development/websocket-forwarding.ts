/**
 * WebSocket upgrades on the development server, carried on to the Worker: each browser socket is
 * paired with one socket to Wrangler, opened with the browser's own headers.
 */

type Frame = string | Buffer<ArrayBuffer> | ArrayBuffer;

type CloseDetails = { code: number; reason: string };

/** The two ends of one forwarded socket, and what arrived before the browser's end was open. */
export type Pairing = {
  worker: WebSocket;
  early: Frame[];
  browser?: Bun.ServerWebSocket<Pairing>;
  closed?: CloseDetails;
};

/** Headers that belong to one connection. The socket to the Worker makes its own. */
const connectionHeaders = [
  "connection",
  "upgrade",
  "sec-websocket-accept",
  "sec-websocket-extensions",
  "sec-websocket-key",
  "sec-websocket-protocol",
  "sec-websocket-version",
];

/** 1005 and 1006 describe a close that carried no code, so neither can be sent. */
function close(
  socket: { close(code?: number, reason?: string): void },
  { code, reason }: CloseDetails,
) {
  const sendable = code === 1000 || (code >= 1001 && code <= 4999);
  if (sendable && code !== 1005 && code !== 1006) socket.close(code, reason);
  else socket.close();
}

/** Opens the Worker's socket. Resolves `undefined` when the Worker refuses the upgrade. */
async function openWorkerSocket(
  target: URL,
  headers: Record<string, string>,
  protocols: string[],
): Promise<Pairing | undefined> {
  // Bun's client takes headers, and sends the Host and Origin it is given.
  const worker = new WebSocket(target, { headers, protocols } as never);
  worker.binaryType = "arraybuffer";
  const pairing: Pairing = { worker, early: [] };
  const opened = Promise.withResolvers<boolean>();
  worker.addEventListener("open", () => opened.resolve(true));
  worker.addEventListener("message", ({ data }) => {
    if (pairing.browser) pairing.browser.send(data as Frame);
    else pairing.early.push(data as Frame);
  });
  worker.addEventListener("close", ({ code, reason }) => {
    opened.resolve(false);
    pairing.closed = { code, reason };
    if (pairing.browser) close(pairing.browser, pairing.closed);
  });
  return (await opened.promise) ? pairing : undefined;
}

/**
 * Forwards one upgrade request. The Worker sees the Host, Origin, cookies and subprotocols the
 * browser sent, so its own checks decide: nothing here makes a request from another site look
 * like the application's.
 */
export async function forwardWebSocket(
  request: Request,
  server: Bun.Server<Pairing>,
  upstream: URL,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  for (const name of connectionHeaders) headers.delete(name);
  headers.set("host", url.host);
  const target = new URL(url.pathname + url.search, upstream);
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
  const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);

  const pairing = await openWorkerSocket(
    target,
    Object.fromEntries(headers),
    protocols,
  );
  if (!pairing)
    return new Response("The Worker refused the WebSocket", { status: 502 });
  const chosen = pairing.worker.protocol;
  const upgraded = server.upgrade(request, {
    data: pairing,
    ...(chosen ? { headers: { "sec-websocket-protocol": chosen } } : {}),
  });
  if (upgraded) return undefined;
  pairing.worker.close();
  return new Response("Not a WebSocket upgrade", { status: 400 });
}

/** The browser's end of each forwarded socket. */
export const forwardedSockets: Bun.WebSocketHandler<Pairing> = {
  open(browser) {
    const pairing = browser.data;
    pairing.browser = browser;
    for (const frame of pairing.early.splice(0)) browser.send(frame);
    if (pairing.closed) close(browser, pairing.closed);
  },
  message(browser, message) {
    browser.data.worker.send(message);
  },
  close(browser, code, reason) {
    const { worker } = browser.data;
    if (worker.readyState === WebSocket.OPEN) close(worker, { code, reason });
  },
};
