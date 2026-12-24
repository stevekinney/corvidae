/** A sign-in on `http://localhost` with the real session service, for the browser suite. */
import { MemoryStorage } from '@lostgradient/storage';

import { createSessions, storageSessions } from '../src/sessions.ts';

/** Serves the sign-in on `port`: `/sign-in` sets the cookie and `/who` reads it back. */
function serve(port: number): void {
  const sessions = createSessions({
    publicOrigin: `http://localhost:${port}`,
    cookieName: 'session',
    store: storageSessions(new MemoryStorage()),
  });
  Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/sign-in') {
        const { setCookie } = await sessions.start('person', 'passkey');
        return new Response('signed in', { headers: { 'set-cookie': setCookie } });
      }
      if (pathname === '/who') {
        const found = await sessions.lookup(request);
        return new Response(found?.session.personId ?? 'nobody');
      }
      return new Response('ready');
    },
  });
}

// `prepare` is what every package suite's harness answers; this one has nothing to build.
const [command, flag, value] = process.argv.slice(2);
if (command === 'serve' && flag === '--port' && Number.isInteger(Number(value)))
  serve(Number(value));
else if (command !== 'prepare')
  throw new Error('Usage: bun harness.ts prepare|serve --port <port>');
