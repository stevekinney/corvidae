/** An application with passkeys, its browsers, and faults to stop it part way. */
import type { Storage } from '@lostgradient/storage';

import { migrations, passkeys, type PasskeyRoute, type PasskeysOptions } from '../passkeys.ts';
import { createSessions, storageSessions } from '../sessions.ts';
import { migrate, type SqlDatabase, type SqlStatement } from '../sql/index.ts';
import type { Ceremony, SoftwarePasskey } from './software-authenticator.test-support.ts';
import { rowsOf } from './sql.test-support.ts';

export const ORIGIN = 'https://app.example';
export const RELYING_PARTY = 'app.example';
/** Where the application mounts the routes. Nothing in the package knows it. */
const MOUNT = '/members/access';
export const MINUTE = 60_000;

/** An empty database without the tables, and an empty storage. */
export type PasskeyEnvironment = { database: SqlDatabase; storage: Storage };

/** What may be stopped. Each hook runs before the call it names and may throw or wait. */
export type Faults = {
  batch?: ((sql: string) => void | Promise<void>) | undefined;
  /** Runs after a batch was kept. */
  batched?: ((sql: string) => void | Promise<void>) | undefined;
  write?: ((key: string) => void | Promise<void>) | undefined;
};

const textOf = (statements: readonly SqlStatement[]) => statements.map(({ sql }) => sql).join(';');

function faultyDatabase(database: SqlDatabase, faults: Faults): SqlDatabase {
  return {
    dialect: database.dialect,
    async batch(statements) {
      const sql = textOf(statements);
      await faults.batch?.(sql);
      const results = await database.batch(statements);
      await faults.batched?.(sql);
      return results;
    },
  };
}

function faultyStorage(storage: Storage, faults: Faults): Storage {
  return new Proxy(storage, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') return member;
      const method = member as (...values: unknown[]) => unknown;
      if (property === 'put')
        return async (key: string, value: Uint8Array) => {
          await faults.write?.(key);
          return target.put(key, value);
        };
      if (property === 'conditionalBatch')
        return async (...values: Parameters<NonNullable<Storage['conditionalBatch']>>) => {
          // The keys it writes, so that a hook runs whatever conditions the call has or lacks.
          for (const { key } of values[1]) await faults.write?.(key);
          return target.conditionalBatch!(...values);
        };
      return method.bind(target);
    },
  });
}

/** Lets nobody through until `count` have arrived, so that calls overlap without a sleep. */
export function meeting(count: number): () => Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  let arrived = 0;
  return () => {
    arrived += 1;
    if (arrived === count) resolve();
    return promise;
  };
}

/** Holds each batch whose text matches until `count` of them wait, then lets them all go. */
export function racing(pattern: RegExp, count = 2): NonNullable<Faults['batch']> {
  const arrive = meeting(count);
  let seen = 0;
  return (sql) => {
    if (!pattern.test(sql) || seen === count) return undefined;
    seen += 1;
    return arrive();
  };
}

/** Throws at the first `times` calls whose text matches. */
export function failing(pattern: RegExp, times = 1, error: Error = new Error('stopped')) {
  let left = times;
  return (text: string) => {
    if (left === 0 || !pattern.test(text)) return;
    left -= 1;
    throw error;
  };
}

/** A database error with the code Postgres gives a batch it rolled back for another. */
export const conflict = () => Object.assign(new Error('rolled back'), { code: '40001' });

export type World = Awaited<ReturnType<typeof createWorld>>;

/** An application on a fresh database, with a clock the case moves. */
export async function createWorld(
  open: () => Promise<PasskeyEnvironment>,
  options: Partial<PasskeysOptions> = {},
) {
  const environment = await open();
  await migrate(environment.database, migrations(environment.database.dialect));
  const faults: Faults = {};
  const clock = { time: Date.UTC(2026, 11, 31, 12) };
  const now = () => clock.time;
  const database = faultyDatabase(environment.database, faults);
  const storage = faultyStorage(environment.storage, faults);
  const sessions = createSessions({
    publicOrigin: ORIGIN,
    cookieName: 'app',
    store: storageSessions(environment.storage),
    now,
  });
  const service = passkeys({
    database,
    storage,
    sessions,
    origin: ORIGIN,
    relyingParty: { id: RELYING_PARTY, name: 'App' },
    passkeyName: ({ synced }) => (synced ? 'Synced passkey' : 'Security key'),
    now,
    ...options,
  });

  const storageRows = async (prefix: string) => {
    const rows: [string, string][] = [];
    for await (const [key, bytes] of environment.storage.scan(prefix))
      rows.push([key, new TextDecoder().decode(bytes)]);
    return rows;
  };
  const read = (sql: string) => rowsOf(environment.database, sql);
  return {
    ...environment,
    faults,
    clock,
    sessions,
    service,
    read,
    storageRows,
    /** Everything stored: every row of every table of the package, and every storage record. */
    async everything() {
      const tables = await tablesOf(environment.database);
      const rows: Record<string, unknown> = {};
      for (const table of tables) rows[table] = await read(`SELECT * FROM ${table} ORDER BY 1`);
      return JSON.stringify({ rows, storage: await storageRows('') });
    },
    /** The record of ways in, decoded. */
    async waysIn(): Promise<{ kind: string; id: string; label: string; removed: boolean }[]> {
      const rows = await storageRows('ways-in:');
      return rows.flatMap(([, text]) => (JSON.parse(text) as { waysIn: [] }).waysIn);
    },
    async invite() {
      const { code } = await service.createInvite({ expiresAt: clock.time + 60 * MINUTE });
      return code;
    },
    browser: () => createBrowser(service.handlers),
  };
}

/** The package's own tables, as the database's catalog names them. */
export async function tablesOf(database: SqlDatabase): Promise<string[]> {
  const rows = await rowsOf(
    database,
    database.dialect === 'sqlite'
      ? "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'credentials%' ORDER BY name"
      : "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'credentials%' ORDER BY table_name",
  );
  return rows.map(({ name }) => name as string);
}

/** `environment` without the package's tables and without any record. */
export async function emptied(environment: PasskeyEnvironment): Promise<PasskeyEnvironment> {
  const { database, storage } = environment;
  const tables = await tablesOf(database);
  await database.batch(tables.map((table) => ({ sql: `DROP TABLE ${table}`, parameters: [] })));
  for await (const [key] of storage.scan('')) await storage.delete(key);
  return environment;
}

type Answer = {
  status: number;
  body: Record<string, unknown>;
  cookies: string[];
  location: string | null;
};
type Wrong = Partial<Ceremony>;

/** What an options route returns, as far as the authenticator needs it. */
type Options = { challenge: string; user: { id: string } };

/** A browser: it keeps cookies and answers options with a passkey. */
function createBrowser(handlers: Record<PasskeyRoute, (request: Request) => Promise<Response>>) {
  const jar = new Map<string, string>();
  const send = async (
    route: PasskeyRoute,
    body: string | URLSearchParams,
    headers: Record<string, string> = {},
    origin = ORIGIN,
  ): Promise<Answer> => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await handlers[route](
      new Request(`${origin}${MOUNT}${route}`, {
        method: 'POST',
        body,
        headers: { origin, ...(cookie === '' ? {} : { cookie }), ...headers },
      }),
    );
    const cookies = response.headers.getSetCookie();
    for (const header of cookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(header)!;
      jar.set(name!, value!);
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
      cookies,
      location: response.headers.get('location'),
    };
  };
  const post = (route: PasskeyRoute, fields: object, headers?: Record<string, string>) =>
    send(route, JSON.stringify(fields), { 'content-type': 'application/json', ...headers });

  const ceremony = (options: Options, wrong: Wrong): Ceremony => ({
    challenge: options.challenge,
    origin: ORIGIN,
    relyingPartyId: RELYING_PARTY,
    ...wrong,
  });
  /** The options, or the refusal an options route gave instead. */
  const begin = async (route: PasskeyRoute, fields: object) => {
    const answer = await post(route, fields);
    return { answer, options: answer.body['options'] as Options | undefined };
  };

  /** A new passkey's answer to a join or an addition, ready to send. */
  const registration = async (
    route: '/passkey/join' | '/passkey/add',
    passkey: SoftwarePasskey,
    fields: object,
    wrong: Wrong,
  ): Promise<() => Promise<Answer>> => {
    const { answer, options } = await begin(`${route}/options`, fields);
    if (!options) return async () => answer;
    const credential = await passkey.register(ceremony(options, wrong), options.user.id);
    return () => post(`${route}/verify`, { ...fields, credential });
  };
  const prepare = {
    join: (passkey: SoftwarePasskey, inviteCode: string, wrong: Wrong = {}) =>
      registration('/passkey/join', passkey, { inviteCode }, wrong),
    add: (passkey: SoftwarePasskey, wrong: Wrong = {}) =>
      registration('/passkey/add', passkey, {}, wrong),
    async signIn(
      passkey: SoftwarePasskey,
      wrong: Wrong = {},
      purpose: 'sign-in' | 'confirm' = 'sign-in',
    ): Promise<() => Promise<Answer>> {
      const { answer, options } = await begin('/passkey/options', { purpose });
      if (!options) return async () => answer;
      const credential = await passkey.sign(ceremony(options, wrong));
      return () => post('/passkey/verify', { purpose, credential });
    },
  };
  return {
    jar,
    send,
    post,
    begin,
    prepare,
    form: (route: '/passkeys/remove' | '/recovery', fields: Record<string, string>) =>
      send(route, new URLSearchParams(fields)),
    async join(...values: Parameters<typeof prepare.join>) {
      return (await prepare.join(...values))();
    },
    async add(...values: Parameters<typeof prepare.add>) {
      return (await prepare.add(...values))();
    },
    async signIn(...values: Parameters<typeof prepare.signIn>) {
      return (await prepare.signIn(...values))();
    },
    async confirm(passkey: SoftwarePasskey) {
      return (await prepare.signIn(passkey, {}, 'confirm'))();
    },
    recover: (code: string, returnTo = '/home') =>
      send('/recovery', new URLSearchParams({ code, returnTo })),
    remove: (id: string, returnTo = '/security') =>
      send('/passkeys/remove', new URLSearchParams({ id, returnTo })),
  };
}

/** The session cookie an answer set, or `undefined`. */
export const sessionCookie = ({ cookies }: Pick<Answer, 'cookies'>) =>
  cookies.find((cookie) => cookie.startsWith('__Host-app='));
