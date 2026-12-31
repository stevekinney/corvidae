/**
 * A forget that is still on its way: the context's forgets go to a small server here, which keeps
 * the first one until `release` and then passes it to the host, unless the browser has dropped it,
 * as a request that never arrived is lost. A route cannot stand in for this: Chromium lets a
 * request a route holds go on when its tab closes.
 */
import type { BrowserContext } from '@playwright/test';
import { createServer, type IncomingHttpHeaders } from 'node:http';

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

export type HeldForget = {
  /** The first forget has reached the server, and waits. */
  readonly arrived: Promise<void>;
  /** Passes the waiting forget on, and says whether the browser was still there to send it. */
  release(): Promise<'passed on' | 'dropped'>;
  close(): Promise<void>;
};

export async function holdFirstForget(context: BrowserContext): Promise<HeldForget> {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<'passed on' | 'dropped'>();
  let holding = false;
  const server = createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      response
        .writeHead(204, {
          ...CROSS_ORIGIN,
          'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '',
          'access-control-allow-methods': 'POST',
        })
        .end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const first = !holding;
    holding = true;
    if (first) {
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
    if (first) settled.resolve('passed on');
    response.writeHead(answer.status, { ...CROSS_ORIGIN, 'content-type': 'application/json' });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port to hold on.');
  await context.addInitScript(
    (held) => {
      const send = window.fetch.bind(window);
      window.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const forget =
            typeof init?.body === 'string' && init.body.includes('"bureau.memory.forget"');
          return send(forget ? held : input, init);
        },
        { preconnect: window.fetch.preconnect },
      );
    },
    `http://127.0.0.1:${String(address.port)}/jsonrpc`,
  );
  return {
    arrived: arrived.promise,
    release: () => {
      released.resolve();
      return settled.promise;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
