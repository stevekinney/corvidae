/**
 * Which `Origin` the MCP endpoint answers. It holds no credentials and no private data, so any
 * well-formed `https:` origin may read it, and a page on the caller's own machine may too. What it
 * refuses is the origin of an attack on a local server: `null`, a plain `http:` page elsewhere,
 * and a value that is not an origin at all. A request with no `Origin` is not from a browser page.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '[::1]']);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname) || /^127(?:\.\d{1,3}){3}$/u.test(hostname);
}

/** Whether the request's `Origin` header (`null` when it carries none) may use the endpoint. */
export function originAllowed(header: string | null): boolean {
  if (header === null) return true;
  let origin: URL;
  try {
    origin = new URL(header);
  } catch {
    return false;
  }
  // An origin is `scheme://host[:port]` and nothing more: a path, a query, credentials or an
  // upper-case scheme means the value is not one a browser sends.
  if (origin.origin !== header || origin.hostname === '') return false;
  if (origin.protocol === 'https:') return true;
  return origin.protocol === 'http:' && isLoopbackHost(origin.hostname);
}
