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

/** What one request finds: by the service, and by the name and value `event.cookies` reads. */
type Found = { personId: string | null; cookie: string | null };

let application: Awaited<ReturnType<typeof createApplication>>;
let own: string;
let other: string;

beforeAll(async () => {
  const start = async (personId: string) => {
    const { setCookie } = await sessions.start(personId, 'passkey');
    return setCookie.split(';', 1)[0].slice('__Host-app='.length);
  };
  own = await start('ada');
  other = await start('grace');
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
          personId: answer?.session.personId ?? null,
          cookie: event.cookies.get('__Host-app') ?? null,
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

/** The person each request finds, and whose secret `event.cookies` reads under the name. */
async function lookUp(cookie: string) {
  const response = await application.fetch(new Request(`${origin}/`, { headers: { cookie } }));
  expect(response.status).toBe(200);
  return (await response.json()) as { original: Found; nested: Found };
}

const values = [
  ['an encoded ;', (secret: string) => `a%3B%20__Host-app=${secret}`],
  ['an encoded ; and =', (secret: string) => `a%3B__Host-app%3D${secret}`],
  ['an encoded ,', (secret: string) => `a%2C__Host-app=${secret}`],
  ['a raw ,', (secret: string) => `a,__Host-app=${secret}`],
  ['a raw =', (secret: string) => `=__Host-app=${secret}`],
  ['an encoded %', (secret: string) => `a%253B%20__Host-app=${secret}`],
  ['a raw %', (secret: string) => `%;x=%3B__Host-app=${secret}`],
  ['a value that is not UTF-8', (secret: string) => `%FF%3B__Host-app=${secret}`],
  ['an encoded quote', (secret: string) => `%22a%3B__Host-app=${secret}%22`],
  ['a raw quote', (secret: string) => `"a __Host-app=${secret}"`],
  ['an encoded space', (secret: string) => `a%20__Host-app=${secret}`],
  ['a raw space', (secret: string) => `a __Host-app=${secret}`],
  ['an encoded line break', (secret: string) => `a%0D%0A__Host-app=${secret}`],
  ['an encoded non-ASCII character', (secret: string) => `%E6%97%A5%3B__Host-app=${secret}`],
  ['a raw non-ASCII character', (secret: string) => `\u00c3\u00a9__Host-app=${secret}`],
] as const;

for (const [name, value] of values)
  test(`${name} in another cookie's value leaves the session as it is`, async () => {
    const theme = `theme=${value(other)}`;
    const nobody = { personId: null, cookie: null };
    const ada = { personId: 'ada', cookie: own };
    expect(await lookUp(theme)).toEqual({ original: nobody, nested: nobody });
    for (const header of [`${theme}; __Host-app=${own}`, `__Host-app=${own}; ${theme}`])
      expect(await lookUp(header)).toEqual({ original: ada, nested: ada });
  });

for (const [name, wire] of [
  ['a no-break space before', '\u00a0__Host-app'],
  ['a no-break space after', '__Host-app\u00a0'],
  ['a next-line control before', '\u0085__Host-app'],
  ['a vertical tab before', '\v__Host-app'],
  ['a form feed before', '\f__Host-app'],
  ['a letter whose last byte is 0xA0 before', '\u00c3\u00a0__Host-app'],
  ['a byte order mark before', '\u00ef\u00bb\u00bf__Host-app'],
] as const)
  test(`a name with ${name} it is the same cookie on both requests`, async () => {
    const cookie = `${wire}=${other}`;
    for (const [header, read] of [
      [`x=1; ${cookie}; y=1`, null],
      [`x=1; ${cookie}; __Host-app=${own}`, own],
      [`x=1; __Host-app=${own}; ${cookie}; y=1`, own],
    ] as const) {
      const { original, nested } = await lookUp(header);
      expect(original.cookie).toBe(read);
      expect(nested).toEqual(original);
    }
  });

test('two cookies of one name answer the same on both requests', async () => {
  const { original, nested } = await lookUp(`__Host-app=${own}; __Host-app=${other}`);
  expect(original).toEqual({ personId: null, cookie: own });
  expect(nested).toEqual(original);
});
