/**
 * The one public origin an application answers at, and the one rule every write passes
 * (COR-3529). Nothing here reads a forwarded header: the host comes from the request's URL and
 * the scheme from `publicOrigin`, so a client cannot choose either.
 */
const loopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "[::1]" ||
  /^127\.\d+\.\d+\.\d+$/.test(hostname);

/** Exactly an HTTPS origin or an HTTP loopback origin, as `new URL(value).origin` writes it. */
export function assertPublicOrigin(value: string): void {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url === undefined ||
    url.origin !== value ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && loopback(url.hostname))
    )
  )
    throw new TypeError(
      `publicOrigin must be exactly an HTTPS origin or an HTTP loopback origin, such as https://example.com or http://localhost:8787, not ${JSON.stringify(value)}`,
    );
}

export type Addressed =
  { foreign: false; request: Request; url: URL } | { foreign: true; url: URL };

/**
 * Place a request at the public origin. One that differs only by scheme, as behind a proxy that
 * ends HTTPS, is rewritten to it; one for another host is `foreign`. `undefined` when the request
 * names no host at all, as one without a `Host` header does under `Bun.serve`.
 */
export function addressRequest(
  request: Request,
  publicOrigin: string,
): Addressed | undefined {
  if (!URL.canParse(request.url)) return undefined;
  const url = new URL(request.url);
  if (url.origin === publicOrigin) return { foreign: false, request, url };
  // Setting the scheme drops a port that is the new scheme's default, such as `:443`.
  url.protocol = new URL(publicOrigin).protocol;
  return url.origin === publicOrigin
    ? { foreign: false, request: new Request(url, request), url }
    : { foreign: true, url };
}

/** Each entry of `Upgrade` is a protocol's name, with or without a version after a slash. */
const isUpgrade = (request: Request) =>
  request.headers
    .get("upgrade")
    ?.split(",")
    .some(
      (entry) => entry.split("/")[0]!.trim().toLowerCase() === "websocket",
    ) ?? false;

/** A request that is neither a write nor a WebSocket upgrade needs no proof of where it is from. */
export const isRead = (request: Request): boolean =>
  ["GET", "HEAD", "OPTIONS"].includes(request.method) && !isUpgrade(request);

/**
 * `Sec-Fetch-Site: same-origin` passes; without that header, an `Origin` equal to the public
 * origin; without either, a request that carries no `Cookie` header. A header that is present
 * counts, whatever it holds, so an empty one is refused.
 */
export function allowsWrite(request: Request, publicOrigin: string): boolean {
  if (isRead(request)) return true;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  const origin = request.headers.get("origin");
  if (origin !== null) return origin === publicOrigin;
  return !request.headers.has("cookie");
}

export const writeRefusal = (publicOrigin: string): string =>
  `Forbidden: a write must come from ${publicOrigin}. A browser proves that with Sec-Fetch-Site or Origin; a client that sends neither must send no Cookie header.`;
