/**
 * What a page sends as it goes, which a route cannot stand in for: Chromium lets a request a route
 * holds go on when its tab closes, and a request made from `pagehide` reaches no route.
 * `holdCallsTo` keeps one call of an operation on its way on a small server here, and passes it to
 * the host unless the browser dropped it, as a request that never arrived is lost; `noteDeletes`
 * notes in the tab what was deleted.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';

import { E2E_BASE_URL } from './e2e-constants.ts';

/** What the page's own headers were: the host reads them, and the browser asks before sending them. */
function forwardedHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      (name === 'content-type' || name.startsWith('x-')) && typeof value === 'string'
        ? [[name, value]]
        : [],
    ),
  );
}

const CROSS_ORIGIN = { 'access-control-allow-origin': '*' };

function preflight(headers: IncomingHttpHeaders, method: string): Record<string, string> {
  return {
    ...CROSS_ORIGIN,
    'access-control-allow-headers': headers['access-control-request-headers'] ?? '',
    'access-control-allow-methods': method,
  };
}

/** A server here on a port of its own, and the call that stops it. */
async function listen(server: Server): Promise<{ url: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port to listen on.');
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const SENT_DELETES = 'e2e-sent-deletes';

/**
 * Notes, in the tab's session storage, each delete under `path` that was sent to outlive the page,
 * by its last path segment, and answers the call that reads them back after a reload. A route sees
 * no request made from `pagehide`, and a guard over `fetch` that refuses one stops it before this.
 */
export async function noteDeletes(
  context: BrowserContext,
  path: string,
): Promise<(page: Page) => Promise<string[]>> {
  await context.addInitScript(
    ({ key, marker }) => {
      const send = window.fetch.bind(window);
      window.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : String(input);
          if (init?.method === 'DELETE' && init.keepalive === true && url.includes(marker)) {
            const noted = JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[];
            sessionStorage.setItem(key, JSON.stringify([...noted, url.split('/').at(-1)]));
          }
          return send(input, init);
        },
        { preconnect: window.fetch.preconnect },
      );
    },
    { key: SENT_DELETES, marker: path },
  );
  return (page) =>
    page.evaluate(
      (key) => (JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[]).toSorted(),
      SENT_DELETES,
    );
}

export type HeldCall = {
  /** Keeps the next call that reaches the server. */
  hold(): void;
  /** The kept call has reached the server, and waits. */
  readonly arrived: Promise<void>;
  /** Passes the waiting call on, and says whether the browser was still there to send it. */
  release(): Promise<'passed on' | 'dropped'>;
  close(): Promise<void>;
};

/** Sends `context`'s calls to `operation` by way of a server that can keep one of them. */
export async function holdCallsTo(context: BrowserContext, operation: string): Promise<HeldCall> {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<'passed on' | 'dropped'>();
  let holding = false;
  const holder = createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, preflight(request.headers, 'POST')).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const kept = holding;
    holding = false;
    if (kept) {
      let dropped = false;
      response.on('close', () => {
        dropped = !response.writableFinished;
      });
      arrived.resolve();
      await released.promise;
      if (dropped) {
        settled.resolve('dropped');
        return;
      }
    }
    const answer = await fetch(`${E2E_BASE_URL}/jsonrpc`, {
      method: 'POST',
      headers: forwardedHeaders(request.headers),
      body: Buffer.concat(chunks).toString('utf8'),
    });
    const body = await answer.text();
    if (kept) settled.resolve('passed on');
    response.writeHead(answer.status, { ...CROSS_ORIGIN, 'content-type': 'application/json' });
    response.end(body);
  });
  const server = await listen(holder);
  await context.addInitScript(
    ({ url, marker }) => {
      const send = window.fetch.bind(window);
      window.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const matches = typeof init?.body === 'string' && init.body.includes(marker);
          return send(matches ? url : input, init);
        },
        { preconnect: window.fetch.preconnect },
      );
    },
    { url: `${server.url}/jsonrpc`, marker: `"${operation}"` },
  );
  return {
    hold: () => {
      holding = true;
    },
    arrived: arrived.promise,
    release: () => {
      released.resolve();
      return settled.promise;
    },
    close: server.close,
  };
}
