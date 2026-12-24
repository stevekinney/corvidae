/**
 * The behaviour every session store has, written once and run in workerd against `storageSessions`
 * and `durableObjectSessions`. It takes the module under test as an argument. Its clock is module
 * state so that a Durable Object in the same isolate can share it. Races are forced with held
 * writes and replies, never with time.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { Storage } from '@lostgradient/storage';

import type {
  SessionObjectStub,
  Sessions,
  SessionSelection,
  SessionsOptions,
  SessionStore,
} from '../sessions.ts';

type Api = typeof import('../sessions.ts');

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const origin = 'https://app.test';

let time = Date.now();
/** The clock of the service and, in the same isolate, of the object half. */
export const contractClock = {
  now: () => time,
  advance: (milliseconds: number) => {
    time += milliseconds;
  },
  reset: () => {
    time = Date.now();
  },
};

// Faults

/** A call stopped on purpose: `reached` settles once it is waiting, `release` lets it go on. */
export interface Hold {
  reached: Promise<void>;
  release(): void;
}

function gate() {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const hold: Hold = { reached: arrived.promise, release: () => released.resolve() };
  return {
    hold,
    async wait() {
      arrived.resolve();
      await released.promise;
    },
  };
}

/** Where a harness puts its store's reads and writes, so a case can hold or break one. */
export function storeFaults() {
  const writeGates: ReturnType<typeof gate>[] = [];
  const readReplyGates: ReturnType<typeof gate>[] = [];
  let lost: { thenReads: boolean } | null = null;
  let refused = false;
  let readsFail = false;
  let writes = 0;
  return {
    /** Every write the store attempted. */
    get writes() {
      return writes;
    },
    /** The next write waits before it reaches the store. Holds queue in call order. */
    holdNextWrite(): Hold {
      const next = gate();
      writeGates.push(next);
      return next.hold;
    },
    /** The next read happens at once, and its answer waits. */
    holdNextReadReply(): Hold {
      const next = gate();
      readReplyGates.push(next);
      return next.hold;
    },
    /** The next write lands and then reports failure, optionally with every later read failing. */
    loseNextWriteReply(options: { thenFailReads?: boolean } = {}) {
      lost = { thenReads: options.thenFailReads ?? false };
    },
    /** The next write fails without landing. */
    refuseNextWrite() {
      refused = true;
    },
    failReads(fail = true) {
      readsFail = fail;
    },
    async read<Result>(operation: () => Promise<Result>): Promise<Result> {
      if (readsFail) throw new Error('store read failed');
      const held = readReplyGates.shift();
      const result = await operation();
      await held?.wait();
      return result;
    },
    async write<Result>(operation: () => Promise<Result>): Promise<Result> {
      writes += 1;
      await writeGates.shift()?.wait();
      if (refused) {
        refused = false;
        throw new Error('store write failed');
      }
      const result = await operation();
      if (lost) {
        readsFail = lost.thenReads;
        lost = null;
        throw new Error('store write reply lost');
      }
      return result;
    },
  };
}

/** The faults of one store under test. */
export type StoreFaults = ReturnType<typeof storeFaults>;

/** `storage` with every read and write routed through `faults`. */
export function faultyStorage(storage: Storage, faults: StoreFaults): Storage {
  return {
    capabilities: () => storage.capabilities(),
    get: (key) => faults.read(() => storage.get(key)),
    put: (key, value) => faults.write(() => storage.put(key, value)),
    delete: (key) => faults.write(() => storage.delete(key)),
    async *scan(prefix, options) {
      yield* await faults.read(() => Array.fromAsync(storage.scan(prefix, options)));
    },
    batch: (operations) => faults.write(() => storage.batch(operations)),
    conditionalBatch: (conditions, operations, deadline) =>
      faults.write(() => storage.conditionalBatch!(conditions, operations, deadline)),
    [Symbol.dispose]: () => storage[Symbol.dispose](),
  };
}

/** `find` with every call to an object routed through `faults`. */
export function faultyFind(
  find: (personId: string) => SessionObjectStub,
  faults: StoreFaults,
): (personId: string) => SessionObjectStub {
  return (personId) => ({
    sessions(call) {
      const send = () => find(personId).sessions(call);
      return call.type === 'read' || call.type === 'list' ? faults.read(send) : faults.write(send);
    },
  });
}

/** What a host hands the suite for one kind of store. */
export interface StoreUnderTest {
  store: SessionStore;
  faults: StoreFaults;
  /** Every key and value the person's sessions occupy, as text. */
  rows(personId: string): Promise<[string, string][]>;
  /** Removes the person's expired sessions: `sessions.purge()`, or the object's alarm. */
  purgeExpired(sessions: Sessions, personId: string): Promise<void>;
}

// Helpers

const requestFor = (setCookie: string) =>
  new Request(origin, { headers: { cookie: setCookie.split(';', 1)[0]! } });
const secretOf = (setCookie: string) => setCookie.split(';', 1)[0]!.split('.').at(-1)!;
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    () => 'rejected',
  );

// Cookies and the origin rule, which no store takes part in

/** Cases for `originCookie` and `isSameOriginWrite`. */
export function describeCookieContract(api: Api): void {
  describe('the cookie follows the public origin', () => {
    test('an https origin gives a __Host- cookie with these exact flags', () => {
      const cookie = api.originCookie(origin, 'app');
      expect(cookie.name).toBe('__Host-app');
      expect(cookie.set('value', 60)).toBe(
        '__Host-app=value; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=60',
      );
      expect(cookie.clear()).toBe('__Host-app=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0');
    });

    for (const loopback of ['http://localhost', 'http://127.0.0.1:8787', 'http://[::1]:3000'])
      test(`${loopback} gives a bare cookie without Secure`, () => {
        const cookie = api.originCookie(loopback, 'app');
        expect(cookie.name).toBe('app');
        expect(cookie.set('value', 60)).toBe(
          'app=value; Path=/; HttpOnly; SameSite=Lax; Max-Age=60',
        );
      });

    for (const refused of [
      'http://app.test',
      'http://localhost.app.test',
      'http://127.0.0.2',
      'https://app.test/',
      'https://app.test/path',
      'https://user:password@app.test',
      'https://APP.test',
      'https://app.test:443',
      'https://app.test.',
      'https://*.app.test',
      'ftp://app.test',
      'null',
    ])
      test(`the origin ${refused} throws`, () => {
        expect(() => api.originCookie(refused, 'app')).toThrow(TypeError);
      });

    for (const name of ['', 'a b', 'a;b', '__Host-app', 'x'.repeat(65)])
      test(`the name "${name}" throws`, () => {
        expect(() => api.originCookie(origin, name)).toThrow(TypeError);
      });

    test('a value that could add an attribute throws', () => {
      expect(() => api.originCookie(origin, 'app').set('a; Domain=app.test', 60)).toThrow(
        TypeError,
      );
    });

    test('a request with two cookies of the name reads neither', () => {
      const request = new Request(origin, { headers: { cookie: '__Host-app=a; __Host-app=b' } });
      expect(api.originCookie(origin, 'app').read(request)).toBeNull();
    });
  });

  describe('isSameOriginWrite', () => {
    const cases: [string, Record<string, string>, boolean][] = [
      ['Sec-Fetch-Site same-origin', { 'sec-fetch-site': 'same-origin' }, true],
      ['same-site', { 'sec-fetch-site': 'same-site', origin }, false],
      ['cross-site', { 'sec-fetch-site': 'cross-site', origin }, false],
      ['none', { 'sec-fetch-site': 'none' }, false],
      ['the public Origin', { origin, cookie: 'a=b' }, true],
      ['another Origin', { origin: 'https://other.test' }, false],
      ['Origin null', { origin: 'null' }, false],
      ['neither header and no cookie', {}, true],
      ['neither header but a cookie', { cookie: 'a=b' }, false],
    ];
    for (const [name, headers, expected] of cases)
      test(name, () => {
        const request = new Request(origin, { method: 'POST', headers });
        expect(api.isSameOriginWrite(request, origin)).toBe(expected);
      });
  });
}

// The service over a store

/** Cases every store passes. `open` returns a store whose people no earlier case has used. */
export function describeSessionContract(
  api: Api,
  storeName: string,
  open: () => Promise<StoreUnderTest>,
): void {
  describe(`sessions over ${storeName}`, () => {
    let under: StoreUnderTest;
    let ended: { personId: string; sessionIds: string[] }[];
    let reported: unknown[];
    let person: string;
    let people = 0;

    beforeEach(async () => {
      contractClock.reset();
      under = await open();
      ended = [];
      reported = [];
      people += 1;
      person = `person-${people}-${crypto.randomUUID()}`;
    });

    const service = (options: Partial<SessionsOptions> = {}) =>
      api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: under.store,
        now: contractClock.now,
        onSessionsEnded: (value) => {
          ended.push(value);
        },
        reportError: (error) => {
          reported.push(error);
        },
        ...options,
      });
    const endedIds = () => ended.flatMap(({ sessionIds }) => sessionIds).toSorted();
    const live = async (sessions: Sessions, setCookie: string) => {
      const found = await sessions.lookup(requestFor(setCookie));
      return found?.session.id ?? null;
    };

    describe('start and lookup', () => {
      test('a started session is found by its cookie and stored as a hash', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'any method at all', {
          provider: 'https://issuer.test',
          label: 'Laptop',
        });
        expect(setCookie).toMatch(
          /^__Host-app=[\w-]+\.[\w-]{22}\.[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000$/,
        );
        expect(await sessions.lookup(requestFor(setCookie))).toEqual({
          session,
          setCookie: null,
        });
        expect(session.proofs).toEqual([
          { method: 'any method at all', at: contractClock.now(), provider: 'https://issuer.test' },
        ]);
        expect(session).not.toHaveProperty('secretHash');
        const rows = await under.rows(person);
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain(secretOf(setCookie));
      });

      test('a wrong secret and a cookie without the prefix are refused', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        const value = setCookie.split(';', 1)[0]!.slice('__Host-app='.length);
        const wrong = `${value.slice(0, -43)}${'A'.repeat(43)}`;
        for (const cookie of [`__Host-app=${wrong}`, `app=${value}`, '__Host-app=junk'])
          expect(await sessions.lookup(new Request(origin, { headers: { cookie } }))).toBeNull();
      });

      test('person ids are bounded by their bytes and must be well formed', async () => {
        const sessions = service();
        // Two bytes each, so 128 of them are exactly the limit.
        const { session } = await sessions.start('é'.repeat(128), 'passkey');
        expect(session.personId).toBe('é'.repeat(128));
        for (const refused of ['', 'é'.repeat(129), '\ud800'])
          expect(await rejection(sessions.start(refused, 'passkey'))).toBe('rejected');
        expect(await rejection(sessions.start(person, ''))).toBe('rejected');
      });
    });

    describe('listing and ending', () => {
      test('lists the shared shape and marks the current one', async () => {
        const sessions = service();
        const first = await sessions.start(person, 'oauth', {
          provider: 'https://issuer.test',
          label: 'Laptop',
          place: 'Denver',
          workspaceId: 'workspace',
        });
        const second = await sessions.start(person, 'passkey');
        const listed = await sessions.list(person, first.session.id);
        const at = new Date(contractClock.now()).toISOString();
        expect(listed.toSorted((a, b) => a.method.localeCompare(b.method))).toEqual([
          {
            id: first.session.id,
            method: 'oauth',
            provider: 'https://issuer.test',
            label: 'Laptop',
            place: 'Denver',
            lastActiveAt: at,
            current: true,
          },
          { id: second.session.id, method: 'passkey', label: '', lastActiveAt: at, current: false },
        ]);
      });

      const scopes: SessionSelection['scope'][] = ['one', 'others', 'all'];
      for (const scope of scopes)
        test(`ending ${scope} refuses what it ends on the next lookup`, async () => {
          const sessions = service();
          const kept = await sessions.start(person, 'passkey');
          const other = await sessions.start(person, 'passkey');
          if (scope === 'one') await sessions.end(person, other.session.id);
          else if (scope === 'others') await sessions.endOthers(person, kept.session.id);
          else await sessions.endAll(person);
          expect(await live(sessions, other.setCookie)).toBeNull();
          expect(await live(sessions, kept.setCookie)).toBe(
            scope === 'all' ? null : kept.session.id,
          );
          expect(endedIds()).toEqual(
            (scope === 'all' ? [kept.session.id, other.session.id] : [other.session.id]).toSorted(),
          );
          expect(await under.rows(person)).toHaveLength(scope === 'all' ? 0 : 1);
        });

      test('sign-out ends the request session and clears the cookie', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        expect(await sessions.signOut(requestFor(setCookie))).toBe(sessions.cookie.clear());
        expect(await live(sessions, setCookie)).toBeNull();
        expect(endedIds()).toEqual([session.id]);
        expect(await sessions.signOut(new Request(origin))).toBe(sessions.cookie.clear());
      });

      test('a failing listener is reported and the sign-out stands', async () => {
        const sessions = service({
          onSessionsEnded: () => Promise.reject(new Error('socket close failed')),
        });
        const { setCookie } = await sessions.start(person, 'passkey');
        await sessions.endAll(person);
        expect(await live(sessions, setCookie)).toBeNull();
        expect(reported).toHaveLength(1);
      });
    });

    describe('lifetimes and renewal', () => {
      test('a lookup renews after an hour and not before', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour - 1);
        expect((await sessions.lookup(requestFor(setCookie)))!.setCookie).toBeNull();
        contractClock.advance(1);
        const renewed = (await sessions.lookup(requestFor(setCookie)))!;
        expect(renewed.setCookie).toBe(setCookie);
        expect(renewed.session.lastActiveAt).toBe(contractClock.now());
      });

      test('a session ends after 30 days without use', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(30 * day);
        expect(await live(sessions, setCookie)).toBeNull();
        expect(await sessions.list(person)).toEqual([]);
      });

      test('a session ends after 90 days however much it is used', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        for (let step = 0; step < 4; step += 1) {
          contractClock.advance(20 * day);
          expect(await live(sessions, setCookie)).toBe(session.id);
        }
        const last = (await sessions.lookup(requestFor(setCookie)))!;
        expect(last.session.expiresAt).toBe(session.createdAt + 90 * day);
        contractClock.advance(10 * day);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('with renewal off a lookup writes nothing', async () => {
        const sessions = service({ lifetimes: { renew: false } });
        const { setCookie } = await sessions.start(person, 'passkey');
        const writes = under.faults.writes;
        contractClock.advance(2 * day);
        expect((await sessions.lookup(requestFor(setCookie)))!.setCookie).toBeNull();
        expect(under.faults.writes).toBe(writes);
      });

      test('shortened lifetimes apply to sessions already stored', async () => {
        const { setCookie } = await service().start(person, 'passkey');
        contractClock.advance(2 * day);
        const shortened = service({ lifetimes: { maximumMilliseconds: day } });
        expect(await live(shortened, setCookie)).toBeNull();
      });

      for (const lifetimes of [
        { idleMilliseconds: 31 * day },
        { maximumMilliseconds: 91 * day },
        { idleMilliseconds: 0 },
      ])
        test(`the lifetimes ${JSON.stringify(lifetimes)} throw`, () => {
          expect(() => service({ lifetimes })).toThrow(TypeError);
        });

      test('a purge removes expired rows and keeps live ones', async () => {
        const sessions = service();
        contractClock.advance(-31 * day);
        const stale = await sessions.start(person, 'passkey');
        contractClock.reset();
        const fresh = await sessions.start(person, 'passkey');
        await under.purgeExpired(sessions, person);
        const rows = JSON.stringify(await under.rows(person));
        expect(rows).not.toContain(stale.session.id);
        expect(rows).toContain(fresh.session.id);
        expect(await live(sessions, fresh.setCookie)).toBe(fresh.session.id);
      });
    });

    describe('proving it again', () => {
      test('replaces the proof, the new cookie works and the old one is refused', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'oauth', {
          provider: 'https://issuer.test',
        });
        contractClock.advance(minute);
        const writes = under.faults.writes;
        const proven = (await sessions.proveAgain(requestFor(setCookie), 'passkey'))!;
        expect(under.faults.writes).toBe(writes + 1);
        expect(proven.session.id).toBe(session.id);
        expect(proven.session.createdAt).toBe(session.createdAt);
        expect(proven.session.proofs).toEqual([{ method: 'passkey', at: contractClock.now() }]);
        expect(await live(sessions, proven.setCookie)).toBe(session.id);
        expect(await live(sessions, setCookie)).toBeNull();
        expect(ended).toEqual([]);
      });

      test('a proof is recent for ten minutes by default', async () => {
        const { session } = await service().start(person, 'passkey');
        const now = contractClock.now();
        expect(api.requireRecent(session, undefined, now + 10 * minute)).toBe(true);
        expect(api.requireRecent(session, undefined, now + 10 * minute + 1)).toBe(false);
        expect(api.requireRecent(session, minute, now + minute + 1)).toBe(false);
      });
    });

    describe('the issuer identity', () => {
      test('holds the last sign-in and looks the session up again', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'email-code');
        const identity = (await sessions.issuerSession(requestFor(setCookie)))!;
        expect(identity).toMatchObject({
          subject: person,
          tenant: person,
          binding: session.id,
          signedInAt: session.createdAt,
        });
        await sessions.proveAgain(requestFor(setCookie), 'passkey');
        expect(await identity.stillSignedIn()).toBe(true);
        await sessions.end(person, session.id);
        expect(await identity.stillSignedIn()).toBe(false);
      });
    });

    describe('concurrent calls', () => {
      const endings = {
        end: (sessions: Sessions, id: string) => sessions.end(person, id),
        endOthers: (sessions: Sessions) => sessions.endOthers(person, 'none'),
        endAll: (sessions: Sessions) => sessions.endAll(person),
      };
      const names = ['end', 'endOthers', 'endAll'] as const;

      for (const ending of names) {
        test(`${ending} during a renewal wins: nothing comes back`, async () => {
          const sessions = service();
          const { session, setCookie } = await sessions.start(person, 'passkey');
          contractClock.advance(hour);
          const renewal = under.faults.holdNextWrite();
          const lookup = sessions.lookup(requestFor(setCookie));
          await renewal.reached;
          await endings[ending](sessions, session.id);
          renewal.release();
          expect(await lookup).toBeNull();
          expect(await under.rows(person)).toEqual([]);
        });

        test(`${ending} held across a renewal still removes it`, async () => {
          const sessions = service();
          const { session, setCookie } = await sessions.start(person, 'passkey');
          contractClock.advance(hour);
          const removal = under.faults.holdNextWrite();
          const call = endings[ending](sessions, session.id);
          await removal.reached;
          expect((await sessions.lookup(requestFor(setCookie)))!.setCookie).not.toBeNull();
          removal.release();
          await call;
          expect(await under.rows(person)).toEqual([]);
          expect(endedIds()).toEqual([session.id]);
        });

        test(`${ending} during a proof: null, and nothing stored`, async () => {
          const sessions = service();
          const { session, setCookie } = await sessions.start(person, 'passkey');
          const proof = under.faults.holdNextWrite();
          const proving = sessions.proveAgain(requestFor(setCookie), 'passkey');
          await proof.reached;
          await endings[ending](sessions, session.id);
          proof.release();
          expect(await proving).toBeNull();
          expect(await under.rows(person)).toEqual([]);
        });

        test(`${ending} held across a proof removes the proven session`, async () => {
          const sessions = service();
          const { session, setCookie } = await sessions.start(person, 'passkey');
          const removal = under.faults.holdNextWrite();
          const call = endings[ending](sessions, session.id);
          await removal.reached;
          const proven = (await sessions.proveAgain(requestFor(setCookie), 'passkey'))!;
          removal.release();
          await call;
          expect(await live(sessions, proven.setCookie)).toBeNull();
          expect(await under.rows(person)).toEqual([]);
        });
      }

      test('a lookup already holding its answer is served; the next is refused', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        const reply = under.faults.holdNextReadReply();
        const lookup = sessions.lookup(requestFor(setCookie));
        await reply.reached;
        await sessions.end(person, session.id);
        reply.release();
        expect((await lookup)!.session.id).toBe(session.id);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('a renewal that loses to another renewal keeps the person signed in', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour);
        const renewal = under.faults.holdNextWrite();
        const loser = sessions.lookup(requestFor(setCookie));
        await renewal.reached;
        const winner = (await sessions.lookup(requestFor(setCookie)))!;
        renewal.release();
        expect(winner.setCookie).not.toBeNull();
        expect(await loser).toMatchObject({ session: { id: session.id }, setCookie: null });
      });

      test('a renewal that loses to a proof does not restore the old secret', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour);
        const renewal = under.faults.holdNextWrite();
        const lookup = sessions.lookup(requestFor(setCookie));
        await renewal.reached;
        const proven = (await sessions.proveAgain(requestFor(setCookie), 'passkey'))!;
        renewal.release();
        expect(await lookup).toBeNull();
        expect(await live(sessions, setCookie)).toBeNull();
        expect(await live(sessions, proven.setCookie)).toBe(proven.session.id);
      });

      test('a proof that loses to a renewal reads again and succeeds', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour);
        const proof = under.faults.holdNextWrite();
        const proving = sessions.proveAgain(requestFor(setCookie), 'passkey');
        await proof.reached;
        expect((await sessions.lookup(requestFor(setCookie)))!.setCookie).not.toBeNull();
        proof.release();
        const proven = (await proving)!;
        expect(await live(sessions, proven.setCookie)).toBe(proven.session.id);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('two proofs at once leave exactly one working cookie', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        const first = under.faults.holdNextWrite();
        const loser = sessions.proveAgain(requestFor(setCookie), 'passkey');
        await first.reached;
        const winner = (await sessions.proveAgain(requestFor(setCookie), 'passkey'))!;
        first.release();
        expect(await loser).toBeNull();
        expect(await live(sessions, winner.setCookie)).toBe(session.id);
        expect(await under.rows(person)).toHaveLength(1);
      });

      test('two endings of one session both succeed', async () => {
        const sessions = service();
        const { session } = await sessions.start(person, 'passkey');
        const removal = under.faults.holdNextWrite();
        const first = sessions.end(person, session.id);
        await removal.reached;
        await sessions.endAll(person);
        removal.release();
        await first;
        expect(await under.rows(person)).toEqual([]);
      });

      test('ending all does not reach a session still being written', async () => {
        const sessions = service();
        const starting = under.faults.holdNextWrite();
        const start = sessions.start(person, 'passkey');
        await starting.reached;
        await sessions.endAll(person);
        starting.release();
        const { session, setCookie } = await start;
        expect(await live(sessions, setCookie)).toBe(session.id);
      });
    });

    describe('a write whose reply is lost', () => {
      test('a start reads back and returns the cookie', async () => {
        const sessions = service();
        under.faults.loseNextWriteReply();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        expect(await live(sessions, setCookie)).toBe(session.id);
      });

      test('a renewal reads back and sends the cookie', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour);
        under.faults.loseNextWriteReply();
        expect((await sessions.lookup(requestFor(setCookie)))!.setCookie).not.toBeNull();
      });

      test('a renewal that never lands serves the session without a cookie', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(hour);
        under.faults.refuseNextWrite();
        const result = (await sessions.lookup(requestFor(setCookie)))!;
        expect(result).toMatchObject({ session: { id: session.id }, setCookie: null });
        expect(reported).toHaveLength(1);
      });

      test('a proof reads back and returns the new cookie', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply();
        const proven = (await sessions.proveAgain(requestFor(setCookie), 'passkey'))!;
        expect(await live(sessions, proven.setCookie)).toBe(proven.session.id);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('a proof that never lands rejects and the old cookie still works', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        under.faults.refuseNextWrite();
        expect(await rejection(sessions.proveAgain(requestFor(setCookie), 'passkey'))).toBe(
          'rejected',
        );
        expect(await live(sessions, setCookie)).toBe(session.id);
      });

      test('a proof that cannot be read back rejects and may sign the person out', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply({ thenFailReads: true });
        expect(await rejection(sessions.proveAgain(requestFor(setCookie), 'passkey'))).toBe(
          'rejected',
        );
        under.faults.failReads(false);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('an ending reads back, succeeds and tells the listener', async () => {
        const sessions = service();
        const { session } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply();
        await sessions.end(person, session.id);
        expect(endedIds()).toEqual([session.id]);
      });

      test('an ending that cannot be read back rejects and still tells the listener', async () => {
        const sessions = service();
        const { session } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply({ thenFailReads: true });
        expect(await rejection(sessions.end(person, session.id))).toBe('rejected');
        expect(endedIds()).toEqual([session.id]);
      });
    });

    describe('a failed read', () => {
      test('every call rejects and nothing changes', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        const identity = (await sessions.issuerSession(requestFor(setCookie)))!;
        const writes = under.faults.writes;
        under.faults.failReads();
        for (const call of [
          () => sessions.lookup(requestFor(setCookie)),
          () => sessions.find(person, session.id),
          () => sessions.list(person),
          () => sessions.proveAgain(requestFor(setCookie), 'passkey'),
          () => sessions.end(person, session.id),
          () => sessions.endOthers(person, session.id),
          () => sessions.endAll(person),
          () => sessions.signOut(requestFor(setCookie)),
          () => sessions.issuerSession(requestFor(setCookie)),
          () => identity.stillSignedIn(),
        ])
          expect(await rejection(call())).toBe('rejected');
        expect(under.faults.writes).toBe(writes);
        under.faults.failReads(false);
        expect(await live(sessions, setCookie)).toBe(session.id);
      });
    });
  });
}

/**
 * Cases only `storageSessions` has: what it refuses, and a purge that reads before it writes.
 * `memory` returns an empty storage that meets every requirement.
 */
export function describeStorageStoreContract(api: Api, memory: () => Storage): void {
  describe('storageSessions', () => {
    for (const missing of [
      { conditionalBatch: false },
      { atomicBatch: false },
      { readAfterWrite: 'session' as const },
      { readAfterWrite: 'eventual' as const },
    ])
      test(`refuses ${JSON.stringify(missing)} when it is created`, () => {
        const storage = faultyStorage(memory(), storeFaults());
        const capabilities = { ...storage.capabilities(), ...missing };
        expect(() => api.storageSessions({ ...storage, capabilities: () => capabilities })).toThrow(
          TypeError,
        );
      });

    test('refuses a storage without the method it reports', () => {
      const storage: Storage = faultyStorage(memory(), storeFaults());
      delete storage.conditionalBatch;
      expect(() => api.storageSessions(storage)).toThrow(TypeError);
    });

    test('a purge keeps a session renewed after it was read', async () => {
      contractClock.reset();
      const faults = storeFaults();
      const sessions = api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: api.storageSessions(faultyStorage(memory(), faults)),
        now: contractClock.now,
      });
      const { session, setCookie } = await sessions.start('person', 'passkey');
      contractClock.advance(30 * day - 1);
      const renewal = faults.holdNextWrite();
      const lookup = sessions.lookup(requestFor(setCookie));
      await renewal.reached;
      contractClock.advance(1);
      const removal = faults.holdNextWrite();
      const purge = sessions.purge();
      await removal.reached;
      renewal.release();
      await lookup;
      removal.release();
      await purge;
      const kept = await sessions.find('person', session.id);
      expect(kept?.id).toBe(session.id);
    });
  });
}

/** Cases only the object half has. `stub` is a person's object that no other case uses. */
export function describeSessionObjectContract(stub: () => SessionObjectStub): void {
  describe('the Durable Object calls', () => {
    test('a version the object does not know is refused', async () => {
      const call = { version: 2, type: 'list', person: { namespace: 'app', personId: 'person' } };
      expect(await rejection(stub().sessions(call as never))).toBe('rejected');
    });
  });
}
