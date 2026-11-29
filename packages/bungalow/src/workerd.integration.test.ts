import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { withWorker } from '@lostgradient/workerd-testing';
import { describe, expect, test } from 'bun:test';

import type { R2Bucket } from '@lostgradient/object-store';
import { checkBungalow } from './conformance.ts';
import { openBindingBungalow, resolveWorkerBungalowDescriptor } from './index.ts';
import { generateUlid } from './ulid.ts';

const entry = new URL('./workerd-fixture.test-support.ts', import.meta.url).pathname;

describe('Worker bindings', () => {
  test('names invalid Worker entries without inferring their database kind', () => {
    expect(() =>
      resolveWorkerBungalowDescriptor({
        name: 'bungalow-test',
        env: { BUNGALOW_TEST_D1: {}, BUNGALOW_TEST_HYPERDRIVE: {}, BUNGALOW_TEST_BUCKET: {} },
      }),
    ).toThrow('BUNGALOW_TEST_D1');
    expect(() =>
      resolveWorkerBungalowDescriptor({
        name: 'bungalow-test',
        env: { BUNGALOW_TEST_D1: {}, BUNGALOW_TEST_BUCKET: {} },
      }),
    ).toThrow('BUNGALOW_TEST_D1');
    expect(() =>
      resolveWorkerBungalowDescriptor({
        name: 'bungalow-test',
        env: {
          BUNGALOW_TEST_D1: { prepare: () => undefined },
          BUNGALOW_TEST_BUCKET: {
            list: () => undefined,
            get: () => undefined,
            put: () => undefined,
          },
          BUNGALOW_TEST_BUCKET_ID: 'account/bucket',
          BUNGALOW_TEST_SECRET_API_KEY: 1,
        },
      }),
    ).toThrow('BUNGALOW_TEST_SECRET_API_KEY');
  });

  test('opens, reopens, and rejects stale configuration inside the Worker', async () => {
    await withWorker(
      { entry, d1Databases: ['BUNGALOW_TEST_D1'], r2Buckets: ['BUNGALOW_TEST_BUCKET'] },
      async ({ dispatchFetch, getR2Bucket }) => {
        const first = await dispatchFetch('https://worker.test/');
        expect(first.status).toBe(200);
        const firstBody = (await first.json()) as Record<string, unknown>;
        expect(firstBody['secret']).toBe('worker-secret');
        expect(firstBody['write']).toEqual({ outcome: 'committed' });
        const second = await dispatchFetch('https://worker.test/reopen');
        expect(second.status).toBe(200);
        const secondBody = (await second.json()) as Record<string, unknown>;
        expect(secondBody['deploymentId']).toBe(firstBody['deploymentId']);
        expect(secondBody['workspaceId']).toBe(firstBody['workspaceId']);
        expect(secondBody['write']).toEqual({ outcome: 'conflict' });
        const bucket = (await getR2Bucket('BUNGALOW_TEST_BUCKET')) as unknown as R2Bucket;
        expect(await bucket.get('deployment-id')).not.toBeNull();
        expect(await bucket.get('workspace-id')).not.toBeNull();
        const foreign = await dispatchFetch('https://worker.test/foreign');
        expect(foreign.status).toBe(409);
        expect(await foreign.text()).toContain('Existing remote state');
      },
    );
  });

  test('snapshots caller options before the first R2 read settles', async () => {
    await withWorker(
      { entry, d1Databases: ['BUNGALOW_TEST_D1'], r2Buckets: ['BUNGALOW_TEST_BUCKET'] },
      async ({ getD1Database, getR2Bucket }) => {
        const actual = (await getR2Bucket('BUNGALOW_TEST_BUCKET')) as unknown as R2Bucket;
        let release: (() => void) | undefined;
        const firstRead = new Promise<void>((resolve) => {
          release = resolve;
        });
        let delayed = true;
        const descriptor = resolveWorkerBungalowDescriptor({
          name: 'bungalow-test',
          env: {
            BUNGALOW_TEST_D1: await getD1Database('BUNGALOW_TEST_D1'),
            BUNGALOW_TEST_BUCKET: {
              list: actual.list.bind(actual),
              get: async (key: string) => {
                if (delayed) {
                  delayed = false;
                  await firstRead;
                }
                return actual.get(key);
              },
              put: actual.put.bind(actual),
            },
            BUNGALOW_TEST_BUCKET_ID: 'account/bucket',
            BUNGALOW_TEST_SECRET_API_KEY: 'original-secret',
          },
        });
        const options = {
          name: 'bungalow-test',
          descriptor,
          databaseWorkspaceClaim: async () => {},
          writableConfiguration: true,
        };
        const opening = openBindingBungalow(options);
        (options as { name: string; writableConfiguration: boolean }).name = 'other-home';
        (options as { name: string; writableConfiguration: boolean }).writableConfiguration = false;
        release?.();
        using home = await opening;
        expect(home.name).toBe('bungalow-test');
        expect(home.configurationWriteCapability).toBe('writable');
        expect(await home.deploymentSecrets.read('api-key')).toBe('original-secret');
      },
    );
  });

  test('runs home conformance against Miniflare D1 and R2 bindings', async () => {
    await withWorker(
      { entry, d1Databases: ['BUNGALOW_TEST_D1'], r2Buckets: ['BUNGALOW_TEST_BUCKET'] },
      async ({ getD1Database, getR2Bucket }) => {
        const bucket = (await getR2Bucket('BUNGALOW_TEST_BUCKET')) as unknown as R2Bucket;
        const descriptor = resolveWorkerBungalowDescriptor({
          name: 'bungalow-test',
          env: {
            BUNGALOW_TEST_D1: await getD1Database('BUNGALOW_TEST_D1'),
            BUNGALOW_TEST_BUCKET: bucket,
            BUNGALOW_TEST_BUCKET_ID: 'account/bucket',
            BUNGALOW_TEST_SECRET_API_KEY: 'worker-secret',
          },
        });
        await checkBungalow((options) =>
          openBindingBungalow({
            name: 'bungalow-test',
            descriptor,
            databaseWorkspaceClaim: async () => {},
            writableConfiguration: true,
            ...options,
          }),
        );
        const claims: unknown[] = [];
        const expectedBinding =
          descriptor.database.kind === 'd1' ? descriptor.database.binding : undefined;
        const homes = await Promise.all(
          Array.from({ length: 8 }, () =>
            openBindingBungalow({
              name: 'bungalow-test',
              descriptor,
              writableConfiguration: true,
              databaseWorkspaceClaim: async (database) => {
                claims.push(database);
              },
            }),
          ),
        );
        for (const home of homes) home.close();
        expect(
          claims.every(
            (database) =>
              typeof database === 'object' &&
              database !== null &&
              'kind' in database &&
              database.kind === 'd1' &&
              'binding' in database &&
              database.binding === expectedBinding,
          ),
        ).toBe(true);
      },
    );
  });

  test('claims the encoded physical bucket identity when markers are copied', async () => {
    await withWorker(
      {
        entry,
        d1Databases: ['BUNGALOW_TEST_D1'],
        r2Buckets: ['BUNGALOW_TEST_BUCKET_ONE', 'BUNGALOW_TEST_BUCKET_TWO'],
      },
      async ({ getD1Database, getR2Bucket }) => {
        const database = await getD1Database('BUNGALOW_TEST_D1');
        const firstBucket = (await getR2Bucket('BUNGALOW_TEST_BUCKET_ONE')) as unknown as R2Bucket;
        const secondBucket = (await getR2Bucket('BUNGALOW_TEST_BUCKET_TWO')) as unknown as R2Bucket;
        const d1 = database as unknown as {
          prepare(query: string): {
            run(): Promise<unknown>;
            bind(...values: string[]): {
              run(): Promise<unknown>;
              first(): Promise<{ resource: string } | null>;
            };
          };
        };
        await d1
          .prepare('CREATE TABLE claims (workspace TEXT PRIMARY KEY, resource TEXT NOT NULL)')
          .run();
        const claim = async (
          _database: unknown,
          resource: string,
          workspaceId: string | undefined,
        ) => {
          if (workspaceId === undefined) return;
          const existing = await d1
            .prepare('SELECT resource FROM claims WHERE workspace = ?')
            .bind(workspaceId)
            .first();
          if (existing === null) {
            await d1
              .prepare('INSERT INTO claims (workspace, resource) VALUES (?, ?)')
              .bind(workspaceId, resource)
              .run();
            return;
          }
          if (existing.resource !== resource)
            throw new Error('workspace already belongs to another bucket');
        };
        const descriptor = (bucket: R2Bucket, bucketId: string) =>
          resolveWorkerBungalowDescriptor({
            name: 'bungalow-test',
            env: {
              BUNGALOW_TEST_D1: database,
              BUNGALOW_TEST_BUCKET: bucket,
              BUNGALOW_TEST_BUCKET_ID: bucketId,
            },
          });
        const firstDescriptor = descriptor(firstBucket, 'account/one');
        using first = await openBindingBungalow({
          name: 'bungalow-test',
          descriptor: firstDescriptor,
          databaseWorkspaceClaim: claim,
        });
        const persisted = await d1
          .prepare('SELECT resource FROM claims WHERE workspace = ?')
          .bind(first.workspaceId)
          .first();
        // This is byte-for-byte the claim an S3 home with bucket `account/one` and root prefix
        // already holds; a Worker binding is only another transport to that same home.
        expect(persisted?.resource).toBe('s3://account%2Fone/');
        for (const key of ['deployment-id', 'workspace-id']) {
          const marker = await firstBucket.get(key);
          if (marker === null) throw new Error('The first bucket has no marker.');
          await secondBucket.put(key, new Uint8Array(await marker.arrayBuffer()), {
            onlyIf: new Headers({ 'if-none-match': '*' }),
          });
        }
        const rejected = await rejectionOf(
          openBindingBungalow({
            name: 'bungalow-test',
            descriptor: descriptor(secondBucket, 'account/two'),
            databaseWorkspaceClaim: claim,
          }),
        );
        expect(rejected).toBeInstanceOf(Error);
        expect((rejected as Error).message).toContain(
          'workspace already belongs to another bucket',
        );
        using reopened = await openBindingBungalow({
          name: 'bungalow-test',
          descriptor: firstDescriptor,
          databaseWorkspaceClaim: claim,
        });
        expect(reopened.workspaceId).toBe(first.workspaceId);
      },
    );
  });

  test('reuses an existing S3 claim namespace and identities through an R2 binding', async () => {
    await withWorker(
      { entry, d1Databases: ['BUNGALOW_TEST_D1'], r2Buckets: ['BUNGALOW_TEST_BUCKET'] },
      async ({ getD1Database, getR2Bucket }) => {
        const bucket = (await getR2Bucket('BUNGALOW_TEST_BUCKET')) as unknown as R2Bucket;
        const database = await getD1Database('BUNGALOW_TEST_D1');
        const d1 = database as unknown as {
          prepare(query: string): {
            run(): Promise<unknown>;
            bind(...values: string[]): {
              run(): Promise<unknown>;
              first(): Promise<{ resource: string } | null>;
            };
          };
        };
        await d1
          .prepare('CREATE TABLE claims (workspace TEXT PRIMARY KEY, resource TEXT NOT NULL)')
          .run();
        const workspaceId = generateUlid();
        await d1
          .prepare('INSERT INTO claims (workspace, resource) VALUES (?, ?)')
          .bind(workspaceId, 's3://legacy-s3-bucket/')
          .run();
        await bucket.put('deployment-id', new TextEncoder().encode(`${workspaceId}\n`), {
          onlyIf: new Headers({ 'if-none-match': '*' }),
        });
        await bucket.put('workspace-id', new TextEncoder().encode(`${workspaceId}\n`), {
          onlyIf: new Headers({ 'if-none-match': '*' }),
        });
        const descriptor = resolveWorkerBungalowDescriptor({
          name: 'bungalow-test',
          env: {
            BUNGALOW_TEST_D1: database,
            BUNGALOW_TEST_BUCKET: bucket,
            BUNGALOW_TEST_BUCKET_ID: 'legacy-s3-bucket',
          },
        });
        using home = await openBindingBungalow({
          name: 'bungalow-test',
          descriptor,
          databaseWorkspaceClaim: async (_database, resource, claimedWorkspace) => {
            const existing = await d1
              .prepare('SELECT resource FROM claims WHERE workspace = ?')
              .bind(claimedWorkspace ?? '')
              .first();
            if (existing?.resource !== resource) throw new Error('the persisted S3 claim changed');
          },
        });
        expect(home.deploymentId).toBe(workspaceId);
        expect(home.workspaceId).toBe(workspaceId);
        expect(
          (
            await d1
              .prepare('SELECT resource FROM claims WHERE workspace = ?')
              .bind(workspaceId)
              .first()
          )?.resource,
        ).toBe('s3://legacy-s3-bucket/');
      },
    );
  });
});
