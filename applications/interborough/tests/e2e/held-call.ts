/**
 * What a page sends as it goes, which a route cannot stand in for: Chromium lets a request a route
 * holds go on when its tab closes, and a request made from `pagehide` reaches no route.
 * `holdCallsTo` keeps one call of an operation, or one request to an address, on its way on a small
 * server here, and passes it to the host unless the browser dropped it, as a request that never
 * arrived is lost; `leaveBy` leaves the page each way that takes its document with it; `noteDeletes`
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

/** The ways of leaving a page that take its document, and every ordinary request of it, with them. */
export const WAYS_TO_LEAVE = ['a link', 'a reload', 'a closed tab'] as const;
export type WayToLeave = (typeof WAYS_TO_LEAVE)[number];

/** Starts leaving `page` by `way`, as a person does: a page that asks first is asked, and may stay. */
export async function startLeavingBy(page: Page, way: WayToLeave): Promise<void> {
  switch (way) {
    case 'a link':
      await page.evaluate(() => {
        const link = document.createElement('a');
        link.href = 'about:blank';
        link.textContent = 'Leave';
        document.body.prepend(link);
        // After this call has answered, so a page that asks first does not hold it.
        setTimeout(() => link.click());
      });
      return;
    case 'a reload':
      await page.evaluate(() => void setTimeout(() => location.reload()));
      return;
    case 'a closed tab':
      await page.close({ runBeforeUnload: true });
  }
}

/**
 * Leaves `page` by `way`, and waits until its document is gone. A page that asks first holds a link
 * and a reload here; a closed tab closes unasked, because WebKit, asked to run `beforeunload`, never
 * closes a page that has nothing to ask.
 */
export async function leaveBy(page: Page, way: WayToLeave): Promise<void> {
  if (way === 'a closed tab') {
    await page.close();
    return;
  }
  const gone = way === 'a link' ? page.waitForURL('about:blank') : page.waitForEvent('load');
  await startLeavingBy(page, way);
  await gone;
}

/** How a call ends that never reached the host. */
export type CallFailure = 'a server error' | 'a dropped connection';

export type HeldCall = {
  /** Keeps the next call that reaches the server. */
  hold(): void;
  /** The kept call has reached the server, and waits. */
  readonly arrived: Promise<void>;
  /** Passes the waiting call on, and says whether the browser was still there to send it. */
  release(): Promise<'passed on' | 'dropped'>;
  /** Passes neither the waiting call on nor any after it: each ends this way instead. */
  fail(how: CallFailure): void;
  /** Where the calls are sent, as the browser names it when one fails. */
  readonly url: string;
  /** The body of every call that has reached the server so far, in the order they came. */
  readonly bodies: readonly string[];
  close(): Promise<void>;
};

/**
 * Sends `context`'s calls to `target` by way of a server that can keep one of them. The target is an
 * operation's name (`bureau.memory.forget`), or, when it starts with a slash, the end of an address
 * (`/unskip`). `origin` is the host the calls are for.
 */
export async function holdCallsTo(
  context: BrowserContext,
  target: string,
  origin: string = E2E_BASE_URL,
): Promise<HeldCall> {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<'passed on' | 'dropped'>();
  const bodies: string[] = [];
  let holding = false;
  let failing: CallFailure | undefined;
  const holder = createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, preflight(request.headers, 'POST')).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const sent = Buffer.concat(chunks).toString('utf8');
    bodies.push(sent);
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
    if (failing === 'a dropped connection') {
      request.socket.destroy();
      return;
    }
    if (failing === 'a server error') {
      response.writeHead(500, { ...CROSS_ORIGIN, 'content-type': 'application/json' });
      const error = { code: -32603, message: 'Failed on purpose.' };
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error }));
      return;
    }
    const answer = await fetch(`${origin}${request.url ?? ''}`, {
      method: 'POST',
      headers: forwardedHeaders(request.headers),
      body: sent,
    });
    const body = await answer.text();
    if (kept) settled.resolve('passed on');
    response.writeHead(answer.status, { ...CROSS_ORIGIN, 'content-type': 'application/json' });
    response.end(body);
  });
  const server = await listen(holder);
  await context.addInitScript(
    ({ to, isAddress, wanted }) => {
      const send = window.fetch.bind(window);
      window.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const address = new URL(input instanceof Request ? input.url : input, location.href);
          const matches = isAddress
            ? address.pathname.endsWith(wanted)
            : typeof init?.body === 'string' && init.body.includes(`"${wanted}"`);
          return send(matches ? `${to}${address.pathname}` : input, init);
        },
        { preconnect: window.fetch.preconnect },
      );
    },
    { to: server.url, isAddress: target.startsWith('/'), wanted: target },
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
    fail: (how) => {
      failing = how;
      released.resolve();
    },
    url: server.url,
    bodies,
    close: server.close,
  };
}
