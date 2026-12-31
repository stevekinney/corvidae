/** A sign-in on `http://localhost` with the real session and passkey services, for the browser suite. */
import { MemoryStorage } from '@lostgradient/storage';

import { sqliteBinding } from '../src/fixtures/sqlite-binding.test-support.ts';
import { migrations, passkeys } from '../src/passkeys.ts';
import { createSessions, storageSessions } from '../src/sessions.ts';
import { d1Database } from '../src/sql/d1.ts';
import { migrate } from '../src/sql/index.ts';

/** Where the passkey routes are. Nothing in the package may assume `/auth`. */
const MOUNT = '/members/access';

/** Buttons for every browser function, which write what came of it into the page. */
const PAGE = `<!doctype html>
<html lang="en">
  <title>Passkeys</title>
  <label>Invite code <input id="invite" /></label>
  <label>Name <input id="name" autocomplete="username webauthn" /></label>
  <button id="join">Join</button>
  <button id="add">Add a passkey</button>
  <button id="sign-in">Sign in</button>
  <button id="stop">Stop</button>
  <button id="autofill">Offer passkeys</button>
  <button id="removed">Forget the passkey</button>
  <p id="button-result"></p>
  <p id="autofill-result"></p>
  <script type="module">
    import * as passkeys from '/browser.js';
    const element = (id) => document.getElementById(id);
    const actions = (route) => ({
      optionsAction: '${MOUNT}/passkey' + route + '/options',
      verifyAction: '${MOUNT}/passkey' + route + '/verify',
    });
    const show = (id, run) => async () => {
      element(id).textContent = 'waiting';
      element(id).textContent = JSON.stringify((await run()) ?? 'done');
    };
    let ending;
    const on = (id, result, run) => element(id).addEventListener('click', show(result, run));
    on('join', 'button-result', () =>
      passkeys.joinWithPasskey({ ...actions('/join'), inviteCode: element('invite').value }));
    on('add', 'button-result', () => passkeys.addPasskey(actions('/add')));
    on('sign-in', 'button-result', () => {
      ending = new AbortController();
      return passkeys.signInWithPasskey({ ...actions(''), signal: ending.signal });
    });
    element('stop').addEventListener('click', () => ending.abort());
    on('autofill', 'autofill-result', () =>
      passkeys.signInWithPasskey({ ...actions(''), autofill: true }));
    on('removed', 'button-result', async () => {
      const response = await fetch('/passkey-id');
      await passkeys.passkeyRemoved({ relyingPartyId: 'localhost', id: await response.text() });
    });
  </script>
</html>`;

/**
 * Serves on `port`: `/sign-in` sets a session cookie, `/who` reads it back, `/passkeys` is the page
 * above, and `/invite` and `/passkey-id` give a case what a person would copy from elsewhere.
 */
async function serve(port: number): Promise<void> {
  const origin = `http://localhost:${port}`;
  const storage = new MemoryStorage();
  const database = d1Database(sqliteBinding());
  await migrate(database, migrations('sqlite'));
  const sessions = createSessions({
    publicOrigin: origin,
    cookieName: 'session',
    store: storageSessions(storage),
  });
  const service = passkeys({
    database,
    storage,
    sessions,
    origin,
    relyingParty: { id: 'localhost', name: 'App' },
    passkeyName: () => 'Passkey',
  });
  const handlers = new Map(Object.entries(service.handlers));
  const built = await Bun.build({
    entrypoints: [new URL('../src/browser.ts', import.meta.url).pathname],
    target: 'browser',
  });
  const script = await built.outputs[0].text();

  Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith(MOUNT)) {
        const handler = handlers.get(pathname.slice(MOUNT.length));
        return handler ? handler(request) : new Response('not found', { status: 404 });
      }
      switch (pathname) {
        case '/sign-in': {
          const { setCookie } = await sessions.start('person', 'passkey');
          return new Response('signed in', { headers: { 'set-cookie': setCookie } });
        }
        case '/who': {
          const found = await sessions.lookup(request);
          return new Response(found?.session.personId ?? 'nobody');
        }
        case '/passkeys':
          return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
        case '/browser.js':
          return new Response(script, { headers: { 'content-type': 'text/javascript' } });
        case '/invite': {
          const { code } = await service.createInvite({ expiresAt: Date.now() + 60_000 });
          return new Response(code);
        }
        case '/passkey-id': {
          const found = await sessions.lookup(request);
          const listed = await service.listPasskeys(found!.session.personId);
          return new Response(listed[0].id);
        }
        default:
          return new Response('ready');
      }
    },
  });
}

// `prepare` is what every package suite's harness answers; this one has nothing to build.
const [command, flag, value] = process.argv.slice(2);
if (command === 'serve' && flag === '--port' && Number.isInteger(Number(value)))
  await serve(Number(value));
else if (command !== 'prepare')
  throw new Error('Usage: bun harness.ts prepare|serve --port <port>');
