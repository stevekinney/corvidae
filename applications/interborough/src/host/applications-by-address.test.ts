import { createApplication } from '@lostgradient/velveteen/server';
import { expect, test } from 'bun:test';

import { openAtAddresses } from './applications-by-address.ts';

const shared = {
  origin: 'https://settings.example',
  matches: (request: Request) => request.headers.get('host') === 'settings.example',
  publicRequest(request: Request) {
    const url = new URL(request.url);
    url.protocol = 'https:';
    url.host = 'settings.example';
    return new Request(url, request);
  },
};

/** A real application with no routes, so each answer names the address it was opened for. */
const open = (opened: string[]) => async (publicOrigin: string) => {
  opened.push(publicOrigin);
  return createApplication({
    publicOrigin,
    generation: {
      directory: import.meta.dir,
      manifest: {
        version: 1,
        basePath: '',
        routing: { version: 1, nodes: [], routes: [] },
        client: { file: 'client.js', url: '/client.js', stylesheets: [], nodes: {} },
        server: { file: 'server.js', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    },
    registry: {
      manifest: { version: 1, nodes: [], routes: [] },
      nodes: [],
      Root: {} as never,
      render: () => ({ body: '', head: '' }),
    },
    hooks: { handle: ({ event }) => new Response(event.url.origin) },
  });
};

/** A request as `Bun.serve` hands it over: its URL names the host the client sent. */
const arriving = (host: string) =>
  new Request(`http://${host}/_assets/absent.js`, { headers: { host } });

test('answers the loopback listener and the shared address with their own applications', async () => {
  const opened: string[] = [];
  const applications = await openAtAddresses(open(opened), { shared });
  try {
    expect(opened).toEqual(['https://settings.example']);
    await applications.listen(7234);
    expect(opened).toEqual(['https://settings.example', 'http://127.0.0.1:7234']);
    // One application would answer 421 to one of these.
    for (const [host, origin] of [
      ['127.0.0.1:7234', 'http://127.0.0.1:7234'],
      ['settings.example', 'https://settings.example'],
    ] as const) {
      const response = await applications.fetch(arriving(host));
      expect([response.status, await response.text()]).toEqual([200, origin]);
    }
  } finally {
    await applications.dispose();
  }
});

test('opens only its own address in hosted mode', async () => {
  const opened: string[] = [];
  const applications = await openAtAddresses(open(opened), {
    hosted: 'https://interborough.example',
  });
  try {
    await applications.listen(7234);
    expect(opened).toEqual(['https://interborough.example']);
    const response = await applications.fetch(new Request('http://interborough.example/anything'));
    expect(await response.text()).toBe('https://interborough.example');
  } finally {
    await applications.dispose();
  }
});

test('disposes a host that stops before it listens', async () => {
  const applications = await openAtAddresses(open([]), {});
  const waiting = applications.fetch(arriving('127.0.0.1:7234'));
  await applications.dispose();
  const response = await waiting;
  expect(response.status).toBe(503);
});
