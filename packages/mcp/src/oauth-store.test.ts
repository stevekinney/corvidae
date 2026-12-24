import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OAuthStore } from './oauth-store.ts';

const verifier = 'a'.repeat(43);
const consent = {
  issuer: 'https://issuer.test',
  tenant: 'tenant',
  resource: 'https://resource.test',
  scopes: ['read'],
  state: '',
  client: 'client',
  redirect: 'https://client.test/callback',
  csrf: 'csrf',
  binding: 'binding',
  subject: 'subject',
  challenge: createHash('sha256').update(verifier).digest('base64url'),
  expiresAt: 4_102_444_800_000,
};
const binding = {
  issuer: 'https://issuer.test',
  client: 'client',
  csrf: 'csrf',
  binding: 'binding',
  subject: 'subject',
};

/** Approves a consent and activates its grant, as the issuer does around its second look. */
async function approved(
  store: OAuthStore,
  ...[id, bound, approval]: Parameters<OAuthStore['approveConsent']>
): Promise<boolean> {
  const written = await store.approveConsent(id, bound, approval);
  if (written) await store.activateGrant(approval.grantId);
  return written;
}
/** The same for a device code. */
async function approvedDevice(
  store: OAuthStore,
  ...[userCode, approval, now]: Parameters<OAuthStore['approveDeviceCode']>
): Promise<boolean> {
  return (
    (await store.approveDeviceCode(userCode, approval, now)) &&
    (await store.activateDeviceApproval(userCode, approval.grantId, approval, now))
  );
}

describe('OAuthStore consent', () => {
  test('retains older grants without inventing an approval time', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    for (const id of ['old', 'new']) {
      await store.createConsent(id, consent);
      expect(
        await approved(store, id, binding, {
          grantId: id,
          code: `code-${id}`,
          tenant: consent.tenant,
          subject: consent.subject,
          resource: consent.resource,
          scopes: consent.scopes,
        }),
      ).toBe(true);
    }
    for await (const [key, bytes] of storage.scan('oauth:grant:')) {
      const grant = JSON.parse(new TextDecoder().decode(bytes)) as {
        grantId: string;
        approvedAt?: number;
      };
      if (grant.grantId === 'old') {
        delete grant.approvedAt;
        await storage.put(key, new TextEncoder().encode(JSON.stringify(grant)));
      }
    }
    const identity = { issuer: consent.issuer, tenant: consent.tenant, subject: consent.subject };
    const grants = await store.listGrants(identity);
    expect(grants.find((grant) => grant.grantId === 'old')?.approvedAt).toBeNull();
    expect(grants.find((grant) => grant.grantId === 'new')?.approvedAt).toEqual(expect.any(Number));
    const oldGrant = await store.getGrant('old');
    expect(oldGrant?.approvedAt).toBeNull();
    expect(await store.revokeOwnedGrant('old', identity)).toBe(true);
    const revokedGrant = await store.getGrant('old');
    expect(revokedGrant?.active).toBe(false);
  });
  test("recording a use between rotate's read and its commit never fails the rotation", async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('rotating', consent);
    await approved(store, 'rotating', binding, {
      grantId: 'rotating',
      code: 'code-rotating',
      tenant: consent.tenant,
      subject: consent.subject,
      resource: consent.resource,
      scopes: consent.scopes,
    });
    await store.exchange({
      issuer: consent.issuer,
      code: 'code-rotating',
      client: 'client',
      redirect: consent.redirect,
      resource: consent.resource,
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
    });
    const grantKeys: string[] = [];
    for await (const [key] of storage.scan('oauth:grant:')) grantKeys.push(key);
    const get = storage.get.bind(storage);
    let interleaved = false;
    spyOn(storage, 'get').mockImplementation(async (name: string) => {
      const value = await get(name);
      if (!interleaved && grantKeys.includes(name) && value) {
        interleaved = true;
        expect(await store.recordGrantUse('rotating', 5_000, 60_000)).toBe(true);
      }
      return value;
    });
    const result = await store.rotate({
      issuer: consent.issuer,
      refresh: 'refresh',
      client: 'client',
      resource: consent.resource,
      access: 'next-access',
      nextRefresh: 'next-refresh',
      accessExpiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
      scopes: ['read'],
    });
    expect(interleaved).toBe(true);
    expect(result).toBe('rotated');
    const used = await store.getGrant('rotating');
    expect(used?.lastUsedAt).toBe(5_000);
  });
  test('reads a grant stored before last use was recorded as never used', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('old', consent);
    await approved(store, 'old', binding, {
      grantId: 'old',
      code: 'code-old',
      tenant: consent.tenant,
      subject: consent.subject,
      resource: consent.resource,
      scopes: consent.scopes,
    });
    for await (const [key, bytes] of storage.scan('oauth:grant:')) {
      const grant = JSON.parse(new TextDecoder().decode(bytes));
      delete grant.lastUsedAt;
      await storage.put(key, new TextEncoder().encode(JSON.stringify(grant)));
    }
    const stored = await store.getGrant('old');
    expect(stored?.lastUsedAt).toBeNull();
    const identity = { issuer: consent.issuer, tenant: consent.tenant, subject: consent.subject };
    const listed = await store.listGrants(identity);
    expect(listed[0]?.lastUsedAt).toBeNull();
    expect(await store.recordGrantUse('old', 1_000, 60_000)).toBe(true);
    expect(await store.recordGrantUse('old', 1_030, 60_000)).toBe(false);
    const updated = await store.getGrant('old');
    expect(updated?.lastUsedAt).toBe(1_000);
  });
  test('a use racing revocation never writes a last-use record after the grant is revoked', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('racing', consent);
    await approved(store, 'racing', binding, {
      grantId: 'racing',
      code: 'code-racing',
      tenant: consent.tenant,
      subject: consent.subject,
      resource: consent.resource,
      scopes: consent.scopes,
    });
    const useKeys: string[] = [];
    const get = storage.get.bind(storage);
    let revoked = false;
    spyOn(storage, 'get').mockImplementation(async (name: string) => {
      const value = await get(name);
      if (!revoked && name.startsWith('oauth:grant-use:')) {
        useKeys.push(name);
        revoked = true;
        expect(await store.revokeGrant('racing')).toBe(true);
      }
      return value;
    });
    expect(await store.recordGrantUse('racing', 5_000, 60_000)).toBe(false);
    expect(revoked).toBe(true);
    expect(await get(useKeys[0]!)).toBeNull();
  });
  test('reads a last-use time that is not a finite number as never used', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('odd', consent);
    await approved(store, 'odd', binding, {
      grantId: 'odd',
      code: 'code-odd',
      tenant: consent.tenant,
      subject: consent.subject,
      resource: consent.resource,
      scopes: consent.scopes,
    });
    expect(await store.recordGrantUse('odd', 1_000, 60_000)).toBe(true);
    for await (const [key] of storage.scan('oauth:grant-use:')) {
      // JSON.parse reads an out-of-range literal as Infinity.
      await storage.put(key, new TextEncoder().encode('{"lastUsedAt":1e999}'));
    }
    const stored = await store.getGrant('odd');
    expect(stored?.lastUsedAt).toBeNull();
    const identity = { issuer: consent.issuer, tenant: consent.tenant, subject: consent.subject };
    const listed = await store.listGrants(identity);
    expect(listed[0]?.lastUsedAt).toBeNull();
  });
  test('lists and revokes only grants owned by the member in the active workspace', async () => {
    using storage = new MemoryStorage();
    const first = new OAuthStore(storage);
    const second = new OAuthStore(storage);
    for (const [id, tenant, subject] of [
      ['own', 'tenant', 'subject'],
      ['other-member', 'tenant', 'other'],
      ['other-workspace', 'other', 'subject'],
    ] as const) {
      await first.createConsent(id, { ...consent, tenant, subject });
      expect(
        await approved(
          first,
          id,
          { ...binding, subject },
          {
            grantId: id,
            code: `code-${id}`,
            tenant,
            subject,
            resource: consent.resource,
            scopes: consent.scopes,
          },
        ),
      ).toBe(true);
    }
    const identity = { issuer: consent.issuer, tenant: 'tenant', subject: 'subject' };
    const visible = await second.listGrants(identity);
    expect(visible.map((grant) => grant.grantId)).toEqual(['own']);
    expect(await second.revokeOwnedGrant('other-member', identity)).toBe(false);
    expect(await second.revokeOwnedGrant('missing', identity)).toBe(false);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originalGet = storage.get.bind(storage);
    const delayed = spyOn(storage, 'get').mockImplementation(async (key) => {
      await pending;
      return originalGet(key);
    });
    const mutableIdentity = { ...identity };
    const foreign = second.revokeOwnedGrant('other-member', mutableIdentity);
    mutableIdentity.subject = 'other';
    release();
    expect(await foreign).toBe(false);
    delayed.mockRestore();
    expect(await second.revokeOwnedGrant('own', identity)).toBe(true);
    expect(await second.revokeOwnedGrant('own', identity)).toBe(true);
    expect(await first.listGrants(identity)).toEqual([]);
    const otherGrant = await first.getGrant('other-member');
    expect(otherGrant?.active).toBe(true);
  });

  test('approval and denial have one winner without partial grant or code records', async () => {
    using storage = new MemoryStorage();
    const first = new OAuthStore(storage);
    const second = new OAuthStore(storage);
    await first.createConsent('consent', consent);
    const approval = {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    };
    const results = await Promise.all([
      first.approveConsent('consent', binding, approval),
      second.denyConsent('consent', binding),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await first.getGrant('grant')).toEqual(
      results[0] ? expect.objectContaining({ subject: 'subject' }) : null,
    );
    expect(await first.getCode('code')).toEqual(
      results[0] ? expect.objectContaining({ grantId: 'grant' }) : null,
    );
  });

  test('a browser approval writes an inactive grant, which only activation turns on', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('consent', consent);
    await store.approveConsent('consent', binding, {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    });
    expect(await store.getGrant('grant')).toEqual(expect.objectContaining({ active: false }));
    expect(await store.activateGrant('grant')).toBe(true);
    expect(await store.getGrant('grant')).toEqual(expect.objectContaining({ active: true }));
  });

  test('a wrong binding does not consume the consent', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('consent', consent);
    expect(await store.denyConsent('consent', { ...binding, csrf: 'wrong' })).toBe(false);
    expect(await store.denyConsent('consent', binding)).toBe(true);
  });

  test('another issuer cannot consume consent or exchange its code', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('consent', consent);
    expect(await store.denyConsent('consent', { ...binding, issuer: 'https://other.test' })).toBe(
      false,
    );
    expect(
      await approved(store, 'consent', binding, {
        grantId: 'grant',
        code: 'code',
        tenant: 'tenant',
        subject: 'subject',
        resource: 'https://resource.test',
        scopes: ['read'],
      }),
    ).toBe(true);
    const exchange = {
      issuer: 'https://issuer.test',
      code: 'code',
      client: 'client',
      redirect: consent.redirect,
      resource: 'https://resource.test',
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
    };
    expect(await store.exchange({ ...exchange, issuer: 'https://other.test' })).toBe(false);
    expect(await store.exchange(exchange)).toBe(true);
    const rotation = {
      issuer: 'https://other.test',
      refresh: 'refresh',
      client: 'client',
      resource: 'https://resource.test',
      access: 'next-access',
      nextRefresh: 'next-refresh',
      accessExpiresAt: exchange.accessExpiresAt,
      refreshExpiresAt: exchange.refreshExpiresAt,
      scopes: ['read'],
    };
    expect(await store.rotate(rotation)).toBe('invalid');
    await store.revokeToken('refresh', 'https://other.test', 'client');
    expect(await store.getAccess('access')).not.toBeNull();
  });

  test('a collision leaves consent available and creates no grant', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    const approval = {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    };
    await store.createConsent('first', consent);
    expect(await approved(store, 'first', binding, approval)).toBe(true);
    await store.createConsent('second', consent);
    expect(await approved(store, 'second', binding, { ...approval, grantId: 'other' })).toBe(false);
    expect(await store.getGrant('other')).toBeNull();
    expect(await store.denyConsent('second', binding)).toBe(true);
  });

  test('exchange consumes a code once and preserves authority', async () => {
    using storage = new MemoryStorage();
    const first = new OAuthStore(storage);
    const second = new OAuthStore(storage);
    await first.createConsent('consent', consent);
    await approved(first, 'consent', binding, {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    });
    const input = {
      code: 'code',
      issuer: 'https://issuer.test',
      client: 'client',
      redirect: 'https://client.test/callback',
      resource: 'https://resource.test',
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
    };
    expect(await first.exchange({ ...input, verifier: 'b'.repeat(43) })).toBe(false);
    const results = await Promise.all([
      first.exchange(input),
      second.exchange({ ...input, access: 'other-access', refresh: 'other-refresh' }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0] ? 'access' : 'other-access';
    expect(await second.getAccess(winner)).toEqual(
      expect.objectContaining({
        tenant: 'tenant',
        subject: 'subject',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: 'https://resource.test',
        scopes: ['read'],
      }),
    );
    expect(await first.exchange(input)).toBe(false);
  });

  test('an issuance collision leaves the code reusable without partial credentials', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    const expiry = Date.now() + 60_000;
    for (const name of ['first', 'second']) {
      await store.createConsent(name, consent);
      await approved(store, name, binding, {
        grantId: name,
        code: `code-${name}`,
        tenant: 'tenant',
        subject: 'subject',
        resource: 'https://resource.test',
        scopes: ['read'],
      });
    }
    const input = {
      issuer: 'https://issuer.test',
      client: 'client',
      redirect: consent.redirect,
      resource: 'https://resource.test',
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: expiry,
      refreshExpiresAt: expiry,
    };
    expect(await store.exchange({ ...input, code: 'code-first' })).toBe(true);
    expect(await store.exchange({ ...input, code: 'code-second', refresh: 'other-refresh' })).toBe(
      false,
    );
    expect(
      await store.exchange({
        ...input,
        code: 'code-second',
        access: 'other-access',
        refresh: 'other-refresh',
      }),
    ).toBe(true);
  });

  test('authenticated refresh replay revokes the grant, but a wrong binding cannot', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    await store.createConsent('consent', consent);
    await approved(store, 'consent', binding, {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    });
    const expiresAt = Date.now() + 60_000;
    await store.exchange({
      code: 'code',
      issuer: 'https://issuer.test',
      client: 'client',
      redirect: 'https://client.test/callback',
      resource: 'https://resource.test',
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: expiresAt,
      refreshExpiresAt: expiresAt,
    });
    const rotation = {
      refresh: 'refresh',
      issuer: 'https://issuer.test',
      client: 'client',
      resource: 'https://resource.test',
      access: 'new-access',
      nextRefresh: 'new-refresh',
      accessExpiresAt: expiresAt,
      refreshExpiresAt: expiresAt,
      scopes: ['read'],
    };
    const revoked: string[] = [];
    const record = (grantId: string) => revoked.push(grantId);
    expect(await store.rotate(rotation, record)).toBe('rotated');
    expect(await store.getAccess('access')).toBeNull();
    expect(await store.rotate({ ...rotation, client: 'other' }, record)).toBe('invalid');
    expect(await store.rotate({ ...rotation, resource: 'https://other.test' }, record)).toBe(
      'invalid',
    );
    expect(await store.getAccess('new-access')).toEqual(
      expect.objectContaining({
        subject: 'subject',
        tenant: 'tenant',
        client: 'client',
        resource: 'https://resource.test',
        scopes: ['read'],
      }),
    );
    expect(revoked).toEqual([]);
    // The revoking write lands and reports failure, and reading back shows it.
    const write = storage.conditionalBatch.bind(storage);
    spyOn(storage, 'conditionalBatch').mockImplementationOnce(async (...batch) => {
      await write(...batch);
      throw new Error('lost reply');
    });
    expect(await store.rotate(rotation, record)).toBe('replay_revoked');
    expect(await store.getAccess('new-access')).toBeNull();
    expect(await store.rotate(rotation, record)).toBe('invalid');
    expect(revoked).toEqual(['grant']);
  });

  test('a retained spent refresh token revokes its family after its own expiry', async () => {
    using storage = new MemoryStorage();
    const time = spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const store = new OAuthStore(storage);
      await store.createConsent('consent', consent);
      await approved(store, 'consent', binding, {
        grantId: 'grant',
        code: 'code',
        tenant: 'tenant',
        subject: 'subject',
        resource: 'https://resource.test',
        scopes: ['read'],
      });
      await store.exchange({
        code: 'code',
        issuer: 'https://issuer.test',
        client: 'client',
        redirect: consent.redirect,
        resource: 'https://resource.test',
        verifier,
        access: 'access',
        refresh: 'refresh',
        accessExpiresAt: 2_000,
        refreshExpiresAt: 2_000,
      });
      const rotation = {
        refresh: 'refresh',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: 'https://resource.test',
        access: 'replacement',
        nextRefresh: 'next',
        accessExpiresAt: 4_000,
        refreshExpiresAt: 4_000,
        scopes: ['read'],
      };
      expect(await store.rotate(rotation)).toBe('rotated');
      time.mockReturnValue(3_000);
      expect(await store.rotate(rotation)).toBe('replay_revoked');
      expect(await store.getAccess('replacement')).toBeNull();
    } finally {
      time.mockRestore();
    }
  });

  test('refresh survives access expiry and rejects an expired unspent refresh', async () => {
    using storage = new MemoryStorage();
    const time = spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const store = new OAuthStore(storage);
      for (const name of ['valid', 'expired']) {
        await store.createConsent(name, consent);
        expect(
          await approved(store, name, binding, {
            grantId: name,
            code: `code-${name}`,
            tenant: 'tenant',
            subject: 'subject',
            resource: 'https://resource.test',
            scopes: ['read'],
          }),
        ).toBe(true);
        expect(
          await store.exchange({
            issuer: 'https://issuer.test',
            code: `code-${name}`,
            client: 'client',
            redirect: consent.redirect,
            resource: 'https://resource.test',
            verifier,
            access: `access-${name}`,
            refresh: `refresh-${name}`,
            accessExpiresAt: 2_000,
            refreshExpiresAt: name === 'valid' ? 4_000 : 2_000,
          }),
        ).toBe(true);
      }
      time.mockReturnValue(3_000);
      expect(await store.getAccess('access-valid')).toBeNull();
      const rotation = {
        issuer: 'https://issuer.test',
        client: 'client',
        resource: 'https://resource.test',
        access: 'new-access',
        nextRefresh: 'new-refresh',
        accessExpiresAt: 4_000,
        refreshExpiresAt: 6_000,
        scopes: ['read'],
      };
      expect(await store.rotate({ ...rotation, refresh: 'refresh-valid' })).toBe('rotated');
      expect(await store.getAccess('new-access')).not.toBeNull();
      expect(
        await store.rotate({
          ...rotation,
          access: 'expired-access',
          nextRefresh: 'expired-next',
          refresh: 'refresh-expired',
        }),
      ).toBe('invalid');
    } finally {
      time.mockRestore();
    }
  });

  test('revocation fences issuance and does not revoke an independent grant', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    const expiresAt = Date.now() + 60_000;
    for (const name of ['one', 'two']) {
      await store.createConsent(name, consent);
      await approved(store, name, binding, {
        grantId: name,
        code: `code-${name}`,
        tenant: 'tenant',
        subject: 'subject',
        resource: 'https://resource.test',
        scopes: ['read'],
      });
    }
    await store.revokeGrant('one');
    const issue = (name: string) =>
      store.exchange({
        code: `code-${name}`,
        issuer: 'https://issuer.test',
        client: 'client',
        redirect: 'https://client.test/callback',
        resource: 'https://resource.test',
        verifier,
        access: `access-${name}`,
        refresh: `refresh-${name}`,
        accessExpiresAt: expiresAt,
        refreshExpiresAt: expiresAt,
      });
    expect(await issue('one')).toBe(false);
    expect(await issue('two')).toBe(true);
    expect(await store.getAccess('access-two')).not.toBeNull();
  });

  test('revoke racing exchange leaves no usable credential', async () => {
    using storage = new MemoryStorage();
    const first = new OAuthStore(storage);
    const second = new OAuthStore(storage);
    await first.createConsent('race', consent);
    await approved(first, 'race', binding, {
      grantId: 'grant',
      code: 'code',
      tenant: 'tenant',
      subject: 'subject',
      resource: 'https://resource.test',
      scopes: ['read'],
    });
    await Promise.all([
      first.exchange({
        code: 'code',
        issuer: 'https://issuer.test',
        client: 'client',
        redirect: consent.redirect,
        resource: 'https://resource.test',
        verifier,
        access: 'access',
        refresh: 'refresh',
        accessExpiresAt: Date.now() + 60_000,
        refreshExpiresAt: Date.now() + 60_000,
      }),
      second.revokeGrant('grant'),
    ]);
    expect(await first.getAccess('access')).toBeNull();
    expect(
      await first.rotate({
        refresh: 'refresh',
        issuer: 'https://issuer.test',
        client: 'client',
        resource: 'https://resource.test',
        access: 'later',
        nextRefresh: 'later-refresh',
        accessExpiresAt: Date.now() + 60_000,
        refreshExpiresAt: Date.now() + 60_000,
        scopes: ['read'],
      }),
    ).toBe('invalid');
  });
});

describe('OAuthStore device codes', () => {
  const server = { issuer: 'https://issuer.test', resource: 'https://resource.test' };
  const requested = {
    ...server,
    client: 'client',
    scopes: ['read', 'write'],
    defaulted: false,
    harness: null,
    host: null,
    expiresAt: 10_000,
    interval: 5,
  };
  const approval = {
    ...server,
    grantId: 'grant',
    subject: 'subject',
    tenant: 'tenant',
    scopes: ['read', 'write'],
  };
  const exchange = () => ({
    ...server,
    deviceCode: 'device',
    client: 'client',
    access: 'access',
    refresh: 'refresh' as string | null,
    accessExpiresAt: Date.now() + 60_000,
    refreshExpiresAt: Date.now() + 60_000,
  });
  const keys = async (storage: MemoryStorage) => {
    const found: string[] = [];
    for await (const [name] of storage.scan('')) found.push(name);
    return found;
  };
  const issued = async (record = requested) => {
    const storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    expect(await store.createDeviceCode('device', 'BCDF-GHJK', record)).toBe(true);
    return { storage, store };
  };

  test('stores both codes only as hashes under their own key kinds', async () => {
    const { storage, store } = await issued();
    const names = await keys(storage);
    expect(names.map((name) => name.replace(/[0-9a-f]{64}$/, '')).toSorted()).toEqual([
      'oauth:device:',
      'oauth:user-code:',
    ]);
    for await (const [, value] of storage.scan(''))
      for (const secret of ['"device"', 'BCDF'])
        expect(new TextDecoder().decode(value)).not.toContain(secret);
    expect(await store.getDeviceCode('device')).toEqual(
      expect.objectContaining({ ...requested, status: 'pending', polledAt: null, grantId: null }),
    );
    expect(await store.getDeviceCode('other')).toBeNull();
  });

  test.each(['BCDF-GHJK', 'bcdfghjk', ' bcdf ghjk ', 'B-C-D-F-G-H-J-K'])(
    'finds a code by the user code typed as %p',
    async (typed) => {
      const { store } = await issued();
      expect(await store.getDeviceCodeByUserCode(typed)).toEqual(
        await store.getDeviceCode('device'),
      );
    },
  );

  test.each(['', ' - ', 'BCDF-GHJ', 'BCDF_GHJK', 'BCDF\tGHJK', 'BCDF-GHJK'])(
    'finds nothing for %p',
    async (typed) => {
      const { store } = await issued();
      expect(await store.getDeviceCodeByUserCode(typed)).toBeNull();
    },
  );

  test.each([
    ['the device code', 'device', 'LMNP-QRST'],
    ['the user code', 'second', 'bcdfghjk'],
  ])('writes nothing when %s collides', async (_label, deviceCode, userCode) => {
    const { storage, store } = await issued();
    const before = await keys(storage);
    expect(await store.createDeviceCode(deviceCode, userCode, requested)).toBe(false);
    expect(await keys(storage)).toEqual(before);
  });

  test('records polls and lengthens the interval for an early one', async () => {
    const { store } = await issued();
    expect(await store.recordDevicePoll('device', 100)).toBe('pending');
    expect(await store.recordDevicePoll('device', 5_100)).toBe('pending');
    expect(await store.recordDevicePoll('device', 5_101)).toBe('slow_down');
    expect(await store.getDeviceCode('device')).toEqual(
      expect.objectContaining({ interval: 10, polledAt: 5_101 }),
    );
    expect(await store.recordDevicePoll('device', 10_000)).toBe('changed');
    expect(await store.recordDevicePoll('unknown', 100)).toBe('changed');
    expect(await store.denyDeviceCode('BCDF-GHJK', server, 200)).toBe(true);
    expect(await store.recordDevicePoll('device', 9_000)).toBe('changed');
  });

  test.each([
    ['a scope the request did not name', { scopes: ['read', 'admin'] }, 100],
    ['fewer scopes than an explicit request', { scopes: ['read'] }, 100],
    ['no scopes', { scopes: [] }, 100],
    ['another issuer', { issuer: 'https://other.test' }, 100],
    ['another resource', { resource: 'https://other.test' }, 100],
    ['an expired code', {}, 10_000],
  ])('refuses an approval with %s', async (_label, change, now) => {
    const { store } = await issued();
    expect(await store.approveDeviceCode('BCDF-GHJK', { ...approval, ...change }, now)).toBe(false);
    expect(await store.getGrant('grant')).toBeNull();
    expect((await store.getDeviceCode('device'))!.status).toBe('pending');
  });

  test('grants a defaulted request a subset of its scopes', async () => {
    const { store } = await issued({ ...requested, defaulted: true });
    expect(await approvedDevice(store, 'BCDF-GHJK', { ...approval, scopes: ['read'] }, 100)).toBe(
      true,
    );
    expect(await store.getGrant('grant')).toEqual(
      expect.objectContaining({
        client: 'client',
        scopes: ['read'],
        approvedAt: 100,
        active: true,
      }),
    );
  });

  test('activates only the grant the pending code names', async () => {
    const { store } = await issued();
    await store.createDeviceCode('second', 'LMNP-QRST', requested);
    await store.approveDeviceCode('LMNP-QRST', { ...approval, grantId: 'other' }, 100);
    await store.approveDeviceCode('BCDF-GHJK', approval, 100);
    expect(await store.activateDeviceApproval('BCDF-GHJK', 'other', approval, 100)).toBe(false);
    expect(await store.getGrant('other')).toEqual(expect.objectContaining({ active: false }));
    expect((await store.getDeviceCode('device'))!.status).toBe('pending');
  });

  test('leaves the code pending when the grant identifier collides', async () => {
    const { store } = await issued();
    await store.createDeviceCode('second', 'LMNP-QRST', requested);
    expect(await store.approveDeviceCode('BCDF-GHJK', approval, 100)).toBe(true);
    expect(await store.approveDeviceCode('LMNP-QRST', approval, 100)).toBe(false);
    expect((await store.getDeviceCode('second'))!.status).toBe('pending');
  });

  test.each([
    ['another client', { client: 'other' }, 100],
    ['another issuer', { issuer: 'https://other.test' }, 100],
    ['another resource', { resource: 'https://other.test' }, 100],
    ['an expired code', {}, 10_000],
    ['an access lifetime already over', { accessExpiresAt: 1 }, 100],
    ['a refresh lifetime already over', { refreshExpiresAt: 1 }, 100],
  ])('refuses an exchange with %s and keeps the code', async (_label, change, now) => {
    const { store } = await issued();
    await approvedDevice(store, 'BCDF-GHJK', approval, 100);
    expect(await store.exchangeDeviceCode({ ...exchange(), ...change }, now)).toBe(false);
    expect(await store.getAccess('access')).toBeNull();
    expect(await store.getDeviceCode('device')).not.toBeNull();
  });

  test('exchanges an approved code once, deleting both codes', async () => {
    const { storage, store } = await issued();
    expect(await store.exchangeDeviceCode(exchange(), 100)).toBe(false);
    await approvedDevice(store, 'BCDF-GHJK', approval, 100);
    const results = await Promise.all([
      store.exchangeDeviceCode(exchange(), 200),
      store.exchangeDeviceCode({ ...exchange(), access: 'second', refresh: 'second-refresh' }, 200),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const remaining = await keys(storage);
    expect(remaining.filter((name) => name.startsWith('oauth:access:'))).toHaveLength(1);
    expect(remaining.filter((name) => name.startsWith('oauth:refresh:'))).toHaveLength(1);
    expect(remaining.some((name) => name.startsWith('oauth:device:'))).toBe(false);
    expect(remaining.some((name) => name.startsWith('oauth:user-code:'))).toBe(false);
  });

  test('keeps the code when a token key collides', async () => {
    const { store } = await issued();
    await store.createDeviceCode('second', 'LMNP-QRST', requested);
    await approvedDevice(store, 'BCDF-GHJK', approval, 100);
    await approvedDevice(store, 'LMNP-QRST', { ...approval, grantId: 'second' }, 100);
    expect(await store.exchangeDeviceCode(exchange(), 200)).toBe(true);
    expect(
      await store.exchangeDeviceCode({ ...exchange(), deviceCode: 'second', refresh: null }, 200),
    ).toBe(false);
    expect(await store.getDeviceCode('second')).not.toBeNull();
  });
});
