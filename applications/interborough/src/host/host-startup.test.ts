/**
 * The listener answers before `startHost` returns, so whatever the host does in between must not
 * leave a write unanswered (COR-3529). The document opener is given the loopback origin in that
 * interval, which is what lets these cases post to the host from inside it.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost } from './host.ts';

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const bureauRoute = [['/bureau/jsonrpc', 'bureau.reviews.list']] as const;
const bothRoutes = [...bureauRoute, ['/jsonrpc', 'rpc.discover']] as const;

/** A POST with a body for Bureau's handler, and one for the engine relay. */
async function post(
  origin: string,
  routes: readonly (readonly [path: string, method: string])[] = bothRoutes,
): Promise<string[]> {
  const outcomes: string[] = [];
  for (const [path, method] of routes) {
    const response = await fetch(new URL(path, origin), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
    });
    const text = await response.text();
    outcomes.push(`${path} ${response.status} ${text.includes('"result"') ? 'result' : text}`);
  }
  return outcomes;
}

const answered = ['/bureau/jsonrpc 200 result', '/jsonrpc 200 result'];

test('answers a write while its documents open, after start and after a restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-startup-home-'));
  homes.push(home);
  for (const start of ['first start', 'restart']) {
    let duringStart: string[] | undefined;
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      openDocumentCandidate: async (publicOrigin) => {
        // Bureau's route only: the relay holds a write until the engine is up, so it cannot fail here.
        duringStart = await post(publicOrigin, bureauRoute);
        return { fetch: () => new Response('page'), dispose: async () => {} };
      },
    });
    try {
      expect(duringStart, `while opening documents, ${start}`).toEqual(answered.slice(0, 1));
      for (let attempt = 0; attempt < 3; attempt++)
        expect(await post(host.url.origin), `after ${start}`).toEqual(answered);
    } finally {
      await host.close();
    }
  }
});
