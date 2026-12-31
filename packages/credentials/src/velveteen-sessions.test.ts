/** A session lookup answers the same for a Velveteen request and for the requests it makes. */
import { MemoryStorage } from '@lostgradient/storage';
import { createApplication } from '@lostgradient/velveteen/server';
import { afterAll, beforeAll, expect, test } from 'bun:test';

import { createSessions, storageSessions } from './sessions.ts';

const origin = 'https://app.test';
const manifest = { version: 1 as const, nodes: [], routes: [] };
const storage = new MemoryStorage();
const sessions = createSessions({
  publicOrigin: origin,
  cookieName: 'app',
  store: storageSessions(storage),
});

/** The `Cookie` header one request holds, and the person the service finds for it. */
type Found = { header: string | null; personId: string | null };

let application: Awaited<ReturnType<typeof createApplication>>;
let session: string;

beforeAll(async () => {
  const { setCookie } = await sessions.start('ada', 'passkey');
  session = setCookie.split(';', 1)[0];
  application = await createApplication({
    publicOrigin: origin,
    generation: {
      directory: '/tmp/velveteen-sessions',
      manifest: {
        version: 1,
        basePath: '',
        routing: manifest,
        client: { file: 'client.js', url: '/client.js', stylesheets: [], nodes: {} },
        server: { file: 'server.js', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    },
    registry: { manifest, nodes: [], Root: {} as never, render: () => ({ body: '', head: '' }) },
    hooks: {
      async handle({ event }) {
        const answer = await sessions.lookup(event.request);
        const found: Found = {
          header: event.request.headers.get('cookie'),
          personId: answer?.session.personId ?? null,
        };
        if (event.url.pathname === '/nested') return Response.json(found);
        const response = await event.fetch('/nested');
        const nested = (await response.json()) as Found;
        return Response.json({ original: found, nested });
      },
    },
  });
});

afterAll(async () => {
  await application.dispose();
  storage[Symbol.dispose]();
});

for (const [name, cookie] of [
  ['an ordinary cookie', 'theme=dark'],
  ['an encoded ;', 'theme=a%3B%20b'],
  ['an encoded line break', 'theme=a%0D%0Ab'],
  ['an encoded non-ASCII character', 'theme=%E6%97%A5'],
  ['a value that is not valid percent-encoding', 'theme=100%'],
  ['a name after a no-break space', '\u00a0theme=1'],
] as const)
  test(`${name} beside a session, and without one, answers the same on both requests`, async () => {
    for (const [header, personId] of [
      [`x=1; ${cookie}; ${session}`, 'ada'],
      [`x=1; ${cookie}; y=1`, null],
    ] as const) {
      const response = await application.fetch(
        new Request(`${origin}/`, { headers: { cookie: header } }),
      );
      expect(response.status).toBe(200);
      const found: Found = { header, personId };
      expect(await response.json()).toEqual({ original: found, nested: found });
    }
  });
