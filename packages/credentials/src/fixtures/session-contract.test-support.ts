/**
 * The behaviour every session store has, written once and run in workerd against `storageSessions`
 * and `durableObjectSessions`. It takes the module under test as an argument. Its clock is module
 * state so that a Durable Object in the same isolate can share it. Races are forced with held
 * writes and replies, never with time.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { MAX_BATCH_OPERATIONS, type Storage } from '@lostgradient/storage';

import type {
  SessionObjectStorage,
  SessionObjectStub,
  SessionObjectTransaction,
  Sessions,
  SessionSelection,
  SessionsOptions,
  SessionStore,
  StoredSession,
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
  let lost: { thenReads: boolean | 'once' } | null = null;
  let refused = false;
  let readsFail: boolean | 'once' = false;
  let writes = 0;
  let failing: { after: number; landed: boolean } | null = null;
  /** One storage call, which the armed `failCall` may break. */
  async function call<Result>(operation: () => Promise<Result>, atomic = false): Promise<Result> {
    if (failing && failing.after-- === 0) {
      const { landed } = failing;
      failing = null;
      // A transaction that rejects has rolled back, so it never lands.
      if (landed && !atomic) await operation();
      throw new Error('storage call failed');
    }
    return operation();
  }
  return {
    call,
    /**
     * Fails the call at `index`, counting reads and writes from the next one. With `landed`, the
     * call takes effect before it rejects.
     */
    failCall(index: number, landed: boolean) {
      failing = { after: index, landed };
    },
    /** Disarms `failCall`, answering whether the call it named was never made. */
    disarm(): boolean {
      const unreached = failing !== null;
      failing = null;
      return unreached;
    },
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
    /** The next write lands and then reports failure, optionally with one or all later reads failing. */
    loseNextWriteReply(options: { thenFailReads?: boolean | 'once' } = {}) {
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
      if (readsFail) {
        if (readsFail === 'once') readsFail = false;
        throw new Error('store read failed');
      }
      const held = readReplyGates.shift();
      const result = await call(operation);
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
      const result = await call(operation);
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

/** An object's `ctx.storage` with every call, those inside a transaction too, through `faults`. */
export function faultyObjectStorage(
  storage: SessionObjectStorage,
  faults: StoreFaults,
): SessionObjectStorage {
  const values = (target: SessionObjectTransaction): SessionObjectTransaction => ({
    get: (key) => faults.call(() => target.get(key)),
    list: (options) => faults.call(() => target.list(options)),
    put: (key, value) => faults.call(() => target.put(key, value)),
    delete: (key) => faults.call(() => target.delete(key)),
  });
  return {
    ...values(storage),
    transaction: (change) =>
      faults.call(
        () => storage.transaction((transaction) => change(values(transaction))),
        /* atomic */ true,
      ),
    getAlarm: () => faults.call(() => storage.getAlarm()),
    setAlarm: (at) => faults.call(() => storage.setAlarm(at)),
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
  /** Puts a record under a key of the person's store, behind the service's back. */
  plant(personId: string, key: string, record: unknown): Promise<void>;
  /** Removes the person's expired sessions: `sessions.purge()`, or the object's alarm. */
  purgeExpired(sessions: Sessions, personId: string): Promise<void>;
  /** The same again after a failure: a second `purge()`, or the platform's retry of the alarm. */
  retryPurge(sessions: Sessions, personId: string): Promise<void>;
  /** Faults at each call of the underlying storage, inside a person's object included. */
  storageFaults: StoreFaults;
  /** When the person's object is next woken. Only the Durable Object store has one. */
  scheduled?(personId: string): Promise<number | null>;
  /** What the object half told its own listener. */
  endedByAlarm?(): { personId: string; sessionIds: string[] }[];
}

/** The alarm of a person's object, which only the Durable Object store has. */
export interface AlarmUnderTest extends StoreUnderTest {
  scheduled(personId: string): Promise<number | null>;
  schedule(personId: string, time: number): Promise<void>;
  endedByAlarm(): { personId: string; sessionIds: string[] }[];
}

const personSegment = (personId: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(personId)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

// The SHA-256 of forty-three `A` characters, written out so the hashed bytes cannot change unseen.
const hashOfFortyThreeAs = '0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a';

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

/**
 * Cases for `originCookie` and `isSameOriginWrite`. `characters` are the ones beside a cookie's
 * name to try: workerd's headers take any, and Bun's only those of Latin-1.
 */
export function describeCookieContract(api: Api, characters: readonly string[]): void {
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

    for (const refused of ['http://app.test', 'https://app.test/path'])
      test(`createSessions throws for ${refused}`, () => {
        const options = { publicOrigin: refused, cookieName: 'app', store: {} as SessionStore };
        expect(() => api.createSessions(options)).toThrow(TypeError);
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

    const read = (cookie: string) =>
      api.originCookie(origin, 'app').read(new Request(origin, { headers: { cookie } }));

    test('a space or a tab around a cookie is ignored', () => {
      expect(read('__Host-app=value')).toBe('value');
      expect(read('other=1;  \t__Host-app=value \t; more=1')).toBe('value');
    });

    for (const character of characters)
      test(`the character ${character.charCodeAt(0).toString(16)} belongs to the name beside it`, () => {
        expect(read(`${character}__Host-app=other`)).toBeNull();
        expect(read(`a=1; ${character}__Host-app=other`)).toBeNull();
        expect(read(`__Host-app${character}=other`)).toBeNull();
        expect(read(`${character}__Host-app=other; __Host-app=value`)).toBe('value');
        expect(read(`__Host-app=value; ${character}__Host-app=other`)).toBe('value');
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

      test('the stored hash is SHA-256 of the secret’s characters', async () => {
        const sessions = service();
        const { session } = await sessions.start(person, 'passkey');
        const [[key, text]] = (await under.rows(person)) as [[string, string]];
        expect(key).toBe(`sessions:app:${personSegment(person)}:${session.id}`);
        await under.plant(person, key, { ...JSON.parse(text), secretHash: hashOfFortyThreeAs });
        const value = `${personSegment(person)}.${session.id}.${'A'.repeat(43)}`;
        expect(await live(sessions, `__Host-app=${value}`)).toBe(session.id);
      });

      test('a 30-minute idle lifetime counts a use to within 30 seconds', async () => {
        const sessions = service({ lifetimes: { idleMilliseconds: 30 * minute } });
        const { session, setCookie } = await sessions.start(person, 'passkey');
        contractClock.advance(14 * minute);
        expect(await live(sessions, setCookie)).toBe(session.id);
        contractClock.advance(29 * minute);
        expect(await live(sessions, setCookie)).toBe(session.id);
        contractClock.advance(30 * minute);
        expect(await live(sessions, setCookie)).toBeNull();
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

      test('sign-out with a wrong secret ends nothing, though it clears the cookie', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        const [pair] = setCookie.split(';', 1);
        const forged = `${pair!.slice(0, -43)}${'A'.repeat(43)}`;
        expect(await sessions.signOut(requestFor(forged))).toBe(sessions.cookie.clear());
        expect(await live(sessions, setCookie)).toBe(session.id);
        expect(endedIds()).toEqual([]);
      });

      test('a store takes a write only over the revision it follows', async () => {
        const sessions = service();
        await sessions.start(person, 'passkey');
        const [entry] = await under.store.list({ namespace: 'app', personId: person });
        const stored = entry as StoredSession;
        const write = (revision: number) => under.store.replace('app', { ...stored, revision });
        expect(await write(stored.revision)).toBe(false);
        expect(await write(stored.revision + 2)).toBe(false);
        expect(await write(stored.revision + 1)).toBe(true);
      });

      test('details passed as null are left out of a session that can be read', async () => {
        const sessions = service();
        const nothing = null as unknown as string;
        const { session, setCookie } = await sessions.start(person, 'passkey', {
          provider: nothing,
          label: nothing,
          place: nothing,
          workspaceId: nothing,
        });
        expect(await live(sessions, setCookie)).toBe(session.id);
        expect(session.label).toBe('');
        expect(session).not.toHaveProperty('place');
        const proven = await sessions.proveAgain(requestFor(setCookie), person, 'totp', {
          provider: nothing,
        });
        expect(await live(sessions, proven!.setCookie)).toBe(session.id);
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

    describe('a fault at each storage call in turn', () => {
      /**
       * Runs `attempt` with the first storage call failing, then the second, until the operation
       * makes no further call: once rejecting without effect, once after taking effect.
       */
      const atEachCall = async (
        attempt: (arm: () => void, disarm: () => boolean) => Promise<void>,
      ) => {
        for (const landed of [false, true]) {
          let unreached = false;
          for (let index = 0; index < 40; index += 1) {
            await attempt(
              () => under.storageFaults.failCall(index, landed),
              // Answers whether the fault fired.
              () => {
                unreached = under.storageFaults.disarm();
                return !unreached;
              },
            );
            if (unreached) break;
          }
          expect(unreached).toBe(true);
        }
      };
      /** A new person each time, so no earlier session or alarm stands in for this one's. */
      const someone = () => `fault-${crypto.randomUUID()}`;
      const stored = (personId: string, namespace = 'app') =>
        under.store.list({ namespace, personId });
      const storedIds = async (personId: string, namespace?: string) => {
        const entries = await stored(personId, namespace);
        return entries.map(({ id }) => id).toSorted();
      };
      /** Every session an object holds has an alarm no later than its expiry. */
      const expectWoken = async (personId: string) => {
        if (!under.scheduled) return;
        const scheduled = await under.scheduled(personId);
        for (const entry of await stored(personId)) {
          expect(scheduled).not.toBeNull();
          expect(scheduled!).toBeLessThanOrEqual((entry as StoredSession).expiresAt);
        }
      };
      /** What both listeners heard about one person, a session named twice counted twice. */
      const heard = (personId: string) =>
        [...ended, ...(under.endedByAlarm?.() ?? [])]
          .filter((value) => value.personId === personId)
          .flatMap(({ sessionIds }) => sessionIds)
          .toSorted();

      test('a start either rejects and stores nothing, or stores a session with an alarm', async () => {
        const sessions = service();
        await atEachCall(async (arm, disarm) => {
          const who = someone();
          arm();
          const outcome = await rejection(sessions.start(who, 'passkey'));
          disarm();
          expect(await stored(who)).toHaveLength(outcome === 'resolved' ? 1 : 0);
          await expectWoken(who);
        });
      });

      test('a proof with a sooner expiry is never stored without its alarm', async () => {
        const sessions = service();
        const shortened = service({ lifetimes: { idleMilliseconds: 30 * minute } });
        await atEachCall(async (arm, disarm) => {
          const who = someone();
          const { session, setCookie } = await sessions.start(who, 'passkey');
          const request = requestFor(setCookie);
          arm();
          const proven = await shortened.proveAgain(request, who, 'totp').catch(() => 'rejected');
          disarm();
          await expectWoken(who);
          const cookie = typeof proven === 'string' ? setCookie : proven!.setCookie;
          expect(await live(sessions, cookie)).toBe(session.id);
        });
      });

      for (const name of ['end', 'endOthers', 'endAll', 'signOut'] as const)
        test(`${name} and its retry report every removal exactly once`, async () => {
          const sessions = service();
          await atEachCall(async (arm, disarm) => {
            const who = someone();
            const first = await sessions.start(who, 'passkey');
            const second = await sessions.start(who, 'passkey');
            const third = await sessions.start(who, 'passkey');
            const ids = [first, second, third].map(({ session }) => session.id);
            const targets =
              name === 'endAll' ? ids : name === 'endOthers' ? ids.slice(1) : [ids[0]!];
            const run = async () => {
              if (name === 'end') await sessions.end(who, ids[0]!);
              else if (name === 'endOthers') await sessions.endOthers(who, ids[0]!);
              else if (name === 'endAll') await sessions.endAll(who);
              else await sessions.signOut(requestFor(first.setCookie));
            };
            arm();
            const outcome = await rejection(run());
            disarm();
            if (outcome === 'rejected') await run();
            // A success is only ever reported once the targets are gone.
            expect(await storedIds(who)).toEqual(
              ids.filter((id) => !targets.includes(id)).toSorted(),
            );
            expect(heard(who)).toEqual(targets.toSorted());
          });
        });

      test('a purge that fails rejects, and with its retry reports every removal once', async () => {
        await atEachCall(async (arm, disarm) => {
          const who = someone();
          // Its own namespace, so that a purge of shared storage meets only these rows.
          const cookieName = under.scheduled ? 'app' : who;
          const sessions = service({ cookieName });
          const first = await sessions.start(who, 'passkey');
          const second = await sessions.start(who, 'passkey');
          contractClock.advance(30 * day);
          const kept = await sessions.start(who, 'passkey');
          arm();
          const outcome = await rejection(under.purgeExpired(sessions, who));
          const fired = disarm();
          expect(outcome).toBe(fired ? 'rejected' : 'resolved');
          if (fired) await under.retryPurge(sessions, who);
          expect(await storedIds(who, cookieName)).toEqual([kept.session.id]);
          expect(heard(who)).toEqual([first.session.id, second.session.id].toSorted());
          if (under.scheduled) expect(await under.scheduled(who)).toBe(kept.session.expiresAt);
        });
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
        const proven = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
        expect(under.faults.writes).toBe(writes + 1);
        expect(proven.session.id).toBe(session.id);
        expect(proven.session.createdAt).toBe(session.createdAt);
        expect(proven.session.proofs).toEqual([{ method: 'passkey', at: contractClock.now() }]);
        expect(await live(sessions, proven.setCookie)).toBe(session.id);
        expect(await live(sessions, setCookie)).toBeNull();
        expect(ended).toEqual([]);
      });

      test('a proof by someone else changes nothing', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        const before = await under.rows(person);
        const writes = under.faults.writes;
        expect(
          await sessions.proveAgain(requestFor(setCookie), `${person}-other`, 'passkey'),
        ).toBeNull();
        expect(under.faults.writes).toBe(writes);
        expect(await under.rows(person)).toEqual(before);
        expect(await live(sessions, setCookie)).toBe(session.id);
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
        await sessions.proveAgain(requestFor(setCookie), person, 'passkey');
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
          const proving = sessions.proveAgain(requestFor(setCookie), person, 'passkey');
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
          const proven = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
          removal.release();
          await call;
          expect(await live(sessions, proven.setCookie)).toBeNull();
          expect(await under.rows(person)).toEqual([]);
        });
      }

      const overtaking = {
        ...endings,
        proveAgain: (sessions: Sessions, _id: string, setCookie: string) =>
          sessions.proveAgain(requestFor(setCookie), person, 'passkey'),
        purge: async (sessions: Sessions) => {
          contractClock.advance(30 * day);
          await under.purgeExpired(sessions, person);
        },
      };
      for (const name of ['end', 'endOthers', 'endAll', 'proveAgain', 'purge'] as const)
        test(`a lookup holding its answer across ${name} is not refused late by the store`, async () => {
          const sessions = service();
          const { session, setCookie } = await sessions.start(person, 'passkey');
          const reply = under.faults.holdNextReadReply();
          const lookup = sessions.lookup(requestFor(setCookie));
          await reply.reached;
          await overtaking[name](sessions, session.id, setCookie);
          reply.release();
          // Expiry is judged when the answer arrives, so only a removal can be overtaken.
          const held = await lookup;
          expect(held?.session.id ?? null).toBe(name === 'purge' ? null : session.id);
          expect(await live(sessions, setCookie)).toBeNull();
        });

      test('two starts at once both work', async () => {
        const sessions = service();
        const first = under.faults.holdNextWrite();
        const one = sessions.start(person, 'passkey');
        await first.reached;
        const two = await sessions.start(person, 'passkey');
        first.release();
        const held = await one;
        expect(await live(sessions, held.setCookie)).toBe(held.session.id);
        expect(await live(sessions, two.setCookie)).toBe(two.session.id);
      });

      test('a start in progress is untouched by another session’s lookup, renewal, proof and end', async () => {
        const sessions = service();
        const other = await sessions.start(person, 'passkey');
        const starting = under.faults.holdNextWrite();
        const start = sessions.start(person, 'passkey');
        await starting.reached;
        await sessions.list(person);
        contractClock.advance(hour);
        expect(await live(sessions, other.setCookie)).toBe(other.session.id);
        const proven = await sessions.proveAgain(requestFor(other.setCookie), person, 'passkey');
        expect(proven).not.toBeNull();
        await sessions.end(person, other.session.id);
        starting.release();
        const started = await start;
        expect(await live(sessions, started.setCookie)).toBe(started.session.id);
      });

      test('ending the others does not reach a session still being written', async () => {
        const sessions = service();
        const starting = under.faults.holdNextWrite();
        const start = sessions.start(person, 'passkey');
        await starting.reached;
        await sessions.endOthers(person, 'none');
        starting.release();
        const { session, setCookie } = await start;
        expect(await live(sessions, setCookie)).toBe(session.id);
      });

      test('a purge during a start leaves the new session', async () => {
        const sessions = service();
        await sessions.start(person, 'passkey');
        contractClock.advance(30 * day);
        const starting = under.faults.holdNextWrite();
        const start = sessions.start(person, 'passkey');
        await starting.reached;
        await under.purgeExpired(sessions, person);
        starting.release();
        const { session, setCookie } = await start;
        expect(await live(sessions, setCookie)).toBe(session.id);
        expect(await under.rows(person)).toHaveLength(1);
      });

      test('a proof overtaken by a purge of its expired session gets null', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        const proof = under.faults.holdNextWrite();
        const proving = sessions.proveAgain(requestFor(setCookie), person, 'passkey');
        await proof.reached;
        contractClock.advance(30 * day);
        await under.purgeExpired(sessions, person);
        proof.release();
        expect(await proving).toBeNull();
        expect(await under.rows(person)).toEqual([]);
      });

      test('two calls that keep different sessions end both', async () => {
        const sessions = service();
        const first = await sessions.start(person, 'passkey');
        const second = await sessions.start(person, 'passkey');
        const removal = under.faults.holdNextWrite();
        const keepFirst = sessions.endOthers(person, first.session.id);
        await removal.reached;
        await sessions.endOthers(person, second.session.id);
        removal.release();
        await keepFirst;
        expect(await under.rows(person)).toEqual([]);
      });

      const removals = ['end', 'endOthers', 'endAll', 'purge'] as const;
      for (const held of names)
        for (const other of removals)
          test(`${held} held while ${other} runs: both succeed and the target is gone`, async () => {
            const sessions = service();
            const stale = await sessions.start(person, 'passkey');
            contractClock.advance(30 * day);
            const target = await sessions.start(person, 'passkey');
            const kept = await sessions.start(person, 'passkey');
            const run = async (name: (typeof removals)[number]) => {
              if (name === 'end') await sessions.end(person, target.session.id);
              else if (name === 'endOthers') await sessions.endOthers(person, kept.session.id);
              else if (name === 'endAll') await sessions.endAll(person);
              else await under.purgeExpired(sessions, person);
            };
            const removal = under.faults.holdNextWrite();
            const first = run(held);
            await removal.reached;
            await run(other);
            removal.release();
            await first;
            const rows = JSON.stringify(await under.rows(person));
            expect(rows).not.toContain(target.session.id);
            expect(rows.includes(kept.session.id)).toBe(held !== 'endAll' && other !== 'endAll');
            if (other === 'purge') expect(rows).not.toContain(stale.session.id);
          });

      test('two purges at once both succeed', async () => {
        const sessions = service();
        await sessions.start(person, 'passkey');
        contractClock.advance(30 * day);
        await Promise.all([
          under.purgeExpired(sessions, person),
          under.purgeExpired(sessions, person),
        ]);
        expect(await under.rows(person)).toEqual([]);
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
        const proven = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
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
        const proving = sessions.proveAgain(requestFor(setCookie), person, 'passkey');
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
        const loser = sessions.proveAgain(requestFor(setCookie), person, 'passkey');
        await first.reached;
        const winner = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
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
        const proven = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
        expect(await live(sessions, proven.setCookie)).toBe(proven.session.id);
        expect(await live(sessions, setCookie)).toBeNull();
      });

      test('a proof that never lands rejects and the old cookie still works', async () => {
        const sessions = service();
        const { session, setCookie } = await sessions.start(person, 'passkey');
        under.faults.refuseNextWrite();
        expect(await rejection(sessions.proveAgain(requestFor(setCookie), person, 'passkey'))).toBe(
          'rejected',
        );
        expect(await live(sessions, setCookie)).toBe(session.id);
      });

      test('a proof whose first read back fails is read once more', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply({ thenFailReads: 'once' });
        const proven = (await sessions.proveAgain(requestFor(setCookie), person, 'passkey'))!;
        expect(await live(sessions, proven.setCookie)).toBe(proven.session.id);
      });

      test('a proof that cannot be read back rejects and may sign the person out', async () => {
        const sessions = service();
        const { setCookie } = await sessions.start(person, 'passkey');
        under.faults.loseNextWriteReply({ thenFailReads: true });
        expect(await rejection(sessions.proveAgain(requestFor(setCookie), person, 'passkey'))).toBe(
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

    describe('a row this release cannot read', () => {
      /** Starts a session, then rewrites its row with `changes`. */
      const unreadable = async (sessions: Sessions, changes: Record<string, unknown>) => {
        const started = await sessions.start(person, 'passkey');
        const rows = await under.rows(person);
        const [key, text] = rows.find(([candidate]) => candidate.endsWith(started.session.id))!;
        await under.plant(person, key, { ...JSON.parse(text), ...changes });
        return started;
      };
      const later = { version: 2 };

      for (const [what, changes] of [
        ['a later version', later],
        ['two proofs', { proofs: [1, 2].map((at) => ({ method: 'passkey', at })) }],
      ] as const)
        test(`with ${what} it is nobody’s session and stays put`, async () => {
          const sessions = service();
          const { setCookie } = await unreadable(sessions, changes);
          const rows = await under.rows(person);
          expect(await live(sessions, setCookie)).toBeNull();
          expect(await sessions.proveAgain(requestFor(setCookie), person, 'passkey')).toBeNull();
          expect(await sessions.issuerSession(requestFor(setCookie))).toBeNull();
          expect(await sessions.list(person)).toEqual([]);
          expect(await under.rows(person)).toEqual(rows);
        });

      for (const ending of ['end', 'endOthers', 'endAll', 'signOut'] as const)
        test(`${ending} removes it and tells the listener`, async () => {
          const sessions = service();
          const { session, setCookie } = await unreadable(sessions, later);
          if (ending === 'end') await sessions.end(person, session.id);
          else if (ending === 'endOthers') await sessions.endOthers(person, 'none');
          else if (ending === 'endAll') await sessions.endAll(person);
          else await sessions.signOut(requestFor(setCookie));
          expect(await under.rows(person)).toEqual([]);
          expect(endedIds()).toEqual([session.id]);
        });

      test('a purge keeps it, expired or not', async () => {
        const sessions = service();
        await unreadable(sessions, { ...later, expiresAt: contractClock.now() - 1 });
        await under.purgeExpired(sessions, person);
        expect(await under.rows(person)).toHaveLength(1);
      });

      test('an ending that never lands does not count it as gone', async () => {
        const sessions = service();
        const { session } = await unreadable(sessions, later);
        under.faults.refuseNextWrite();
        expect(await rejection(sessions.end(person, session.id))).toBe('rejected');
        expect(await under.rows(person)).toHaveLength(1);
        expect(endedIds()).toEqual([]);
      });

      test('a store refuses to write two proofs', async () => {
        await service().start(person, 'passkey');
        const [[, text]] = (await under.rows(person)) as [[string, string]];
        const record = JSON.parse(text) as StoredSession;
        const two = { ...record, id: 'B'.repeat(22), proofs: [...record.proofs, ...record.proofs] };
        expect(await rejection(under.store.create('app', two))).toBe('rejected');
        expect(await rejection(under.store.replace('app', { ...two, id: record.id }))).toBe(
          'rejected',
        );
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
          () => sessions.list(person),
          () => sessions.proveAgain(requestFor(setCookie), person, 'passkey'),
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
      { scanConsistency: 'best-effort' as const },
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
      const listed = await sessions.list('person');
      expect(listed.map(({ id }) => id)).toEqual([session.id]);
    });

    test('ending more sessions than one batch holds, a later batch failing, reports each once', async () => {
      contractClock.reset();
      const storage = memory();
      const faults = storeFaults();
      const heard: string[] = [];
      const sessions = api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: api.storageSessions(faultyStorage(storage, faults)),
        now: contractClock.now,
        onSessionsEnded: ({ sessionIds }) => {
          heard.push(...sessionIds);
        },
      });
      const ids = Array.from({ length: MAX_BATCH_OPERATIONS + 1 }, (_, index) => `id-${index}`);
      for (const id of ids)
        await storage.put(`sessions:app:${personSegment('person')}:${id}`, new Uint8Array());
      // The listing, the removal's own scan and the first batch succeed.
      faults.failCall(3, false);
      expect(await rejection(sessions.endAll('person'))).toBe('rejected');
      expect(faults.disarm()).toBe(false);
      expect(heard).toHaveLength(MAX_BATCH_OPERATIONS);
      await sessions.endAll('person');
      expect(heard.toSorted()).toEqual(ids.toSorted());
    });

    test('a record of corrupt bytes is nobody’s session, and ending removes it', async () => {
      contractClock.reset();
      const storage = memory();
      const sessions = api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: api.storageSessions(storage),
        now: contractClock.now,
      });
      const { session, setCookie } = await sessions.start('person', 'passkey');
      const key = `sessions:app:${personSegment('person')}:${session.id}`;
      // Bytes that are not UTF-8, and text that is not JSON.
      for (const bytes of [new Uint8Array([0xff, 0xfe]), new TextEncoder().encode('{')]) {
        await storage.put(key, bytes);
        expect(await sessions.lookup(requestFor(setCookie))).toBeNull();
        expect(await sessions.list('person')).toEqual([]);
      }
      await sessions.endAll('person');
      expect(await storage.get(key)).toBeNull();
    });

    test('a purge tells the listener what it removed', async () => {
      contractClock.reset();
      const ended: { personId: string; sessionIds: string[] }[] = [];
      const sessions = api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: api.storageSessions(memory()),
        now: contractClock.now,
        onSessionsEnded: (value) => {
          ended.push(value);
        },
      });
      const { session } = await sessions.start('person', 'passkey');
      contractClock.advance(30 * day);
      await sessions.purge();
      expect(ended).toEqual([{ personId: 'person', sessionIds: [session.id] }]);
    });
  });
}

/** The alarm, which only the Durable Object store has. */
export function describeSessionAlarmContract(
  api: Api,
  storeName: string,
  open: () => Promise<AlarmUnderTest>,
): void {
  describe(`the alarm of a person’s object in ${storeName}`, () => {
    let under: AlarmUnderTest;
    let person: string;

    beforeEach(async () => {
      contractClock.reset();
      under = await open();
      person = `alarm-${crypto.randomUUID()}`;
    });

    const service = () =>
      api.createSessions({
        publicOrigin: origin,
        cookieName: 'app',
        store: under.store,
        now: contractClock.now,
      });

    test('a start schedules it at the session expiry', async () => {
      const { session } = await service().start(person, 'passkey');
      expect(await under.scheduled(person)).toBe(session.expiresAt);
    });

    test('an earlier alarm is kept', async () => {
      const earlier = contractClock.now() + hour;
      await under.schedule(person, earlier);
      await service().start(person, 'passkey');
      expect(await under.scheduled(person)).toBe(earlier);
    });

    test('a later alarm is moved to the session expiry', async () => {
      await under.schedule(person, contractClock.now() + 365 * day);
      const { session } = await service().start(person, 'passkey');
      expect(await under.scheduled(person)).toBe(session.expiresAt);
    });

    test('running it removes what expired, tells the listener and sets the next', async () => {
      const sessions = service();
      const first = await sessions.start(person, 'passkey');
      contractClock.advance(day);
      const second = await sessions.start(person, 'passkey');
      contractClock.advance(29 * day);
      await under.purgeExpired(sessions, person);
      const rows = JSON.stringify(await under.rows(person));
      expect(rows).not.toContain(first.session.id);
      expect(rows).toContain(second.session.id);
      expect(await under.scheduled(person)).toBe(second.session.expiresAt);
      expect(under.endedByAlarm()).toContainEqual({
        personId: person,
        sessionIds: [first.session.id],
      });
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

    test('a reply carries the version of its call', async () => {
      const reply = await stub().sessions({
        version: 1,
        type: 'list',
        person: { namespace: 'app', personId: 'person' },
      });
      expect(reply.version).toBe(1);
    });
  });
}
