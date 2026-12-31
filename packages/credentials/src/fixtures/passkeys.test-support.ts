/**
 * The cases every database passes: in workerd on D1, and under Bun on Postgres and SQLite. Each
 * name starts with the acceptance criterion it shows.
 */
import { describe, expect, test } from 'bun:test';

import {
  addWayIn,
  removeWayIn,
  startVerifiedSession,
  type PasskeyRoute,
  type PasskeysOptions,
  type StartSession,
} from '../passkeys.ts';
import { createSessions, originCookie, storageSessions } from '../sessions.ts';
import { guard } from '../sql/index.ts';
import {
  conflict,
  createWorld,
  failing,
  MINUTE,
  ORIGIN,
  racing,
  RELYING_PARTY,
  sessionCookie,
  tablesOf,
  type PasskeyEnvironment,
  type World,
} from './passkey-world.test-support.ts';
import {
  AUTHENTICATOR_ID,
  createSoftwarePasskey,
  type Ceremony,
} from './software-authenticator.test-support.ts';
import { failureOf, statement } from './sql.test-support.ts';

const COOKIE = originCookie(ORIGIN, 'app_passkey');
const JSON_ROUTES = [
  '/passkey/options',
  '/passkey/verify',
  '/passkey/join/options',
  '/passkey/join/verify',
  '/passkey/add/options',
  '/passkey/add/verify',
] as const;
const ROUTES = [...JSON_ROUTES, '/passkeys/remove', '/recovery'] as const;
/** The columns of each table. Released, they never change; a later migration may add to them. */
const COLUMNS = {
  credentials_guard: ['passed'],
  credentials_invites: ['code_hash', 'created_at', 'expires_at', 'id', 'person_id', 'used_at'],
  credentials_migrations: ['applied_at', 'id'],
  credentials_passkeys: [
    'authenticator_id',
    'created_at',
    'credential_id',
    'last_used_at',
    'person_id',
    'public_key',
    'sign_count',
    'synced',
    'transports',
    'user_handle',
  ],
  credentials_recovery_codes: ['claimed_at', 'code_hash', 'created_at', 'person_id', 'used_at'],
};
/** The statements that decide, by a part of their text. */
const JOIN = /INSERT INTO credentials_passkeys/;
const CLAIM = /SET claimed_at = (?:\?|\$1)\s/;
const SPEND = /SET used_at = \S+ WHERE code_hash = \S+ AND claimed_at/;

const refusing: StartSession = async () => ({ refused: 'refused' });

/** One part of what a promise resolves with. */
async function partOf<Whole, Part extends keyof Whole>(
  whole: Promise<Whole>,
  part: Part,
): Promise<Whole[Part]> {
  const settled = await whole;
  return settled[part];
}

/** Runs `run` with `console.error` recorded instead of printed. */
async function withoutErrors<Result>(run: () => Promise<Result>) {
  const printed: unknown[][] = [];
  const original = console.error;
  console.error = (...values: unknown[]) => void printed.push(values);
  try {
    return { result: await run(), printed };
  } finally {
    console.error = original;
  }
}

/** `open` returns a database without the package's tables and an empty storage. */
export function describePasskeyContract(
  name: string,
  open: () => Promise<PasskeyEnvironment>,
): void {
  const start = (options?: Partial<PasskeysOptions>) => createWorld(open, options);
  /** Someone who joined, signed in, in their browser. */
  const member = async (world: World) => {
    const browser = world.browser();
    const passkey = await createSoftwarePasskey();
    const joined = await browser.join(passkey, await world.invite());
    expect(joined.status).toBe(200);
    const [row] = await world.read(
      `SELECT person_id FROM credentials_passkeys WHERE credential_id = '${passkey.id}'`,
    );
    const personId = row!['person_id'] as string;
    /** What the application holds for the person after they sign in now. */
    const session = () => ({ personId, proofs: [{ method: 'passkey', at: world.clock.time }] });
    return {
      browser,
      passkey,
      personId,
      session,
      recoveryCode: joined.body['recoveryCode'] as string,
    };
  };
  const sessionCount = (world: World) => partOf(world.storageRows('sessions:'), 'length');

  describe(`passkeys on ${name}: ceremonies`, () => {
    for (const algorithm of ['ES256', 'RS256'] as const)
      test(`AC1: registers and signs in with ${algorithm}`, async () => {
        const world = await start();
        const passkey = await createSoftwarePasskey(algorithm);
        const joined = await world.browser().join(passkey, await world.invite());
        expect(joined).toMatchObject({ status: 200, body: { status: 'ok' } });
        const signedIn = await world.browser().signIn(passkey);
        expect(signedIn).toMatchObject({ status: 200, body: { status: 'ok' } });
        expect(sessionCookie(signedIn)).toBeDefined();
      });

    const wrong: [string, Partial<Ceremony>, string][] = [
      ['challenge', { challenge: 'A'.repeat(43) }, 'expired'],
      ['origin', { origin: 'https://other.example' }, 'passkey-failed'],
      ['relying party', { relyingPartyId: 'other.example' }, 'passkey-failed'],
      ['missing user verification', { verified: false }, 'passkey-failed'],
      ['signature', { selfAttested: true, wrongSignature: true }, 'passkey-failed'],
    ];
    for (const [value, change, error] of wrong) {
      test(`AC1: registration refuses a wrong ${value}`, async () => {
        const world = await start();
        const code = await world.invite();
        const passkey = await createSoftwarePasskey();
        const refused = await world.browser().join(passkey, code, change);
        expect(refused).toMatchObject({ status: 400, body: { error } });
        expect(await world.read('SELECT * FROM credentials_passkeys')).toEqual([]);
        expect(await sessionCount(world)).toBe(0);
        // The invite still works.
        expect(await partOf(world.browser().join(passkey, code), 'status')).toBe(200);
      });

      test(`AC1: sign-in refuses a wrong ${value}`, async () => {
        const world = await start();
        const { passkey } = await member(world);
        const before = await sessionCount(world);
        const refused = await world.browser().signIn(passkey, change);
        expect(refused).toMatchObject({ status: 400, body: { error } });
        expect(sessionCookie(refused)).toBeUndefined();
        expect(await sessionCount(world)).toBe(before);
      });
    }

    test('AC1: a registration signed by its own key is accepted when the signature is right', async () => {
      const world = await start();
      const joined = await world
        .browser()
        .join(await createSoftwarePasskey(), await world.invite(), { selfAttested: true });
      expect(joined.status).toBe(200);
    });

    test('AC1: sign-in refuses a sign count lower than the stored one, or equal to it', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const signIn = (signCount: number) => world.browser().signIn(passkey, { signCount });
      expect(await partOf(signIn(4_294_967_290), 'status')).toBe(200);
      for (const signCount of [4_294_967_289, 4_294_967_290, 0])
        expect(await partOf(signIn(signCount), 'body')).toEqual({ error: 'passkey-failed' });
      expect(await partOf(signIn(4_294_967_295), 'status')).toBe(200);
      expect(await world.read('SELECT sign_count FROM credentials_passkeys')).toEqual([
        { sign_count: 4_294_967_295 },
      ]);
    });

    test("sign-in refuses a response with another person's user handle", async () => {
      const world = await start();
      const { passkey } = await member(world);
      const browser = world.browser();
      const { options } = await browser.begin('/passkey/options', {});
      const credential = await passkey.sign({
        challenge: options!.challenge,
        origin: ORIGIN,
        relyingPartyId: RELYING_PARTY,
      });
      credential.response.userHandle = 'A'.repeat(43);
      const refused = await browser.post('/passkey/verify', { credential });
      expect(refused.body).toEqual({ error: 'passkey-failed' });
    });

    test('AC1: a sign count that stays at 0 is accepted', async () => {
      const world = await start();
      const { passkey } = await member(world);
      for (const _ of [1, 2])
        expect(await partOf(world.browser().signIn(passkey), 'status')).toBe(200);
    });

    test('AC1: two sign-ins that read the same count at once record only a higher one', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const [first, second] = [world.browser(), world.browser()];
      const runs = [
        await first.prepare.signIn(passkey, { signCount: 7 }),
        await second.prepare.signIn(passkey, { signCount: 7 }),
      ];
      world.faults.batch = racing(/SET sign_count/);
      const answers = await Promise.all(runs.map((run) => run()));
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([200, 400]));
    });

    test('AC2: refuses a response signed for the host the request claims', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const browser = world.browser();
      const { options } = await browser.begin('/passkey/options', {});
      const credential = await passkey.sign({
        challenge: options!.challenge,
        origin: 'https://other.example',
        relyingPartyId: RELYING_PARTY,
      });
      const refused = await browser.send(
        '/passkey/verify',
        JSON.stringify({ credential }),
        { host: 'other.example', 'sec-fetch-site': 'same-origin' },
        'https://other.example',
      );
      expect(refused).toMatchObject({ status: 400, body: { error: 'passkey-failed' } });
    });

    test('AC2: every route answers 403 to a write from another site', async () => {
      const world = await start();
      const { browser } = await member(world);
      const before = await world.everything();
      const writes: Record<string, string>[] = [
        { origin: 'https://other.example' },
        { 'sec-fetch-site': 'cross-site' },
        { 'sec-fetch-site': 'same-site' },
      ];
      expect(Object.keys(world.service.handlers).toSorted()).toEqual([...ROUTES].toSorted());
      for (const route of ROUTES)
        for (const headers of writes)
          expect(await partOf(browser.send(route, '{}', headers), 'status')).toBe(403);
      expect(await world.everything()).toBe(before);
    });
  });

  describe(`passkeys on ${name}: challenges`, () => {
    test('AC3: a challenge is kept in the shared storage and works once', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const browser = world.browser();
      const send = await browser.prepare.signIn(passkey);
      expect(await world.storageRows('passkeys:challenges:')).toHaveLength(1);
      expect(await partOf(send(), 'status')).toBe(200);
      expect(await send()).toMatchObject({ status: 400, body: { error: 'expired' } });
      expect(await world.storageRows('passkeys:challenges:')).toEqual([]);
    });

    test('AC3: a challenge answered twice at once works once', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const send = await world.browser().prepare.signIn(passkey);
      world.faults.write = racing(/^passkeys:challenges:/);
      const answers = await Promise.all([send(), send()]);
      expect(new Set(answers.map(({ body }) => body['error']))).toEqual(
        new Set([undefined, 'expired']),
      );
    });

    test('AC3: a challenge is refused after five minutes', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const [late, soon] = [world.browser(), world.browser()];
      const sendLate = await late.prepare.signIn(passkey);
      const sendSoon = await soon.prepare.signIn(passkey);
      world.clock.time += 5 * MINUTE - 1;
      expect(await partOf(sendSoon(), 'status')).toBe(200);
      world.clock.time += 1;
      expect(await partOf(sendLate(), 'body')).toEqual({ error: 'expired' });
    });

    test('AC3: a challenge is refused for the other ceremony', async () => {
      const world = await start();
      const { browser, passkey } = await member(world);
      const place = { origin: ORIGIN, relyingPartyId: RELYING_PARTY };
      // A sign-in's challenge, to confirm with.
      const signIn = await browser.begin('/passkey/options', {});
      const credential = await passkey.sign({ ...place, challenge: signIn.options!.challenge });
      const confirmed = await browser.post('/passkey/verify', { credential, purpose: 'confirm' });
      expect(confirmed.body).toEqual({ error: 'expired' });
      // An addition's challenge, to join with, and to sign in with.
      const inviteCode = await world.invite();
      const adding = await browser.begin('/passkey/add/options', {});
      const other = await createSoftwarePasskey();
      const challenge = { ...place, challenge: adding.options!.challenge };
      const joined = await browser.post('/passkey/join/verify', {
        inviteCode,
        credential: await other.register(challenge, adding.options!.user.id),
      });
      expect(joined.body).toEqual({ error: 'expired' });
      const signed = await browser.post('/passkey/verify', {
        credential: await passkey.sign(challenge),
      });
      expect(signed.body).toEqual({ error: 'expired' });
    });

    test('AC3: a challenge is refused from a browser without the cookie that began it', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const browser = world.browser();
      const send = await browser.prepare.signIn(passkey);
      const cookie = browser.jar.get(COOKIE.name)!;
      browser.jar.delete(COOKIE.name);
      expect(await partOf(send(), 'body')).toEqual({ error: 'expired' });
      browser.jar.set(COOKIE.name, 'A'.repeat(43));
      expect(await partOf(send(), 'body')).toEqual({ error: 'expired' });
      browser.jar.set(COOKIE.name, cookie);
      expect(await partOf(send(), 'status')).toBe(200);
    });

    test('AC3: two tabs of one browser each finish what they began', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const browser = world.browser();
      const [first, second] = [
        await browser.prepare.signIn(passkey),
        await browser.prepare.signIn(passkey),
      ];
      expect(await partOf(second(), 'status')).toBe(200);
      expect(await partOf(first(), 'status')).toBe(200);
    });

    test('AC3: the cookie has the name and flags of originCookie', async () => {
      for (const [origin, relyingPartyId] of [
        [ORIGIN, 'app.example'],
        ['http://localhost', 'localhost'],
      ] as const) {
        const environment = await open();
        const world = await createWorld(async () => environment, {
          origin,
          relyingParty: { id: relyingPartyId, name: 'App' },
          sessions: createSessions({
            publicOrigin: origin,
            cookieName: 'app',
            store: storageSessions(environment.storage),
          }),
        });
        const { cookies } = await world.browser().send('/passkey/options', '{}', { origin });
        const rule = originCookie(origin, 'app_passkey');
        expect(cookies).toHaveLength(1);
        const value = /=([\w-]{43});/.exec(cookies[0]!)![1]!;
        expect(cookies[0]).toBe(rule.set(value, 300));
      }
    });

    test('AC3: a purge deletes expired challenges and keeps the rest', async () => {
      const world = await start();
      const { passkey } = await member(world);
      await world.browser().begin('/passkey/options', {});
      world.clock.time += 5 * MINUTE;
      const send = await world.browser().prepare.signIn(passkey);
      expect(await world.storageRows('passkeys:challenges:')).toHaveLength(2);
      await world.service.purge();
      expect(await world.storageRows('passkeys:challenges:')).toHaveLength(1);
      expect(await partOf(send(), 'status')).toBe(200);
    });
  });

  describe(`passkeys on ${name}: joining`, () => {
    test('AC4: an invite is shown once, stored as a hash, and can be revoked', async () => {
      const world = await start();
      const { id, code } = await world.service.createInvite({
        expiresAt: world.clock.time + MINUTE,
      });
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      const stored = await world.everything();
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replaceAll('-', ''));
      // Someone holds options already when the invite is revoked.
      const passkey = await createSoftwarePasskey();
      const send = await world.browser().prepare.join(passkey, code);
      await world.service.revokeInvite(id);
      expect(await partOf(send(), 'body')).toEqual({ error: 'invalid-code' });
      expect(await partOf(world.browser().join(passkey, code), 'body')).toEqual({
        error: 'invalid-code',
      });
      expect(await world.read('SELECT * FROM credentials_passkeys')).toEqual([]);
    });

    test('AC4: an invite needs a later expiry', async () => {
      const world = await start();
      for (const expiresAt of [world.clock.time, Number.NaN, 1.5])
        expect(await failureOf(world.service.createInvite({ expiresAt }))).toBeInstanceOf(
          TypeError,
        );
    });

    test('AC4: joining is one batch, with the statements of the application', async () => {
      const given: string[] = [];
      const environment = await open();
      const { database } = environment;
      await database.batch([
        statement(database, 'DROP TABLE IF EXISTS members'),
        statement(database, 'CREATE TABLE members (id text PRIMARY KEY)'),
      ]);
      const world = await createWorld(async () => environment, {
        onJoin: (personId) => {
          given.push(personId);
          return [statement(database, 'INSERT INTO members (id) VALUES (?)', personId)];
        },
      });
      const batches: string[] = [];
      world.faults.batched = (sql) => void batches.push(sql);
      await member(world);
      // The first makes the invite.
      const writes = batches.filter((sql) => /INSERT|UPDATE/.test(sql));
      expect(writes).toHaveLength(2);
      for (const table of ['invites', 'passkeys', 'recovery_codes', 'guard'])
        expect(writes[1]).toContain(`credentials_${table}`);
      expect(writes[1]).toContain('INSERT INTO members');
      const [personId] = given;
      expect(personId).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      expect(await world.read('SELECT id FROM members')).toEqual([{ id: personId }]);
      for (const table of ['invites', 'passkeys', 'recovery_codes'])
        expect(await world.read(`SELECT person_id FROM credentials_${table}`)).toEqual([
          { person_id: personId },
        ]);
      expect(await world.read('SELECT used_at FROM credentials_invites')).toEqual([
        { used_at: world.clock.time },
      ]);
    });

    test('AC4: when a statement of onJoin fails, its error reaches the caller and nothing is kept', async () => {
      let broken = true;
      const environment = await open();
      const { database } = environment;
      const failures = [
        statement(database, 'INSERT INTO missing_table (id) VALUES (1)'),
        // A guard of the application's own must not read as a wrong invite.
        guard(database.dialect, statement(database, '1 = 2')),
      ];
      let next = 0;
      const world = await createWorld(async () => environment, {
        onJoin: () => (broken ? [failures[next]!] : []),
      });
      const code = await world.invite();
      const passkey = await createSoftwarePasskey();
      for (const expected of [/missing_table/, /guard refused/]) {
        const failure = await failureOf(world.browser().join(passkey, code));
        expect((failure as Error).message).toMatch(expected);
        next += 1;
      }
      expect(await world.read('SELECT used_at, person_id FROM credentials_invites')).toEqual([
        { used_at: null, person_id: null },
      ]);
      expect(await world.read('SELECT * FROM credentials_passkeys')).toEqual([]);
      expect(await world.read('SELECT * FROM credentials_recovery_codes')).toEqual([]);
      broken = false;
      expect(await partOf(world.browser().join(passkey, code), 'status')).toBe(200);
    });

    test('AC4: two joins at once with one invite give one success and one refusal', async () => {
      const world = await start();
      const code = await world.invite();
      const runs = await Promise.all(
        [1, 2].map(async () => world.browser().prepare.join(await createSoftwarePasskey(), code)),
      );
      world.faults.batch = racing(JOIN);
      const answers = await Promise.all(runs.map((run) => run()));
      expect(new Set(answers.map(({ body }) => body['error']))).toEqual(
        new Set([undefined, 'invalid-code']),
      );
      expect(await world.read('SELECT * FROM credentials_passkeys')).toHaveLength(1);
      expect(await sessionCount(world)).toBe(1);
    });

    test('AC4: an invite that expired is refused, also between the options and the answer', async () => {
      const world = await start();
      const { code } = await world.service.createInvite({ expiresAt: world.clock.time + MINUTE });
      const passkey = await createSoftwarePasskey();
      const send = await world.browser().prepare.join(passkey, code);
      world.clock.time += MINUTE;
      expect(await partOf(send(), 'body')).toEqual({ error: 'expired' });
      expect(await partOf(world.browser().join(passkey, code), 'body')).toEqual({
        error: 'expired',
      });
      expect(await world.read('SELECT * FROM credentials_passkeys')).toEqual([]);
    });

    test("AC4: a passkey someone already has can't join again", async () => {
      const world = await start();
      const { passkey, personId } = await member(world);
      const refused = await world.browser().join(passkey, await world.invite());
      expect(refused.body).toEqual({ error: 'passkey-failed' });
      expect(await world.read('SELECT person_id FROM credentials_passkeys')).toEqual([
        { person_id: personId },
      ]);
    });

    test('AC4: a join whose answer the database lost is still a join', async () => {
      const world = await start();
      world.faults.batched = failing(JOIN, 1, new Error('connection lost'));
      const { recoveryCode } = await member(world);
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe('/home');
    });

    test('AC5: a join answers with the recovery code, and no later read returns it', async () => {
      const world = await start();
      const { personId, recoveryCode, session } = await member(world);
      expect(recoveryCode).toMatch(/^\w{4}(-\w{4}){3}$/);
      const stored = await world.everything();
      const later = JSON.stringify([
        await world.service.listPasskeys(personId),
        await world.service.recoveryCodeStatus(personId),
        session(),
      ]);
      for (const text of [recoveryCode, recoveryCode.replaceAll('-', '')]) {
        expect(stored).not.toContain(text);
        expect(later).not.toContain(text);
      }
    });

    for (const [how, startSession] of [
      ['refuses', refusing],
      ['throws', async () => Promise.reject(new Error('no session store'))],
    ] as [string, StartSession][])
      test(`AC5: when startSession ${how} after a join, the answer still carries the code`, async () => {
        const world = await start({ startSession });
        const passkey = await createSoftwarePasskey();
        const { result, printed } = await withoutErrors(async () =>
          world.browser().join(passkey, await world.invite()),
        );
        expect(printed).toHaveLength(how === 'throws' ? 1 : 0);
        expect(result.status).toBe(200);
        expect(result.body).toEqual({
          status: 'ok',
          recoveryCode: expect.any(String),
          signedIn: false,
        });
        expect(JSON.stringify(printed)).not.toContain(result.body['recoveryCode'] as string);
        expect(result.cookies).toEqual([]);
        expect(await world.read('SELECT * FROM credentials_passkeys')).toHaveLength(1);
      });

    test('AC6: the catalog holds the same tables and columns in both dialects', async () => {
      const { database, read } = await start();
      const found: Record<string, string[]> = {};
      for (const table of await tablesOf(database)) {
        const columns = await read(
          database.dialect === 'sqlite'
            ? `SELECT name FROM pragma_table_info('${table}')`
            : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`,
        );
        found[table] = columns.map((column) => column['name'] as string).toSorted();
      }
      expect(found).toEqual(COLUMNS);
    });

    test('AC6: an application table joins the passkeys on person_id', async () => {
      const world = await start();
      const { database } = world;
      const { personId, passkey } = await member(world);
      await database.batch([
        statement(database, 'DROP TABLE IF EXISTS members'),
        statement(database, 'CREATE TABLE members (id text PRIMARY KEY, nickname text)'),
        statement(database, 'INSERT INTO members VALUES (?, ?)', personId, 'Ada'),
      ]);
      expect(
        await world.read(
          'SELECT members.nickname, passkey.credential_id FROM members JOIN credentials_passkeys passkey ON passkey.person_id = members.id',
        ),
      ).toEqual([{ nickname: 'Ada', credential_id: passkey.id }]);
    });

    test('the passkey carries 32 random bytes and never the person id', async () => {
      const world = await start();
      const { browser, personId } = await member(world);
      const [row] = await world.read('SELECT user_handle FROM credentials_passkeys');
      expect(row!['user_handle']).toMatch(/^[\w-]{43}$/);
      const { options } = await browser.begin('/passkey/add/options', {});
      expect(options!.user.id).toBe(row!['user_handle'] as string);
      expect(JSON.stringify(options)).not.toContain(personId);
    });
  });

  describe(`passkeys on ${name}: recovery codes`, () => {
    test('AC7: a recovery code signs a person in once', async () => {
      const world = await start();
      const { personId, recoveryCode } = await member(world);
      expect(await world.service.recoveryCodeStatus(personId)).toEqual({
        createdAt: new Date(world.clock.time).toISOString(),
        usedAt: null,
      });
      const createdAt = new Date(world.clock.time).toISOString();
      world.clock.time += MINUTE;
      const recovered = await world.browser().recover(recoveryCode);
      expect(recovered).toMatchObject({ status: 303, location: '/home' });
      expect(sessionCookie(recovered)).toBeDefined();
      expect(await world.service.recoveryCodeStatus(personId)).toEqual({
        createdAt,
        usedAt: new Date(world.clock.time).toISOString(),
      });
      world.clock.time += 10 * MINUTE;
      const again = await world.browser().recover(recoveryCode);
      expect(again.location).toBe('/home?error=invalid-code');
      expect(again.cookies).toEqual([]);
      expect(await world.service.recoveryCodeStatus('nobody')).toBeNull();
    });

    test('AC7: two uses of a code at once start one session', async () => {
      const world = await start();
      const { recoveryCode } = await member(world);
      const before = await sessionCount(world);
      world.faults.batch = racing(CLAIM);
      const answers = await Promise.all([1, 2].map(() => world.browser().recover(recoveryCode)));
      expect(answers.filter((answer) => sessionCookie(answer))).toHaveLength(1);
      expect(await sessionCount(world)).toBe(before + 1);
    });

    test('AC7: a new code makes the old one refused, and the tables hold only hashes', async () => {
      const world = await start();
      const { recoveryCode, session } = await member(world);
      const made = await world.service.makeRecoveryCode(session());
      const next = (made as { recoveryCode: string }).recoveryCode;
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=invalid-code',
      );
      const stored = await world.everything();
      for (const code of [recoveryCode, next])
        for (const text of [code, code.replaceAll('-', '')]) expect(stored).not.toContain(text);
      expect(await world.read('SELECT code_hash FROM credentials_recovery_codes')).toEqual([
        { code_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ]);
      expect(await partOf(world.browser().recover(next), 'location')).toBe('/home');
      // A used code can be replaced too.
      const third = await world.service.makeRecoveryCode(session());
      expect(third).toMatchObject({ status: 'ok' });
    });

    test('AC8: a code still works after startSession throws, and after it refuses', async () => {
      const answers: (() => ReturnType<StartSession>)[] = [
        async () => Promise.reject(new Error('no session store')),
        async () => ({ refused: 'wait' }),
      ];
      const environment = await open();
      let usual: StartSession | undefined;
      const world = await createWorld(async () => environment, {
        startSession: (verified) =>
          verified.method === 'recovery-code' && answers.length > 0
            ? answers.shift()!()
            : usual!(verified),
      });
      usual = startVerifiedSession(world.sessions);
      const { recoveryCode } = await member(world);
      const failure = await failureOf(world.browser().recover(recoveryCode));
      expect((failure as Error).message).toBe('no session store');
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=wait',
      );
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe('/home');
    });

    test('AC8: a use that stops before its session gives the code back after one minute', async () => {
      const stopped = Promise.withResolvers<Awaited<ReturnType<StartSession>>>();
      const claimed = Promise.withResolvers<void>();
      const environment = await open();
      let usual: StartSession | undefined;
      let first = true;
      const world = await createWorld(async () => environment, {
        startSession: (verified) => {
          if (verified.method !== 'recovery-code' || !first) return usual!(verified);
          first = false;
          claimed.resolve();
          return stopped.promise;
        },
      });
      usual = startVerifiedSession(world.sessions);
      const { recoveryCode } = await member(world);
      const stuck = world.browser().recover(recoveryCode);
      await claimed.promise;
      world.clock.time += MINUTE - 1;
      // Not `invalid-code`: the person must keep the code.
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=refused',
      );
      world.clock.time += 1;
      const recovered = await world.browser().recover(recoveryCode);
      expect(sessionCookie(recovered)).toBeDefined();
      // The first use comes back late. Its cookie would be a second session from one code.
      stopped.resolve({ setCookie: '__Host-app=late' });
      const late = await stuck;
      expect(late).toMatchObject({ location: '/home?error=refused', cookies: [] });
    });

    test('AC8: a failure while the code is claimed or marked leaves a code or a session', async () => {
      const world = await start();
      const { recoveryCode } = await member(world);
      world.faults.batch = failing(CLAIM);
      expect(await failureOf(world.browser().recover(recoveryCode))).toHaveProperty(
        'message',
        'stopped',
      );
      // Marking it used fails once: it is tried again.
      world.faults.batch = failing(SPEND);
      const recovered = await world.browser().recover(recoveryCode);
      expect(sessionCookie(recovered)).toBeDefined();
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=invalid-code',
      );
    });

    test('AC8: when marking the code fails twice, the person keeps the session', async () => {
      const world = await start();
      const { recoveryCode } = await member(world);
      world.faults.batch = failing(SPEND, 2);
      const { result, printed } = await withoutErrors(() => world.browser().recover(recoveryCode));
      expect(sessionCookie(result)).toBeDefined();
      expect(printed).toHaveLength(1);
      expect(JSON.stringify(printed)).not.toContain(recoveryCode);
    });

    test('AC8: a code replaced while it is used starts nothing', async () => {
      const environment = await open();
      let usual: StartSession | undefined;
      let replace: (() => Promise<unknown>) | undefined;
      const world = await createWorld(async () => environment, {
        startSession: async (verified) => {
          await replace?.();
          return usual!(verified);
        },
      });
      usual = startVerifiedSession(world.sessions);
      const { recoveryCode, session } = await member(world);
      const proven = session();
      replace = () => world.service.makeRecoveryCode(proven);
      const answer = await world.browser().recover(recoveryCode);
      expect(answer).toMatchObject({ location: '/home?error=refused', cookies: [] });
    });

    const typed: [string, (code: string) => string][] = [
      ['in lower case', (code) => code.toLowerCase()],
      ['with spaces', (code) => ` ${code.replaceAll('-', ' ')} `],
      ['without hyphens', (code) => code.replaceAll('-', '')],
      ['with hyphens', (code) => code],
      ['with O for 0', (code) => code.replaceAll('0', 'O')],
      ['with I for 1', (code) => code.replaceAll('1', 'I')],
      ['with l for 1', (code) => code.replaceAll('1', 'l')],
    ];
    for (const [how, type] of typed)
      test(`AC9: a code typed ${how} is accepted`, async () => {
        const world = await start();
        // The code must hold what the case changes.
        let code = await world.invite();
        while (!code.includes('0') || !code.includes('1') || !/[A-Z]/.test(code))
          code = await world.invite();
        const joined = await world.browser().join(await createSoftwarePasskey(), type(code));
        expect(joined.status).toBe(200);
      });

    test('AC9: a code with another character, or of another length, is refused', async () => {
      const world = await start();
      const code = await world.invite();
      for (const text of [`${code}0`, code.slice(1), code.replace(/^./, 'U'), ''])
        expect(
          await partOf(world.browser().join(await createSoftwarePasskey(), text), 'body'),
        ).toEqual({ error: 'invalid-code' });
    });
  });

  describe(`passkeys on ${name}: a person's passkeys`, () => {
    test('AC10: a person adds, lists and removes passkeys', async () => {
      const world = await start();
      const { browser, passkey, personId } = await member(world);
      const createdAt = new Date(world.clock.time).toISOString();
      world.clock.time += MINUTE;
      const key = await createSoftwarePasskey('ES256', { synced: false });
      expect(await browser.add(key)).toMatchObject({ status: 200, body: { status: 'ok' } });
      const addedAt = new Date(world.clock.time).toISOString();
      const summary = {
        id: key.id,
        name: 'Security key',
        synced: false,
        authenticatorId: AUTHENTICATOR_ID,
        createdAt: addedAt,
        lastUsedAt: addedAt,
      };
      const first = { ...summary, id: passkey.id, name: 'Synced passkey', synced: true, createdAt };
      expect(await world.service.listPasskeys(personId)).toEqual([
        { ...first, lastUsedAt: createdAt },
        summary,
      ]);
      world.clock.time += MINUTE;
      expect(await partOf(world.browser().signIn(passkey), 'status')).toBe(200);
      const lastUsedAt = new Date(world.clock.time).toISOString();
      expect(await world.service.listPasskeys(personId)).toEqual([
        { ...first, lastUsedAt },
        summary,
      ]);
      expect(await partOf(browser.remove(key.id), 'location')).toBe('/security');
      expect(await world.service.listPasskeys(personId)).toEqual([{ ...first, lastUsedAt }]);
      expect(await partOf(world.browser().signIn(key), 'body')).toEqual({
        error: 'passkey-failed',
      });
      // Pressed twice.
      expect(await partOf(browser.remove(key.id), 'location')).toBe('/security');
    });

    test('AC10: adding, removing and making a code need a recent sign-in', async () => {
      const world = await start();
      const { browser, passkey, session } = await member(world);
      const key = await createSoftwarePasskey();
      const proven = session();
      const send = await browser.prepare.add(key);
      const before = await world.read('SELECT * FROM credentials_recovery_codes');
      world.clock.time += 4 * MINUTE;
      const late = {
        ...proven,
        proofs: [{ method: 'passkey', at: world.clock.time - 10 * MINUTE - 1 }],
      };
      const error = 'recent-sign-in-required';
      expect(await world.service.makeRecoveryCode(late)).toEqual({ error });
      expect(await world.service.removePasskey(late, passkey.id)).toEqual({ error });
      expect(await world.service.makeRecoveryCode({ ...late, proofs: [] })).toEqual({ error });
      // Signed out.
      const nobody = world.browser();
      expect(await partOf(nobody.add(key), 'body')).toEqual({ error });
      expect(await partOf(nobody.remove(passkey.id), 'location')).toBe(`/security?error=${error}`);
      expect(await partOf(send(), 'status')).toBe(200);
      // Signed in, but too long ago.
      const second = await browser.prepare.add(await createSoftwarePasskey());
      world.clock.time += 6 * MINUTE + 1;
      expect(await partOf(second(), 'body')).toEqual({ error });
      const options = await browser.post('/passkey/add/options', {});
      expect(options).toMatchObject({ status: 400, body: { error } });
      expect(await partOf(browser.remove(key.id), 'location')).toBe(`/security?error=${error}`);
      expect(await world.read('SELECT * FROM credentials_recovery_codes')).toEqual(before);
      expect(await world.read('SELECT * FROM credentials_passkeys')).toHaveLength(2);
      // Proving it again is enough.
      expect(await partOf(browser.confirm(passkey), 'status')).toBe(200);
      expect(await partOf(browser.remove(key.id), 'location')).toBe('/security');
    });

    test('AC10: addPasskey takes the session, the request and the credential', async () => {
      const world = await start();
      const { browser, personId, session } = await member(world);
      const { options } = await browser.begin('/passkey/add/options', {});
      const key = await createSoftwarePasskey();
      const credential = await key.register(
        { challenge: options!.challenge, origin: ORIGIN, relyingPartyId: RELYING_PARTY },
        options!.user.id,
      );
      const cookie = `${COOKIE.name}=${browser.jar.get(COOKIE.name)}`;
      const request = new Request(ORIGIN, { method: 'POST', headers: { cookie } });
      const proven = session();
      expect(await world.service.addPasskey(proven, request, { id: 1 })).toEqual({
        error: 'refused',
      });
      const adding = world.service.addPasskey(proven, request, credential);
      // What the caller does to its objects afterwards changes nothing.
      proven.personId = 'someone else';
      credential.response.attestationObject = '';
      expect(await adding).toEqual({ status: 'ok' });
      expect(await world.service.listPasskeys(personId)).toHaveLength(2);
    });

    test("AC10: nobody can remove another person's passkey, or add with another's options", async () => {
      const world = await start();
      const ada = await member(world);
      const grace = await member(world);
      expect(await partOf(grace.browser.remove(ada.passkey.id), 'location')).toBe(
        '/security?error=refused',
      );
      expect(await world.service.listPasskeys(ada.personId)).toHaveLength(1);
      const { options } = await ada.browser.begin('/passkey/add/options', {});
      const key = await createSoftwarePasskey();
      const credential = await key.register(
        { challenge: options!.challenge, origin: ORIGIN, relyingPartyId: RELYING_PARTY },
        options!.user.id,
      );
      // The same browser, signed in as someone else by now.
      ada.browser.jar.set('__Host-app', grace.browser.jar.get('__Host-app')!);
      expect(await partOf(ada.browser.post('/passkey/add/verify', { credential }), 'body')).toEqual(
        {
          error: 'expired',
        },
      );
      expect(await world.read('SELECT * FROM credentials_passkeys')).toHaveLength(2);
    });

    test('AC11: one call deletes every row with the person id, then their entries', async () => {
      const world = await start();
      const gone = await member(world);
      const stays = await member(world);
      expect(await partOf(gone.browser.add(await createSoftwarePasskey()), 'status')).toBe(200);
      await addWayIn(world.storage, gone.personId, {
        kind: 'email',
        id: 'a@b.example',
        label: 'a',
      });
      await world.service.deleteAll(gone.personId);
      const { database } = world;
      let checked = 0;
      for (const table of await tablesOf(database)) {
        if (!COLUMNS[table as keyof typeof COLUMNS].includes('person_id')) continue;
        checked += 1;
        expect(await world.read(`SELECT person_id FROM ${table}`)).toEqual([
          { person_id: stays.personId },
        ]);
      }
      expect(checked).toBe(3);
      const entries = await world.waysIn();
      expect(entries.map(({ id }) => id).toSorted()).toEqual(
        ['a@b.example', stays.passkey.id].toSorted(),
      );
      expect(await partOf(world.browser().signIn(gone.passkey), 'body')).toEqual({
        error: 'passkey-failed',
      });
      expect(await partOf(world.browser().recover(gone.recoveryCode), 'location')).toBe(
        '/home?error=invalid-code',
      );
      expect(await partOf(world.browser().signIn(stays.passkey), 'status')).toBe(200);
    });

    test('AC11: when it stops between the two writes, no passkey can sign in', async () => {
      const world = await start();
      const { passkey, personId } = await member(world);
      world.faults.write = failing(/^ways-in:/);
      expect(await failureOf(world.service.deleteAll(personId))).toHaveProperty(
        'message',
        'stopped',
      );
      expect(await partOf(world.browser().signIn(passkey), 'body')).toEqual({
        error: 'passkey-failed',
      });
      await world.service.deleteAll(personId);
      expect(await world.storageRows('ways-in:')).toEqual([]);
    });

    test('AC11: a person deleted while a missing entry is added leaves no entry', async () => {
      const world = await start();
      world.faults.write = failing(/^ways-in:/);
      const { result: joined } = await withoutErrors(() => member(world));
      const { passkey, personId } = joined;
      const send = await world.browser().prepare.signIn(passkey);
      world.faults.write = async (key) => {
        if (!key.startsWith('ways-in:')) return;
        world.faults.write = undefined;
        await world.service.deleteAll(personId);
      };
      expect(await partOf(send(), 'body')).toEqual({ error: 'passkey-failed' });
      expect(await world.storageRows('ways-in:')).toEqual([]);
    });

    test('AC12: the record of ways in takes an email address', async () => {
      const world = await start();
      const { browser, passkey, personId } = await member(world);
      const email = { kind: 'email', id: 'ada@app.example', label: 'ada@app.example' } as const;
      expect(await partOf(browser.remove(passkey.id), 'location')).toBe(
        '/security?error=last-way-in',
      );
      expect(await world.service.listPasskeys(personId)).toHaveLength(1);
      expect(await addWayIn(world.storage, personId, email)).toBe(true);
      expect(await world.waysIn()).toEqual([
        { kind: 'passkey', id: passkey.id, label: 'Synced passkey', removed: false },
        { ...email, removed: false },
      ]);
      expect(await removeWayIn(world.storage, personId, email)).toEqual({ status: 'ok' });
      expect(await partOf(browser.remove(passkey.id), 'location')).toBe(
        '/security?error=last-way-in',
      );
      // An address may come back. A passkey may not.
      expect(await addWayIn(world.storage, personId, email)).toBe(true);
      expect(await partOf(browser.remove(passkey.id), 'location')).toBe('/security');
      expect(await removeWayIn(world.storage, personId, email)).toEqual({ error: 'last-way-in' });
      expect(
        await addWayIn(world.storage, personId, { kind: 'passkey', id: passkey.id, label: '' }),
      ).toBe(false);
      expect(await world.waysIn()).toEqual([
        { kind: 'passkey', id: passkey.id, label: 'Synced passkey', removed: true },
        { ...email, removed: false },
      ]);
    });

    test('AC12: two removals of the last two passkeys at once leave one', async () => {
      const world = await start();
      const { browser, passkey, personId } = await member(world);
      const second = await createSoftwarePasskey();
      expect(await partOf(browser.add(second), 'status')).toBe(200);
      world.faults.write = racing(/^ways-in:/);
      const answers = await Promise.all([browser.remove(passkey.id), browser.remove(second.id)]);
      expect(new Set(answers.map(({ location }) => location))).toEqual(
        new Set(['/security', '/security?error=last-way-in']),
      );
      expect(await world.service.listPasskeys(personId)).toHaveLength(1);
    });

    test('AC12: an entry whose passkey is gone is no way in', async () => {
      const world = await start();
      const { browser, passkey, personId } = await member(world);
      await addWayIn(world.storage, personId, { kind: 'passkey', id: 'deleted', label: 'x' });
      expect(await partOf(browser.remove(passkey.id), 'location')).toBe(
        '/security?error=last-way-in',
      );
    });

    test('AC12: a record this release cannot read lets nobody in and is not overwritten', async () => {
      const world = await start();
      const { passkey } = await member(world);
      const [[key]] = (await world.storageRows('ways-in:')) as [[string, string]];
      const later = JSON.stringify({ version: 2, waysIn: [] });
      await world.storage.put(key, new TextEncoder().encode(later));
      const failure = await failureOf(world.browser().signIn(passkey));
      expect((failure as Error).message).toContain('cannot read');
      expect(await world.storageRows('ways-in:')).toEqual([[key, later]]);
    });

    test('AC13: an addition that stops before the record is finished by the next sign-in', async () => {
      const world = await start();
      const { browser, passkey } = await member(world);
      const second = await createSoftwarePasskey();
      const send = await browser.prepare.add(second);
      world.faults.write = failing(/^ways-in:/);
      expect(await failureOf(send())).toHaveProperty('message', 'stopped');
      const ids = async () => {
        const waysIn = await world.waysIn();
        return waysIn.map(({ id }) => id);
      };
      expect(await ids()).toEqual([passkey.id]);
      expect(await partOf(world.browser().signIn(second), 'status')).toBe(200);
      expect(await ids()).toEqual([passkey.id, second.id]);
    });

    test('AC13: a removal that stops before the deletion leaves a passkey that cannot sign in', async () => {
      const world = await start();
      const { browser, personId } = await member(world);
      const second = await createSoftwarePasskey();
      expect(await partOf(browser.add(second), 'status')).toBe(200);
      world.faults.batch = failing(/DELETE FROM credentials_passkeys/);
      expect(await failureOf(browser.remove(second.id))).toHaveProperty('message', 'stopped');
      expect(await world.service.listPasskeys(personId)).toHaveLength(2);
      expect(await partOf(world.browser().signIn(second), 'body')).toEqual({
        error: 'passkey-failed',
      });
      // Registering it again is refused, now and once its row is gone.
      expect(await partOf(browser.add(second), 'body')).toEqual({ error: 'passkey-failed' });
      expect(await partOf(browser.remove(second.id), 'location')).toBe('/security');
      expect(await world.service.listPasskeys(personId)).toHaveLength(1);
      expect(await partOf(browser.add(second), 'body')).toEqual({ error: 'passkey-failed' });
      expect(await world.service.listPasskeys(personId)).toHaveLength(1);
    });

    test('AC13: a passkey marked removed while it is being added does not stay', async () => {
      const world = await start();
      const { browser, personId } = await member(world);
      const second = await createSoftwarePasskey();
      const send = await browser.prepare.add(second);
      world.faults.batched = async (sql) => {
        if (!JOIN.test(sql)) return;
        world.faults.batched = undefined;
        await addWayIn(world.storage, personId, { kind: 'passkey', id: second.id, label: 'x' });
        await removeWayIn(world.storage, personId, { kind: 'passkey', id: second.id });
      };
      expect(await partOf(send(), 'body')).toEqual({ error: 'passkey-failed' });
      expect(await world.service.listPasskeys(personId)).toHaveLength(1);
    });
  });

  describe(`passkeys on ${name}: routes`, () => {
    const passkeyRoutes = new Set<PasskeyRoute>([
      '/passkey/verify',
      '/passkey/join/verify',
      '/passkey/add/verify',
    ]);
    /** A body each route would accept, so that a case changes one thing. */
    const validBody = async (world: World, route: PasskeyRoute) => {
      const passkey = await createSoftwarePasskey();
      const place = { challenge: 'A'.repeat(43), origin: ORIGIN, relyingPartyId: RELYING_PARTY };
      const inviteCode = await world.invite();
      if (route === '/passkey/verify') return { credential: await passkey.sign(place) };
      const credential = await passkey.register(place, 'AAAA');
      if (route === '/passkey/join/verify') return { inviteCode, credential };
      if (route === '/passkey/join/options') return { inviteCode };
      return route === '/passkey/add/verify' ? { credential } : {};
    };
    const withCredential = (body: object, change: object) => ({
      ...body,
      credential: { ...(body as { credential: object }).credential, ...change },
    });
    /** The bodies to refuse, for the routes each applies to. */
    const malformed: [string, (route: PasskeyRoute) => boolean, (body: object) => string][] = [
      ["that isn't JSON", () => true, () => 'purpose=sign-in'],
      ["that isn't an object", () => true, () => '[]'],
      [
        'without a required field',
        (route) => passkeyRoutes.has(route) || route === '/passkey/join/options',
        () => '{}',
      ],
      [
        'with a field of the wrong type',
        (route) => !route.startsWith('/passkey/add/options'),
        (body) =>
          JSON.stringify(
            'credential' in body
              ? withCredential(body, { response: 'text' })
              : { ...body, inviteCode: 7, purpose: 7 },
          ),
      ],
      ['over 64 KB', () => true, (body) => JSON.stringify({ ...body, more: 'x'.repeat(65_536) })],
      [
        "whose credential id isn't base64url",
        (route) => passkeyRoutes.has(route),
        (body) => JSON.stringify(withCredential(body, { id: 'a+b/', rawId: 'a+b/' })),
      ],
      [
        'with an unknown purpose',
        (route) => route === '/passkey/options' || route === '/passkey/verify',
        (body) => JSON.stringify({ ...body, purpose: 'link' }),
      ],
    ];
    for (const route of JSON_ROUTES)
      for (const [what, applies, change] of malformed)
        if (applies(route))
          test(`AC16: ${route} answers 400 to a body ${what} and stores nothing`, async () => {
            const world = await start();
            const { browser } = await member(world);
            const body = await validBody(world, route);
            const before = await world.everything();
            const answer = await browser.send(route, change(body));
            expect(answer).toMatchObject({ status: 400, body: { error: 'refused' }, cookies: [] });
            expect(await world.everything()).toBe(before);
          });

    test('AC16: a body of exactly 64 KB is read', async () => {
      const world = await start();
      const padded = (length: number) => JSON.stringify({ more: 'x'.repeat(length) });
      const body = padded(65_536 - padded(0).length);
      expect(await partOf(world.browser().send('/passkey/options', body), 'status')).toBe(200);
      expect(await partOf(world.browser().send('/passkey/options', `${body} `), 'status')).toBe(
        400,
      );
    });

    test('AC17: the two forms answer 303 to returnTo, with a refusal in its query', async () => {
      const world = await start();
      const { browser, passkey, recoveryCode } = await member(world);
      const back = '/settings?tab=security#passkeys';
      expect(await browser.remove(passkey.id, back)).toMatchObject({
        status: 303,
        location: '/settings?tab=security&error=last-way-in#passkeys',
      });
      expect(await browser.recover('0000-0000-0000-0000', back)).toMatchObject({
        status: 303,
        location: '/settings?tab=security&error=invalid-code#passkeys',
      });
      expect(await partOf(browser.recover(recoveryCode, back), 'location')).toBe(back);
      for (const route of ['/passkeys/remove', '/recovery'] as const) {
        expect(await partOf(browser.form(route, { returnTo: '/here' }), 'location')).toBe(
          '/here?error=refused',
        );
        const large = { id: 'x', code: 'x', returnTo: '/here', more: 'x'.repeat(65_536) };
        expect(await partOf(browser.form(route, large), 'location')).toBe('/?error=refused');
      }
    });

    test('AC17: a returnTo that is not a path on this site becomes /', async () => {
      const world = await start();
      const { browser } = await member(world);
      const elsewhere = [
        'https://other.example/',
        `${ORIGIN}/home`,
        '//other.example',
        '//other.example/path',
        '/home\\path',
        '/\\other.example',
        '\\\\other.example',
        '/\t/other.example',
        '/.//other.example',
        '/a/..//other.example',
        'home',
        'javascript:alert(1)',
        '',
      ];
      for (const returnTo of elsewhere)
        for (const send of [
          () => browser.remove('unknown', returnTo),
          () => browser.recover('unknown', returnTo),
        ])
          expect(await partOf(send(), 'location')).toMatch(/^\/\?error=(refused|invalid-code)$/);
    });

    test('AC18: a startSession that refuses leaves no cookie and no session, four times', async () => {
      const environment = await open();
      let refuse = false;
      let usual: StartSession | undefined;
      const asked: string[] = [];
      const world = await createWorld(async () => environment, {
        startSession: (verified) => {
          if (!refuse) return usual!(verified);
          asked.push(`${verified.method} ${verified.purpose}`);
          return refusing(verified);
        },
      });
      usual = startVerifiedSession(world.sessions);
      const { browser, passkey, recoveryCode } = await member(world);
      const before = await world.storageRows('sessions:');
      refuse = true;
      const joined = await world
        .browser()
        .join(await createSoftwarePasskey(), await world.invite());
      const answers = [
        joined,
        await world.browser().signIn(passkey),
        await browser.confirm(passkey),
        await world.browser().recover(recoveryCode),
      ];
      expect(asked).toEqual([
        'passkey sign-in',
        'passkey sign-in',
        'passkey confirm',
        'recovery-code sign-in',
      ]);
      for (const { cookies } of answers) expect(cookies).toEqual([]);
      expect(answers.map(({ body, location }) => body['error'] ?? location)).toEqual([
        null,
        'refused',
        'refused',
        '/home?error=refused',
      ]);
      expect(await world.storageRows('sessions:')).toEqual(before);
    });

    test('AC18: startVerifiedSession starts for a sign-in and proves again to confirm', async () => {
      const world = await start();
      const { browser, passkey, personId } = await member(world);
      const [started] = await world.sessions.list(personId);
      world.clock.time += MINUTE;
      const confirmed = await browser.confirm(passkey);
      expect(sessionCookie(confirmed)).toBeDefined();
      const listed = await world.sessions.list(personId);
      expect(listed.map(({ id }) => id)).toEqual([started!.id]);
      const request = new Request(ORIGIN, {
        headers: { cookie: `__Host-app=${browser.jar.get('__Host-app')}` },
      });
      const found = await world.sessions.lookup(request);
      expect(found!.session.proofs).toEqual([{ method: 'passkey', at: world.clock.time }]);
      // Signed out, there is nothing to prove again.
      const begin = startVerifiedSession(world.sessions);
      const nobody = { personId, method: 'passkey', request: new Request(ORIGIN) } as const;
      expect(await begin({ ...nobody, purpose: 'confirm' })).toEqual({ refused: 'refused' });
      expect(await begin({ ...nobody, purpose: 'sign-in' })).toHaveProperty('setCookie');
    });

    test("AC18: confirming with another person's passkey changes nothing", async () => {
      const world = await start();
      const ada = await member(world);
      const grace = await member(world);
      const send = await ada.browser.prepare.signIn(grace.passkey, { signCount: 9 }, 'confirm');
      const stored = async () => [
        await world.storageRows('sessions:'),
        await world.read('SELECT * FROM credentials_passkeys ORDER BY credential_id'),
      ];
      const before = await stored();
      expect(await send()).toMatchObject({ body: { error: 'passkey-failed' }, cookies: [] });
      expect(await stored()).toEqual(before);
    });

    test('AC18: confirming without a session is refused', async () => {
      const world = await start();
      const { passkey } = await member(world);
      expect(await partOf(world.browser().confirm(passkey), 'body')).toEqual({ error: 'refused' });
    });

    test('AC19: each error name has its case', async () => {
      const world = await start();
      const { browser, passkey, recoveryCode } = await member(world);
      const code = await world.invite();
      const expired = await world.service.createInvite({ expiresAt: world.clock.time + 1 });
      expect(
        await partOf(world.browser().join(await createSoftwarePasskey(), code), 'status'),
      ).toBe(200);
      const joinWith = (inviteCode: string) =>
        world.browser().post('/passkey/join/options', { inviteCode });
      const send = await world.browser().prepare.signIn(passkey);
      await send();
      world.clock.time += 1;
      const answers = [
        ['invalid-code', await joinWith(code)],
        ['invalid-code', await joinWith('0000-0000-0000-0000')],
        ['expired', await joinWith(expired.code)],
        ['expired', await send()],
        ['passkey-failed', await world.browser().signIn(await createSoftwarePasskey())],
        ['refused', await browser.post('/passkey/options', { purpose: 'link' })],
        ['recent-sign-in-required', await world.browser().add(passkey)],
      ] as const;
      for (const [error, { body }] of answers) expect(body).toEqual({ error });
      expect(await partOf(browser.remove(passkey.id), 'location')).toBe(
        '/security?error=last-way-in',
      );
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe('/home');
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=invalid-code',
      );
    });

    test('a batch the database gave up on asks to try again, never says a wrong code', async () => {
      const world = await start();
      const { browser, passkey, recoveryCode, session } = await member(world);
      const gaveUp = (pattern: RegExp) => {
        world.faults.batch = failing(pattern, 1, conflict());
      };
      gaveUp(CLAIM);
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe(
        '/home?error=refused',
      );
      expect(await partOf(world.browser().recover(recoveryCode), 'location')).toBe('/home');
      const code = await world.invite();
      const joining = await createSoftwarePasskey();
      gaveUp(JOIN);
      expect(await partOf(world.browser().join(joining, code), 'body')).toEqual({
        error: 'refused',
      });
      expect(await partOf(world.browser().join(joining, code), 'status')).toBe(200);
      const added = await createSoftwarePasskey();
      gaveUp(JOIN);
      expect(await partOf(browser.add(added), 'body')).toEqual({ error: 'refused' });
      expect(await partOf(browser.add(added), 'status')).toBe(200);
      gaveUp(/SET sign_count/);
      expect(await partOf(world.browser().signIn(passkey), 'body')).toEqual({ error: 'refused' });
      gaveUp(/DELETE FROM credentials_passkeys/);
      expect(await world.service.removePasskey(session(), added.id)).toEqual({
        error: 'refused',
      });
      expect(await world.service.removePasskey(session(), added.id)).toEqual({
        status: 'ok',
      });
      gaveUp(/INSERT INTO credentials_recovery_codes/);
      expect(await world.service.makeRecoveryCode(session())).toEqual({ error: 'refused' });
    });

    test('an answer is never cached', async () => {
      const world = await start();
      const response = await world.service.handlers['/passkey/options'](
        new Request(ORIGIN, { method: 'POST', body: '{}', headers: { origin: ORIGIN } }),
      );
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    test('a session that a route renews sends its new cookie along', async () => {
      const world = await start();
      const { browser } = await member(world);
      const signedIn = browser.jar.get('__Host-app');
      world.clock.time += 2 * 60 * MINUTE;
      const { answer } = await browser.begin('/passkey/options', { purpose: 'confirm' });
      expect(answer.cookies).toHaveLength(2);
      expect(sessionCookie(answer)).toBeDefined();
      expect(browser.jar.get('__Host-app')).toBe(signedIn);
    });
  });
}
