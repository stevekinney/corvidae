/**
 * A `fetch` for a change that must arrive even when the person leaves the page before the answer:
 * the request is sent with `keepalive`, so the browser finishes it after the page is gone, while a
 * page that stays reads the answer and its errors as usual.
 *
 * A browser refuses a kept-alive request past either of two limits on those in flight: the Fetch
 * standard holds their bodies to 64 KiB together, and Chromium holds a page to 256 requests. A
 * request past either is sent as an ordinary one instead, so a large batch still arrives while the
 * page stays open.
 */
import type { Fetcher } from './bureau-client.ts';

const KEEPALIVE_LIMIT_BYTES = 64 * 1024;
const KEEPALIVE_LIMIT_REQUESTS = 256;

/** The kept-alive requests that are not yet answered, and the bytes of their bodies. */
let requestsInFlight = 0;
let bytesInFlight = 0;

/** Every body this application sends through here is JSON text, or there is none. */
const bytesOf = (body: BodyInit | null | undefined): number =>
  typeof body === 'string' ? new TextEncoder().encode(body).byteLength : 0;

/** `fetch` with `keepalive`, or an ordinary request when the kept-alive bodies are at their limit. */
export const outlivingFetch: Fetcher = async (input, init) => {
  const bytes = bytesOf(init?.body);
  if (
    requestsInFlight >= KEEPALIVE_LIMIT_REQUESTS ||
    bytesInFlight + bytes > KEEPALIVE_LIMIT_BYTES
  ) {
    return fetch(input, init);
  }
  requestsInFlight += 1;
  bytesInFlight += bytes;
  try {
    // No `await` comes before this call: a request made as the page goes must be made at once.
    return await fetch(input, { ...init, keepalive: true });
  } finally {
    requestsInFlight -= 1;
    bytesInFlight -= bytes;
  }
};
