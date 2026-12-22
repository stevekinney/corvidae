import { describe, expect, test } from 'bun:test';

import {
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  ownData,
  type EnrollmentRecord,
} from './enrollment-record.ts';

const id = (value: number) => `30000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const reference = (value: number) => `worker-host/${id(value)}`;

const base = {
  version: 1,
  revision: 7,
  installationId: id(1),
  controlPlane: { origin: 'https://control.example.test', scopeId: id(2) },
  generation: 2,
  session: 3,
  discard: [reference(9)],
} as const;
const handle = { keyId: id(3), secretReference: reference(4) };
const attempt = { ...handle, attemptId: id(5), previousGeneration: 2 };

const HEAD =
  '{"version":1,"revision":7,"installationId":"30000000-0000-4000-8000-000000000001","controlPlane":{"origin":"https://control.example.test","scopeId":"30000000-0000-4000-8000-000000000002"},"generation":2,"session":3,"discard":["worker-host/30000000-0000-4000-8000-000000000009"],"binding":';
const HANDLE =
  '"keyId":"30000000-0000-4000-8000-000000000003","secretReference":"worker-host/30000000-0000-4000-8000-000000000004"';
const ATTEMPT = '"attemptId":"30000000-0000-4000-8000-000000000005"';
const PRINCIPAL = '"principalId":"30000000-0000-4000-8000-000000000006"';

/** Version 1 bytes. A change to any of them is a change to a persisted format. */
const vectors: ReadonlyArray<readonly [EnrollmentRecord['binding'], string]> = [
  [{ state: 'unpaired' }, '{"state":"unpaired"}'],
  [
    { state: 'pairing', ...attempt },
    `{"state":"pairing",${HANDLE},${ATTEMPT},"previousGeneration":2}`,
  ],
  [
    { state: 'confirmed', ...attempt, principalId: id(6) },
    `{"state":"confirmed",${HANDLE},${ATTEMPT},"previousGeneration":2,${PRINCIPAL}}`,
  ],
  [
    { state: 'active', ...handle, attemptId: id(5), principalId: id(6) },
    `{"state":"active",${HANDLE},${ATTEMPT},${PRINCIPAL}}`,
  ],
  [
    {
      state: 'active',
      ...handle,
      attemptId: id(5),
      principalId: id(6),
      staged: { keyId: id(7), secretReference: reference(8) },
    },
    `{"state":"active",${HANDLE},${ATTEMPT},${PRINCIPAL},"staged":{"keyId":"30000000-0000-4000-8000-000000000007","secretReference":"worker-host/30000000-0000-4000-8000-000000000008"}}`,
  ],
  [
    { state: 'revoked', attemptId: id(5), principalId: id(6) },
    `{"state":"revoked",${ATTEMPT},${PRINCIPAL}}`,
  ],
  [
    { state: 'unpairing', ...handle, attemptId: id(5), revokeGeneration: 2 },
    `{"state":"unpairing",${HANDLE},${ATTEMPT},"revokeGeneration":2}`,
  ],
  [
    {
      state: 'unpairing',
      ...handle,
      attemptId: id(5),
      revokeGeneration: 2,
      staged: { keyId: id(7), secretReference: reference(8) },
    },
    `{"state":"unpairing",${HANDLE},${ATTEMPT},"revokeGeneration":2,"staged":{"keyId":"30000000-0000-4000-8000-000000000007","secretReference":"worker-host/30000000-0000-4000-8000-000000000008"}}`,
  ],
];

const bytes = (text: string) => new TextEncoder().encode(text);
const active = `${HEAD}${vectors[3]![1]}}`;

describe('the version 1 enrollment record', () => {
  test.each(vectors)('encodes and reads back %o', (binding, encoded) => {
    const record: EnrollmentRecord = { ...base, discard: [...base.discard], binding };
    const text = `${HEAD}${encoded}}`;
    expect(new TextDecoder().decode(encodeEnrollmentRecord(record))).toBe(text);
    expect(decodeEnrollmentRecord(bytes(text))).toEqual({ ok: true, record });
  });

  test.each(['confirmed', 'unconfirmed'] as const)(
    'encodes and reads back an unpair whose revocation was %s',
    (unpairedRevocation) => {
      const record: EnrollmentRecord = {
        ...base,
        discard: [...base.discard],
        unpairedRevocation,
        binding: { state: 'unpaired' },
      };
      const text = `${HEAD.replace('"binding":', `"unpairedRevocation":"${unpairedRevocation}","binding":`)}{"state":"unpaired"}}`;
      expect(new TextDecoder().decode(encodeEnrollmentRecord(record))).toBe(text);
      expect(decodeEnrollmentRecord(bytes(text))).toEqual({ ok: true, record });
    },
  );

  test('writes fields in schema order, whatever order the caller used', () => {
    const { version, ...rest } = base;
    const reordered = {
      binding: { state: 'unpaired' },
      ...rest,
      discard: [...base.discard],
      version,
    } satisfies EnrollmentRecord;
    expect(new TextDecoder().decode(encodeEnrollmentRecord(reordered))).toBe(
      `${HEAD}{"state":"unpaired"}}`,
    );
  });

  test.each([
    ['an unknown key', active.replace('"session":3', '"session":3,"secret":"x"')],
    ['a repeated key', active.replace('"session":3', '"session":9,"session":3')],
    ['reordered keys', active.replace('"revision":7,', '').replace('{', '{"revision":7,')],
    ['extra whitespace', ` ${active}`],
    ['a secret instead of a reference', active.replace(reference(4), 'sk-live-secret')],
    ['an unknown state', active.replace('"active"', '"paired"')],
    ['truncated text', active.slice(0, -2)],
    ['a bare string', '"record"'],
    ['null', 'null'],
    ['an older version', active.replace('"version":1', '"version":0')],
    ['a missing version', active.replace('"version":1,', '')],
  ])('refuses %s', (_name, text) => {
    expect(decodeEnrollmentRecord(bytes(text))).toEqual({ ok: false, code: 'invalid_record' });
  });

  test('refuses bytes that are not UTF-8, even inside a string', () => {
    const corrupted = bytes(active);
    corrupted[active.indexOf('control.example')] = 0xff;
    expect(decodeEnrollmentRecord(corrupted)).toEqual({ ok: false, code: 'invalid_record' });
  });

  test('never takes a field from a prototype', () => {
    // oxlint-disable-next-line no-extend-native -- The test is a polluted prototype.
    Object.defineProperty(Object.prototype, 'principalId', { configurable: true, value: id(6) });
    try {
      const missing = active.replace(`,${PRINCIPAL}`, '');
      expect(missing).not.toContain('principalId');
      expect(decodeEnrollmentRecord(bytes(missing))).toEqual({ ok: false, code: 'invalid_record' });
    } finally {
      delete (Object.prototype as { principalId?: unknown }).principalId;
    }
  });

  test('reports a newer version apart from a broken record', () => {
    expect(decodeEnrollmentRecord(bytes('{"version":2,"anything":true}'))).toEqual({
      ok: false,
      code: 'unsupported_version',
    });
  });

  test('bounds the depth it reads, so a cyclic answer cannot overflow', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(() => ownData(cyclic)).not.toThrow();
    const loop: unknown[] = [];
    loop.push(loop);
    expect(() => ownData(loop)).not.toThrow();
  });

  test('reads own data properties only', () => {
    const inherited = Object.create({ secret: 'inherited' }) as object;
    const accessor = Object.defineProperty({}, 'value', {
      enumerable: true,
      get: () => 'from a getter',
    });
    expect(Object.keys(ownData(inherited) as object)).toEqual([]);
    const hidden = Object.defineProperty({}, 'value', { value: 'not enumerable' });
    expect(Object.keys(ownData(hidden) as object)).toEqual([]);
    expect((ownData(hidden) as { value?: unknown }).value).toBeUndefined();
    expect((ownData(accessor) as { value?: unknown }).value).toBeUndefined();
    const polluted = { ...base, discard: [], binding: Object.create({ state: 'unpaired' }) };
    expect(() => encodeEnrollmentRecord(polluted as EnrollmentRecord)).toThrow();
  });
});
