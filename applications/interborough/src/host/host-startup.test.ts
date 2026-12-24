/**
 * What a start has done by the time it opens its documents, which comes after the listener is up.
 * The document opener is given the loopback origin in that interval, which is what lets these cases
 * post to the host from inside it (COR-3529).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost } from './host.ts';

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function temporaryHome(): Promise<{ INTERBOROUGH_HOME: string }> {
  const home = await mkdtemp(join(tmpdir(), 'interborough-startup-home-'));
  homes.push(home);
  return { INTERBOROUGH_HOME: home };
}

const documents = async () => ({ fetch: () => new Response('page'), dispose: async () => {} });

/** A write with a body for Bureau's handler, the route that refused while a start was under way. */
async function writeToBureau(origin: string): Promise<string> {
  const response = await fetch(new URL('/bureau/jsonrpc', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'bureau.reviews.list', params: {} }),
  });
  const text = await response.text();
  return `${response.status} ${text.includes('"result"') ? 'result' : text}`;
}

describe('a write to Bureau while the documents open', () => {
  for (const [name, startsBefore] of [
    ['is answered on a first start', 0],
    ['is answered on a restart', 1],
  ] as const) {
    test(name, async () => {
      const environment = await temporaryHome();
      for (let start = 0; start < startsBefore; start++) {
        const earlier = await startHost({
          environment,
          port: 0,
          openDocumentCandidate: documents,
        });
        await earlier.close();
      }

      let answer: string | undefined;
      const host = await startHost({
        environment,
        port: 0,
        openDocumentCandidate: async (publicOrigin) => {
          answer = await writeToBureau(publicOrigin);
          return documents();
        },
      });
      await host.close();
      expect(answer).toBe('200 result');
    });
  }
});

test('records no start for one whose documents failed to open', async () => {
  const environment = await temporaryHome();
  const failed = startHost({
    environment,
    port: 0,
    openDocumentCandidate: async () => {
      throw new Error('The documents did not open.');
    },
  });
  expect(await failed.catch((error: unknown) => String(error))).toContain('did not open');

  const host = await startHost({ environment, port: 0, openDocumentCandidate: documents });
  try {
    const page = await host.bureau.audit.query({ limit: 100 });
    expect(page.records.filter((record) => record.type === 'host.started')).toHaveLength(1);
  } finally {
    await host.close();
  }
});
