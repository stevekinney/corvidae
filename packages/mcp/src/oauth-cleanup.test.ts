import { MemoryStorage } from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing';
import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OAuthStore } from './oauth-store.ts';

const verifier = 'a'.repeat(43);
const consent = {
  issuer: 'https://issuer.test',
  client: 'client',
  redirect: 'https://client.test/callback',
  csrf: 'csrf',
  binding: 'binding',
  subject: 'subject',
  challenge: createHash('sha256').update(verifier).digest('base64url'),
  expiresAt: 2000,
  tenant: 'tenant',
  resource: 'https://resource.test',
  scopes: ['read'],
  state: '',
};
const binding = {
  issuer: consent.issuer,
  client: consent.client,
  csrf: consent.csrf,
  binding: consent.binding,
  subject: consent.subject,
};
async function approve(store: OAuthStore, identifier: string) {
  await store.createConsent(identifier, consent);
  expect(
    await store.approveConsent(identifier, binding, {
      grantId: identifier,
      code: identifier,
      tenant: consent.tenant,
      subject: consent.subject,
      resource: consent.resource,
      scopes: consent.scopes,
    }),
  ).toBe(true);
  expect(await store.activateGrant(identifier)).toBe(true);
}
async function issue(store: OAuthStore) {
  await approve(store, 'grant');
  expect(
    await store.exchange({
      issuer: consent.issuer,
      code: 'grant',
      client: consent.client,
      redirect: consent.redirect,
      resource: consent.resource,
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: 2000,
      refreshExpiresAt: 2000,
    }),
  ).toBe(true);
}
async function keys(storage: MemoryStorage, prefix = 'oauth:') {
  return Array.fromAsync(storage.scan(prefix)).then((entries) => entries.map(([key]) => key));
}

test('bounded cleanup resumes past live rows and deletes expired transient records and device pointers', async () => {
  using storage = new MemoryStorage();
  const time = spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const store = new OAuthStore(storage);
    await store.createConsent('expired', consent);
    await store.createConsent('live', { ...consent, expiresAt: 4000 });
    await approve(store, 'unredeemed');
    await issue(store);
    await store.createDeviceCode('device', 'BCDFGHJK', {
      issuer: consent.issuer,
      client: consent.client,
      resource: consent.resource,
      scopes: ['read'],
      defaulted: false,
      harness: null,
      host: null,
      expiresAt: 2000,
      interval: 5,
    });
    time.mockReturnValue(3000);
    let cursor: string | undefined;
    let scanned = 0;
    let deleted = 0;
    let pages = 0;
    do {
      const result = await store.purgeExpired({ maximumEntries: 2, ...(cursor ? { cursor } : {}) });
      expect(result.scanned).toBeLessThanOrEqual(2);
      scanned += result.scanned;
      deleted += result.deleted;
      pages++;
      cursor = result.cursor;
      if (pages > 10) throw new Error('Cleanup failed to advance its cursor');
    } while (cursor);
    expect(scanned).toBe(6);
    expect(deleted).toBe(6);
    expect(await keys(storage, 'oauth:user-code:')).toEqual([]);
    expect(await keys(storage, 'oauth:consent:')).toHaveLength(1);
    expect(await store.getGrant('grant')).toEqual(expect.objectContaining({ active: true }));
    expect(await store.getGrant('unredeemed')).toEqual(expect.objectContaining({ active: true }));
    expect(await store.purgeExpired({ maximumEntries: 10 })).toEqual({ scanned: 1, deleted: 0 });
  } finally {
    time.mockRestore();
  }
});

test('refresh cleanup preserves expired spent evidence until the family is revoked', async () => {
  using storage = new MemoryStorage();
  const time = spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const store = new OAuthStore(storage);
    await issue(store);
    const rotation = {
      issuer: consent.issuer,
      refresh: 'refresh',
      client: consent.client,
      resource: consent.resource,
      access: 'next-access',
      nextRefresh: 'next-refresh',
      accessExpiresAt: 4000,
      refreshExpiresAt: 4000,
      scopes: ['read'],
    };
    expect(await store.rotate(rotation)).toBe('rotated');
    time.mockReturnValue(3000);
    expect(await store.purgeExpired({ maximumEntries: 10 })).toEqual({ scanned: 3, deleted: 0 });
    expect(await store.rotate(rotation)).toBe('replay_revoked');
    expect(await store.getAccess('next-access')).toBeNull();
    time.mockReturnValue(5000);
    expect(await store.purgeExpired({ maximumEntries: 10 })).toEqual({ scanned: 3, deleted: 3 });
    expect(await store.getGrant('grant')).toEqual(expect.objectContaining({ active: false }));
  } finally {
    time.mockRestore();
  }
});

test('a replacement written after scanning wins over stale cleanup', async () => {
  using storage = new MemoryStorage();
  const store = new OAuthStore(storage);
  await store.createConsent('expired', { ...consent, expiresAt: Date.now() - 1 });
  const commit = storage.conditionalBatch.bind(storage);
  let raced = false;
  spyOn(storage, 'conditionalBatch').mockImplementation(
    async (conditions, operations, deadline) => {
      if (!raced && operations.some((operation) => operation.type === 'delete')) {
        raced = true;
        const key = conditions[0]!.key;
        const value = JSON.parse(new TextDecoder().decode(conditions[0]!.expectedValue!));
        await storage.put(
          key,
          new TextEncoder().encode(JSON.stringify({ ...value, expiresAt: Date.now() + 60_000 })),
        );
      }
      return commit(conditions, operations, deadline);
    },
  );
  expect(await store.purgeExpired({ maximumEntries: 1 })).toEqual(
    expect.objectContaining({ scanned: 1, deleted: 0 }),
  );
  expect(await keys(storage, 'oauth:consent:')).toHaveLength(1);
});

test('a rotation committed after the scan preserves the now-spent refresh record', async () => {
  using storage = new MemoryStorage();
  const time = spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const store = new OAuthStore(storage);
    await issue(store);
    const commit = storage.conditionalBatch.bind(storage);
    let reached!: () => void;
    const atCommit = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let proceed!: () => void;
    const continueRotation = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    let rotation: Promise<unknown>;
    let rotationHeld = false;
    spyOn(storage, 'conditionalBatch').mockImplementation(
      async (conditions, operations, deadline) => {
        const spendsRefresh = operations.some(
          (operation) =>
            operation.type === 'put' &&
            operation.key.startsWith('oauth:refresh:') &&
            JSON.parse(new TextDecoder().decode(operation.value)).spent === true,
        );
        if (spendsRefresh && !rotationHeld) {
          rotationHeld = true;
          reached();
          await continueRotation;
        } else if (
          operations.some(
            (operation) =>
              operation.type === 'delete' && operation.key.startsWith('oauth:refresh:'),
          )
        ) {
          proceed();
          await rotation;
        }
        return commit(conditions, operations, deadline);
      },
    );
    rotation = store.rotate({
      issuer: consent.issuer,
      refresh: 'refresh',
      client: consent.client,
      resource: consent.resource,
      access: 'next-access',
      nextRefresh: 'next-refresh',
      accessExpiresAt: 4000,
      refreshExpiresAt: 4000,
      scopes: ['read'],
    });
    await atCommit;
    time.mockReturnValue(3000);
    const result = await store.purgeExpired({ maximumEntries: 10 });
    expect(await rotation).toBe('rotated');
    // The old access record expired; the stale refresh deletion must lose its byte comparison.
    expect(result.deleted).toBe(1);
    expect(await keys(storage, 'oauth:refresh:')).toHaveLength(2);
    expect(
      await store.rotate({
        issuer: consent.issuer,
        refresh: 'refresh',
        client: consent.client,
        resource: consent.resource,
        access: 'third-access',
        nextRefresh: 'third-refresh',
        accessExpiresAt: 5000,
        refreshExpiresAt: 5000,
        scopes: ['read'],
      }),
    ).toBe('replay_revoked');
  } finally {
    time.mockRestore();
  }
});

test('device cleanup never deletes a pointer replaced after its read', async () => {
  using storage = new MemoryStorage();
  const store = new OAuthStore(storage);
  await store.createDeviceCode('device', 'BCDFGHJK', {
    issuer: consent.issuer,
    client: consent.client,
    resource: consent.resource,
    scopes: [],
    defaulted: false,
    harness: null,
    host: null,
    expiresAt: Date.now() - 1,
    interval: 5,
  });
  const commit = storage.conditionalBatch.bind(storage);
  let raced = false;
  spyOn(storage, 'conditionalBatch').mockImplementation(
    async (conditions, operations, deadline) => {
      if (!raced) {
        raced = true;
        const pointer = conditions.find((condition) =>
          condition.key.startsWith('oauth:user-code:'),
        )!;
        await storage.put(
          pointer.key,
          new TextEncoder().encode(JSON.stringify({ deviceKey: 'replacement' })),
        );
      }
      return commit(conditions, operations, deadline);
    },
  );
  expect(await store.purgeExpired({ maximumEntries: 10 })).toEqual({ scanned: 1, deleted: 0 });
  expect(await keys(storage, 'oauth:user-code:')).toHaveLength(1);
});

test('cleanup validates page size and cursor and propagates storage failure', async () => {
  using storage = new MemoryStorage();
  const store = new OAuthStore(storage);
  for (const maximumEntries of [0, -1, 1.5, NaN, Infinity])
    expect(await throwingRejectionOf(store.purgeExpired({ maximumEntries }))).toThrow();
  for (const cursor of ['', '[]', '[0,"other-key"]', '[9,"oauth:access:abc"]'])
    expect(await throwingRejectionOf(store.purgeExpired({ maximumEntries: 1, cursor }))).toThrow();
  await store.createConsent('expired', { ...consent, expiresAt: Date.now() - 1 });
  spyOn(storage, 'conditionalBatch').mockImplementation(async () => {
    throw new Error('store unavailable');
  });
  expect(await throwingRejectionOf(store.purgeExpired({ maximumEntries: 1 }))).toThrow(
    'store unavailable',
  );
});
