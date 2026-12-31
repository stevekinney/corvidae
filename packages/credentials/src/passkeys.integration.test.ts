/** The passkey cases on D1 in workerd and on a live Postgres server, with the races that only Postgres has. */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { createPostgresTestServer, trackPostgresPool } from '@lostgradient/testing/postgres-server';
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient, type QueryResult } from 'pg';

import {
  createWorld,
  emptied,
  meeting,
  MINUTE,
  sessionCookie,
} from './fixtures/passkey-world.test-support.ts';
import { describePasskeyContract } from './fixtures/passkeys.test-support.ts';
import { createSoftwarePasskey } from './fixtures/software-authenticator.test-support.ts';
import { failureOf } from './fixtures/sql.test-support.ts';
import type { PasskeysOptions } from './passkeys.ts';
import { postgresDatabase } from './sql/postgres.ts';

// Bun puts a dynamic import into a single-file bundle in an order this library doesn't survive, so
// the runner gets the library as a file of its own. An application's bundle splits it off instead.
const library = '@simplewebauthn/server';
const directory = await mkdtemp(join(tmpdir(), 'credentials-passkeys-'));
const built = await Bun.build({
  entrypoints: [Bun.resolveSync(library, import.meta.dir)],
  outdir: directory,
  target: 'browser',
  format: 'esm',
});
await runSuiteInWorkerd({
  suite: new URL('./passkeys.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB', 'STORAGE'],
  modules: { [library]: built.outputs[0].path },
});

const server = await createPostgresTestServer();
const administrator = trackPostgresPool(new Pool({ connectionString: server.url }));
// Schemas of its own, since a supplied server may hold someone else's tables.
const schema = `credentials_passkeys_${crypto.randomUUID().replaceAll('-', '')}`;
const url = new URL(server.url);
url.searchParams.set('options', `-c search_path=${schema}`);
const shared = trackPostgresPool(new Pool({ connectionString: url.href, max: 12 }));
const storage = new PostgresStorage({ pool: administrator.pool, schema: `${schema}_storage` });

beforeAll(() => administrator.pool.query(`CREATE SCHEMA ${schema}`));
afterAll(async () => {
  await shared.end();
  await administrator.pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await administrator.pool.query(`DROP SCHEMA IF EXISTS ${schema}_storage CASCADE`);
  await storage[Symbol.asyncDispose]();
  await administrator.end();
  await server[Symbol.asyncDispose]();
  await rm(directory, { recursive: true });
});

describePasskeyContract('Postgres', () =>
  emptied({ database: postgresDatabase(shared.pool), storage }),
);

describe('passkeys on Postgres: transactions that overlap', () => {
  /**
   * A world whose next `count` transactions, once `arm` is called, all take their snapshot before
   * any of them goes on. `codes` holds the errors Postgres gave.
   */
  const overlapping = async (options: Partial<PasskeysOptions> = {}) => {
    const codes: unknown[] = [];
    let arrive: (() => Promise<void>) | undefined;
    let left = 0;
    const pool = {
      async connect() {
        const client: PoolClient = await shared.pool.connect();
        return {
          async query(sql: string, parameters?: unknown[]): Promise<QueryResult> {
            try {
              const result = await client.query(sql, parameters);
              if (sql.startsWith('BEGIN') && left > 0) {
                left -= 1;
                await client.query('SELECT 1');
                await arrive!();
              }
              return result;
            } catch (error) {
              codes.push((error as { code?: unknown }).code);
              throw error;
            }
          },
          release: (destroy?: boolean) => client.release(destroy),
        };
      },
    };
    const world = await createWorld(
      () => emptied({ database: postgresDatabase(pool), storage }),
      options,
    );
    const arm = (count: number) => {
      arrive = meeting(count);
      left = count;
    };
    return { world, codes, arm };
  };

  test('AC4: two joins with one invite give one success and one refusal', async () => {
    const { world, codes, arm } = await overlapping();
    const code = await world.invite();
    const sends = [
      await world.browser().prepare.join(await createSoftwarePasskey(), code),
      await world.browser().prepare.join(await createSoftwarePasskey(), code),
    ];
    arm(2);
    const answers = await Promise.all(sends.map((send) => send()));
    expect(codes).toEqual(['40001', '23514']);
    expect(new Set(answers.map(({ body }) => body['error']))).toEqual(
      new Set([undefined, 'invalid-code']),
    );
    expect(await world.read('SELECT * FROM credentials_passkeys')).toHaveLength(1);
  });

  test('AC7: two uses of one recovery code start one session', async () => {
    const { world, codes, arm } = await overlapping();
    const joined = await world.browser().join(await createSoftwarePasskey(), await world.invite());
    const recoveryCode = joined.body['recoveryCode'] as string;
    arm(2);
    const answers = await Promise.all([1, 2].map(() => world.browser().recover(recoveryCode)));
    expect(codes).toEqual(['40001']);
    expect(answers.filter((answer) => sessionCookie(answer))).toHaveLength(1);
    expect(await world.storageRows('sessions:')).toHaveLength(2);
  });

  test("people with codes of their own at one moment don't roll each other back", async () => {
    const people = 10;
    // With a statement of the application's, a join sets the planner back in the same batch.
    const { world, codes, arm } = await overlapping({
      onJoin: () => [{ sql: 'SELECT 1', parameters: [] }],
    });
    const invites = await Promise.all(
      Array.from({ length: 2 * people }, () =>
        world.service.createInvite({ expiresAt: world.clock.time + MINUTE }),
      ),
    );
    const send = await Promise.all(
      invites
        .slice(0, people)
        .map(async ({ code }) => world.browser().prepare.join(await createSoftwarePasskey(), code)),
    );
    // With statistics, Postgres knows the tables are small enough to read in full.
    await shared.pool.query('ANALYZE');
    codes.length = 0;
    arm(people);
    const joined = await Promise.all(send.map((join) => join()));
    expect(joined.map(({ status }) => status)).toEqual(Array(people).fill(200));
    expect(codes).toEqual([]);

    await shared.pool.query('ANALYZE');
    arm(people);
    const recovered = await Promise.all(
      joined.map(({ body }) => world.browser().recover(body['recoveryCode'] as string)),
    );
    expect(recovered.map(({ location }) => location)).toEqual(Array(people).fill('/home'));
    expect(codes).toEqual([]);
  });

  test.each(['on', 'off'])(
    'a join gives enable_seqscan back as the session had it: %s',
    async (setting) => {
      // One connection, whose session chose the value itself.
      await using pool = trackPostgresPool(new Pool({ connectionString: url.href, max: 1 }));
      await pool.pool.query(`SET enable_seqscan = ${setting}`);
      const environment = await emptied({ database: postgresDatabase(pool.pool), storage });
      // Fails with the setting's value as its message.
      const world = await createWorld(async () => environment, {
        onJoin: () => [
          {
            sql: "SELECT ('enable_seqscan is ' || current_setting('enable_seqscan'))::integer",
            parameters: [],
          },
        ],
      });
      const code = await world.invite();
      const failure = await failureOf(world.browser().join(await createSoftwarePasskey(), code));
      expect((failure as Error).message).toContain(`enable_seqscan is ${setting}`);
      // Nothing of it outlasts the transaction.
      const after = await pool.pool.query('SHOW enable_seqscan');
      expect(after.rows).toEqual([{ enable_seqscan: setting }]);
    },
  );
});
