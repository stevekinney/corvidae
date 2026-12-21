import { generateEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { describe, expect, test } from 'bun:test';

import {
  credentialSecretName,
  legacySecretName,
  MAXIMUM_RECORD_CHARACTERS,
  openLegacyRecord,
  openRecord,
  parseCredentialKey,
  parseRecord,
  sealRecord,
  type CredentialBinding,
} from './credential-store-format.ts';
import { OLD_FIXTURE, oldFixtureKeys } from './credential-store.test-support.ts';

const binding: CredentialBinding = {
  ownerId: 'owner-1',
  workspaceId: 'workspace-1',
  provider: 'provider-1',
  connectionId: 'connection-1',
};

describe('key derivation (persisted)', () => {
  test('the secret name of a binding is pinned', () => {
    // A change here moves every stored credential to a new name: it is a one-way door.
    expect(credentialSecretName(binding)).toBe(
      `sealed-credential-${sha256HexSync(
        '["sealed-credential.v2","owner-1","workspace-1","provider-1","connection-1"]',
      )}`,
    );
    expect(credentialSecretName(binding)).toMatch(/^sealed-credential-[0-9a-f]{64}$/);
  });

  test('every field changes the name, and a field cannot slide into its neighbour', () => {
    const names = new Set([
      credentialSecretName(binding),
      credentialSecretName({ ...binding, ownerId: 'owner-2' }),
      credentialSecretName({ ...binding, workspaceId: 'workspace-2' }),
      credentialSecretName({ ...binding, provider: 'provider-2' }),
      credentialSecretName({ ...binding, connectionId: 'connection-2' }),
      credentialSecretName({ ...binding, ownerId: 'owner-1:workspace-1', workspaceId: 'x' }),
    ]);
    expect(names.size).toBe(6);
  });

  test('the legacy name is the sha256 of the store key under its prefix', () => {
    expect(legacySecretName(OLD_FIXTURE.legacyKey)).toBe(OLD_FIXTURE.secretName);
  });

  test('a connection key parses as the outbound package writes it, and nothing else does', () => {
    const key = ['outbound-credentials', 'o:1', 'w', 'p/q', 'c d']
      .map(encodeURIComponent)
      .join(':');
    expect(parseCredentialKey(key)).toEqual({
      ownerId: 'o:1',
      workspaceId: 'w',
      provider: 'p/q',
      connectionId: 'c d',
    });
    for (const bad of [
      '',
      'outbound-credentials',
      'outbound-credentials:a:b:c',
      'outbound-credentials:a:b:c:d:e',
      'outbound-credentials::b:c:d',
      'other:a:b:c:d',
      'outbound-credentials:a:b:c:%',
      'outbound-credentials:a:b:c:%41',
      'outbound-credentials:a:b:c:d e',
      undefined,
      42,
      {},
    ])
      expect(parseCredentialKey(bad), JSON.stringify(bad) ?? 'undefined').toBeUndefined();
  });
});

describe('the version 2 record', () => {
  test('seals a value that opens only for its own binding, under its own key', async () => {
    const keys = { current: await generateEncryptionKey() };
    const text = await sealRecord(binding, '{"token":"sentinel-record-token"}', keys);

    expect(text).not.toContain('sentinel-record-token');
    const record = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(record)).toEqual(['format', 'version', 'binding', 'sealed']);
    expect(record['format']).toBe('sealed-credential');
    expect(record['version']).toBe(2);
    expect(record['binding']).toEqual(binding);
    expect(await openRecord(text, binding, keys)).toEqual({
      value: { token: 'sentinel-record-token' },
    });
    for (const mine of [
      { ...binding, ownerId: 'owner-2' },
      { ...binding, workspaceId: 'workspace-2' },
      { ...binding, provider: 'provider-2' },
      { ...binding, connectionId: 'connection-2' },
    ])
      expect(await openRecord(text, mine, keys)).toBeUndefined();
    expect(
      await openRecord(text, binding, { current: await generateEncryptionKey() }),
    ).toBeUndefined();
  });

  test('a retired key opens what it sealed, and only when the host still holds it', async () => {
    const retired = await generateEncryptionKey();
    const current = await generateEncryptionKey();
    const text = await sealRecord(binding, '1', { current: retired });

    expect(
      await openRecord(text, binding, {
        current,
        retired: async (id) => (id === retired.keyId ? retired : undefined),
      }),
    ).toEqual({ value: 1 });
    expect(await openRecord(text, binding, { current, retired: () => undefined })).toBeUndefined();
    expect(await openRecord(text, binding, { current })).toBeUndefined();
  });

  test('an outer binding swapped to another owner with the same sealed value is contradictory', async () => {
    const keys = { current: await generateEncryptionKey() };
    const other = { ...binding, ownerId: 'owner-2' };
    const text = await sealRecord(binding, '{"token":"a"}', keys);
    const record = JSON.parse(text) as { binding: CredentialBinding };
    // The outer record claims owner 2; only the sealed plaintext still says owner 1.
    const forged = JSON.stringify({ ...record, binding: other });

    expect(parseRecord(forged, other).ok).toBe(true);
    expect(await openRecord(forged, other, keys)).toBeUndefined();
  });

  const malformed: Record<string, (text: string, record: Record<string, unknown>) => string> = {
    'not json': () => 'not json',
    truncated: (text) => text.slice(0, text.length - 9),
    empty: () => '',
    array: () => '[]',
    null: () => 'null',
    'a primitive': () => '"text"',
    'a missing format': (_text, record) => JSON.stringify({ ...record, format: undefined }),
    'another format': (_text, record) => JSON.stringify({ ...record, format: 'other' }),
    'an extra property': (_text, record) => JSON.stringify({ ...record, extra: true }),
    'a missing property': (_text, record) => JSON.stringify({ ...record, sealed: undefined }),
    'a binding with an extra field': (_text, record) =>
      JSON.stringify({ ...record, binding: { ...(record['binding'] as object), extra: 'x' } }),
    'a binding with an empty field': (_text, record) =>
      JSON.stringify({ ...record, binding: { ...(record['binding'] as object), provider: '' } }),
    'a sealed value with an extra field': (_text, record) =>
      JSON.stringify({ ...record, sealed: { ...(record['sealed'] as object), extra: 'x' } }),
    'a sealed value of version 2': (_text, record) =>
      JSON.stringify({ ...record, sealed: { ...(record['sealed'] as object), version: 2 } }),
    'a version that is text': (_text, record) => JSON.stringify({ ...record, version: '2' }),
  };
  for (const [name, mutate] of Object.entries(malformed)) {
    test(`rejects ${name}`, async () => {
      const keys = { current: await generateEncryptionKey() };
      const text = await sealRecord(binding, '{"token":"x"}', keys);
      const record = JSON.parse(text) as Record<string, unknown>;
      const changed = mutate(text, record);

      expect(changed).not.toBe(text);
      expect(parseRecord(changed, binding)).toEqual({ ok: false, reason: 'malformed' });
      expect(await openRecord(changed, binding, keys)).toBeUndefined();
    });
  }

  test('a version other than 2 under this format is unsupported, whatever else it holds', async () => {
    const keys = { current: await generateEncryptionKey() };
    const record = JSON.parse(await sealRecord(binding, '1', keys)) as Record<string, unknown>;
    for (const version of [1, 3, 99, 2.5, -1, 0])
      expect(parseRecord(JSON.stringify({ ...record, version }), binding)).toEqual({
        ok: false,
        reason: 'unsupported-version',
      });
    expect(
      parseRecord(JSON.stringify({ format: 'sealed-credential', version: 3, future: {} }), binding),
    ).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
  });

  test('a __proto__ key in the text is an extra own property, never a prototype', async () => {
    const keys = { current: await generateEncryptionKey() };
    const text = await sealRecord(binding, '{"token":"x"}', keys);
    const polluted = text.replace(
      '{"format"',
      '{"__proto__":{"format":"sealed-credential"},"format"',
    );

    expect(polluted).not.toBe(text);
    expect(parseRecord(polluted, binding)).toEqual({ ok: false, reason: 'malformed' });
    expect(await openRecord(polluted, binding, keys)).toBeUndefined();
  });

  test('text over the size cap is malformed before it is parsed', async () => {
    const keys = { current: await generateEncryptionKey() };
    const text = await sealRecord(binding, '{"token":"x"}', keys);
    // Padding after the closing brace: valid JSON up to the cap, so only the cap can refuse it.
    const padded = `${text}${' '.repeat(MAXIMUM_RECORD_CHARACTERS)}`;

    expect(parseRecord(text, binding).ok).toBe(true);
    expect(parseRecord(padded, binding)).toEqual({ ok: false, reason: 'malformed' });
    expect(await openRecord(padded, binding, keys)).toBeUndefined();
    const legacyKeys = await oldFixtureKeys();
    const legacyPadded = `${OLD_FIXTURE.text}${' '.repeat(MAXIMUM_RECORD_CHARACTERS)}`;
    expect(
      await openLegacyRecord(OLD_FIXTURE.text, OLD_FIXTURE.legacyKey, legacyKeys),
    ).toBeDefined();
    expect(await openLegacyRecord(legacyPadded, OLD_FIXTURE.legacyKey, legacyKeys)).toBeUndefined();
  });

  test('a plaintext that is not the exact envelope is unreadable', async () => {
    const keys = { current: await generateEncryptionKey() };
    // Seal text that parses but is not `{ version, binding, value }`, by sealing it directly.
    const { encrypt } = await import('@lostgradient/cryptography');
    const outer = JSON.parse(await sealRecord(binding, '1', keys)) as Record<string, unknown>;
    for (const plaintext of [
      JSON.stringify({ version: 2, binding, value: 1, extra: true }),
      JSON.stringify({ version: 2, binding }),
      JSON.stringify({ version: 3, binding, value: 1 }),
      JSON.stringify({ version: 2, binding: { ...binding, ownerId: 'owner-2' }, value: 1 }),
      '[]',
      'not json',
    ]) {
      const sealed = await encrypt(plaintext, keys.current);
      const text = JSON.stringify({ ...outer, sealed });
      expect(await openRecord(text, binding, keys), plaintext).toBeUndefined();
    }
  });
});

describe('the legacy record', () => {
  test('opens the old fixture under its key, naming its own store key', async () => {
    const keys = await oldFixtureKeys();

    expect(sha256HexSync(OLD_FIXTURE.text)).toBe(OLD_FIXTURE.revision);
    expect(await openLegacyRecord(OLD_FIXTURE.text, OLD_FIXTURE.legacyKey, keys)).toEqual({
      value: OLD_FIXTURE.value,
    });
    expect(await openLegacyRecord(OLD_FIXTURE.text, 'another-key', keys)).toBeUndefined();
    expect(
      await openLegacyRecord(OLD_FIXTURE.text, OLD_FIXTURE.legacyKey, {
        current: await generateEncryptionKey(),
      }),
    ).toBeUndefined();
  });

  const damaged: Record<string, (record: Record<string, unknown>) => string> = {
    'an extra property': (record) => JSON.stringify({ ...record, owner: 'x' }),
    'another version': (record) => JSON.stringify({ ...record, version: 2 }),
    'no key': (record) => JSON.stringify({ ...record, key: undefined }),
    'a sealed value with an extra field': (record) =>
      JSON.stringify({ ...record, sealed: { ...(record['sealed'] as object), extra: 1 } }),
    'a new-format record': () => JSON.stringify({ format: 'sealed-credential', version: 2 }),
  };
  for (const [name, mutate] of Object.entries(damaged)) {
    test(`rejects ${name}`, async () => {
      const keys = await oldFixtureKeys();
      const record = JSON.parse(OLD_FIXTURE.text) as Record<string, unknown>;

      expect(await openLegacyRecord(mutate(record), OLD_FIXTURE.legacyKey, keys)).toBeUndefined();
    });
  }

  test('each key check refuses a cross-name substitution on its own', async () => {
    const { encrypt } = await import('@lostgradient/cryptography');
    const keys = await oldFixtureKeys();
    const legacyKey = OLD_FIXTURE.legacyKey;
    const value = { accessToken: 'sentinel-substituted' };
    const sealFor = (envelopeKey: string) =>
      encrypt(JSON.stringify({ key: envelopeKey, value }), keys.current);
    // The record names the right key, but its seal was made for another key's value.
    const sealedForOther = JSON.stringify({
      version: 1,
      key: legacyKey,
      sealed: await sealFor('another-key'),
    });
    // The seal is right, but the record's own key names another store key.
    const namedForOther = JSON.stringify({
      version: 1,
      key: 'another-key',
      sealed: await sealFor(legacyKey),
    });
    const consistent = JSON.stringify({
      version: 1,
      key: legacyKey,
      sealed: await sealFor(legacyKey),
    });

    expect(await openLegacyRecord(consistent, legacyKey, keys)).toEqual({ value });
    expect(await openLegacyRecord(sealedForOther, legacyKey, keys)).toBeUndefined();
    expect(await openLegacyRecord(namedForOther, legacyKey, keys)).toBeUndefined();
  });

  test('truncated text and a damaged ciphertext are unreadable, not thrown', async () => {
    const keys = await oldFixtureKeys();
    expect(
      await openLegacyRecord(OLD_FIXTURE.text.slice(0, 80), OLD_FIXTURE.legacyKey, keys),
    ).toBeUndefined();
    const flipped = OLD_FIXTURE.text.replace('Vp5L-E', 'Vp5L-F');
    expect(flipped).not.toBe(OLD_FIXTURE.text);
    expect(await openLegacyRecord(flipped, OLD_FIXTURE.legacyKey, keys)).toBeUndefined();
  });
});
