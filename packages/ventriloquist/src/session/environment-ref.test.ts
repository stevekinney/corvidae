import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';
import {
  CountingStore,
  restoreRig,
  turns,
  type RestoreRig,
} from '../websocket/environment-restore.test-support.ts';
import type { LaunchSnapshot } from '../websocket/websocket-types.ts';
import { LAUNCH, scriptedProcess } from '../websocket/websocket.test-support.ts';
import {
  CHECKPOINT_DESCRIPTOR_VERSION,
  parseCheckpointDescriptor,
} from './checkpoint-descriptor.ts';
import { MAXIMUM_ARTIFACT_REFERENCES, MAXIMUM_ARTIFACT_REFERENCE_BYTES } from './cleanup-steps.ts';
import {
  MAXIMUM_ENVIRONMENT_REF_BYTES,
  parseEnvironmentRef,
  readEnvironmentDeclarations,
} from './environment-ref.ts';
import {
  ResourceDeclarationError,
  type ResourceDeclarationErrorCode,
} from './resource-declaration.ts';
import { SESSION_ONE, closed, keyOf, recordOf, started } from './session-record.test-support.ts';
import {
  SESSION_RECORD_VERSION,
  SessionRecordError,
  parseSessionClosed,
  parseSessionRecord,
  parseSessionStarted,
} from './session-record.ts';

const CANARY = 'sk-canary-environment-3c1f';
const DIGEST = 'registry.example/team/image@sha256:' + 'a'.repeat(64);
const OTHER_DIGEST = 'registry.example/team/image@sha256:' + 'b'.repeat(64);

function launchWith(environmentRef: unknown): LaunchSnapshot {
  return { ...LAUNCH, environmentRef } as LaunchSnapshot;
}

/** Everything a refused launch must leave untouched: no process, no verifier call, no record. */
function expectNothingStarted(subject: RestoreRig): void {
  expect(subject.created).toEqual([]);
  expect(subject.verified).toEqual([]);
  expect(subject.store.begun).toEqual([]);
}

/** The refusal `action` threw, which must be a `ResourceDeclarationError`. */
function refusal(action: () => unknown): ResourceDeclarationError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ResourceDeclarationError);
    return error as ResourceDeclarationError;
  }
  throw new Error('the call did not throw');
}

describe('the environment reference on a launch and its records (AC1)', () => {
  test('the launch carries the ref to the started record and the closed record', async () => {
    const subject = restoreRig({
      launch: () => launchWith(DIGEST),
      verifyEnvironment: () => true,
    });
    const process = subject.queue(scriptedProcess());
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBeUndefined();
    expect(subject.verified).toEqual([DIGEST]);
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(record?.started.environmentRef).toBe(DIGEST);
    expect(record?.closed?.environmentRef).toBe(DIGEST);
    expect(record?.version).toBe(SESSION_RECORD_VERSION);
    expect(SESSION_RECORD_VERSION).toBe(1);
  });

  test('a launch that declares none leaves the field out of both records', async () => {
    const subject = restoreRig({ verifyEnvironment: () => true });
    const process = subject.queue(scriptedProcess());
    await subject.client().hello();
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(Object.hasOwn(record?.started ?? {}, 'environmentRef')).toBe(false);
    expect(Object.hasOwn(record?.closed ?? {}, 'environmentRef')).toBe(false);
    expect(subject.verified).toEqual([]);
  });

  test('a ref that is the text __proto__ is data, recorded as given', async () => {
    const subject = restoreRig({
      launch: () => launchWith('__proto__'),
      verifyEnvironment: () => true,
    });
    const process = subject.queue(scriptedProcess());
    await subject.client().hello();
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(record?.started.environmentRef).toBe('__proto__');
    expect(Object.getPrototypeOf(record?.started)).toBe(Object.prototype);
  });

  test('records written before the field existed still parse, and a record may carry it in both phases', () => {
    const before = recordOf(SESSION_ONE, { closed: closed() });
    expect(parseSessionRecord(JSON.parse(JSON.stringify(before)))).toEqual(before);
    const pinned = {
      ...before,
      started: started({ environmentRef: DIGEST }),
      closed: closed({ environmentRef: DIGEST }),
    };
    expect(parseSessionRecord(JSON.parse(JSON.stringify(pinned)))).toEqual(pinned);
  });

  test('a closed phase that names another environment, or one the started phase never had, is refused', async () => {
    const pinnedStart = started({ environmentRef: DIGEST });
    for (const [startedPhase, closedPhase] of [
      [pinnedStart, closed({ environmentRef: OTHER_DIGEST })],
      [pinnedStart, closed()],
      [started(), closed({ environmentRef: DIGEST })],
    ] as const) {
      const error = (() => {
        try {
          parseSessionRecord({
            version: 1,
            key: keyOf(),
            started: startedPhase,
            closed: closedPhase,
          });
        } catch (thrown) {
          return thrown as SessionRecordError;
        }
        throw new Error('the record was accepted');
      })();
      expect(error).toBeInstanceOf(SessionRecordError);
      expect(error.field).toBe('record.closed.environmentRef');
    }
    const store = new CountingStore();
    await store.begin(keyOf(), started({ environmentRef: DIGEST }));
    const failure = await rejectionOf(
      store.finish(keyOf(), closed({ environmentRef: OTHER_DIGEST })),
    );
    expect(failure).toBeInstanceOf(SessionRecordError);
  });
});

describe('refusing a malformed environment reference (AC2)', () => {
  const OVERSIZE_ASCII = 'a'.repeat(MAXIMUM_ENVIRONMENT_REF_BYTES + 1);
  // Three UTF-8 bytes each, so the string is short in characters and long in bytes.
  const OVERSIZE_MULTIBYTE = '€'.repeat(Math.ceil(MAXIMUM_ENVIRONMENT_REF_BYTES / 3) + 1);
  const MALFORMED: readonly (readonly [string, unknown])[] = [
    ['a number', 42],
    ['null', null],
    ['an object', { digest: DIGEST }],
    ['an array', [DIGEST]],
    ['a boolean', true],
    ['an empty string', ''],
    ['spaces only', '   '],
    ['whitespace only', ' \t   '],
    ['a NUL', `image\0${CANARY}`],
    ['a control character', `image\u001b[31m${CANARY}`],
    ['a delete or C1 character', `image\u007f${CANARY}`],
    ['a lone surrogate', `image\ud800${CANARY}`],
    ['oversize in bytes', OVERSIZE_ASCII],
    ['oversize in multibyte characters', OVERSIZE_MULTIBYTE],
  ];

  test('the bounds are the artifact reference bounds, edge included', () => {
    expect(MAXIMUM_ENVIRONMENT_REF_BYTES).toBe(MAXIMUM_ARTIFACT_REFERENCE_BYTES);
    const longest = 'a'.repeat(MAXIMUM_ENVIRONMENT_REF_BYTES);
    expect(parseEnvironmentRef(longest)).toBe(longest);
    expect(parseEnvironmentRef(DIGEST)).toBe(DIGEST);
  });

  test('the parser refuses each with a typed error that never names the value', () => {
    for (const [label, value] of MALFORMED) {
      const error = refusal(() => parseEnvironmentRef(value));
      expect(error.code, label).toBe('invalid-environment-ref');
      expect(error.field, label).toBe('environmentRef');
      expect(error.message, label).not.toContain(CANARY);
    }
  });

  test('a launch with any of them closes 1011 and starts, verifies and records nothing', async () => {
    for (const [label, value] of MALFORMED) {
      const subject = restoreRig({
        launch: () => launchWith(value),
        verifyEnvironment: () => true,
      });
      subject.queue(scriptedProcess());
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode, label).toBe(1011);
      expectNothingStarted(subject);
    }
  });

  test('a ref the host declares with no verifyEnvironment on the server is refused, so no record claims an unchecked environment', async () => {
    const subject = restoreRig({ launch: () => launchWith(DIGEST) });
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1011);
    expectNothingStarted(subject);
  });

  test('a ref is snapshotted: a change the host makes after validation reaches neither the verifier nor the record', async () => {
    const original = { ...LAUNCH, environmentRef: DIGEST } as { environmentRef: string };
    const subject = restoreRig({
      launch: () => original as LaunchSnapshot,
      verifyEnvironment: () => {
        // The host mutates its own object while the check is in flight.
        original.environmentRef = OTHER_DIGEST;
        return true;
      },
    });
    const process = subject.queue(scriptedProcess());
    await subject.client().hello();
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(subject.verified).toEqual([DIGEST]);
    expect(record?.started.environmentRef).toBe(DIGEST);
    expect(record?.closed?.environmentRef).toBe(DIGEST);
  });

  test('a ref that can change between check and use is refused unread: an accessor, an inherited value, a __proto__ key', async () => {
    let reads = 0;
    const accessor = { ...LAUNCH } as Record<string, unknown>;
    Object.defineProperty(accessor, 'environmentRef', {
      enumerable: true,
      get: () => (reads++ === 0 ? DIGEST : OTHER_DIGEST),
    });
    const restoreAccessor = { ...LAUNCH, environmentRef: DIGEST } as Record<string, unknown>;
    Object.defineProperty(restoreAccessor, 'restoreFrom', {
      enumerable: true,
      get: () => ({}),
    });
    const inherited = Object.assign(Object.create({ environmentRef: DIGEST }), LAUNCH) as unknown;
    const proto = JSON.parse(
      `{"mode":"pty","profile":{"executable":"/bin/sh","argumentList":[],"workingDirectory":"/","environment":{}},"dimensions":{"columns":80,"rows":24},"__proto__":{"environmentRef":"${DIGEST}"}}`,
    ) as unknown;
    for (const [label, launch] of [
      ['an accessor', accessor],
      ['an accessor on restoreFrom', restoreAccessor],
      ['an inherited value', inherited],
      ['a __proto__ key', proto],
    ] as const) {
      const subject = restoreRig({
        launch: () => launch as LaunchSnapshot,
        verifyEnvironment: () => true,
      });
      subject.queue(scriptedProcess());
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode, label).toBe(1011);
      expectNothingStarted(subject);
    }
    // The accessor was never invoked, so there was no first answer to differ from a second.
    expect(reads).toBe(0);
  });

  test('the launch reader names the field and never the value', () => {
    const accessor = { environmentRef: DIGEST };
    Object.defineProperty(accessor, 'environmentRef', { get: () => CANARY });
    const error = refusal(() => readEnvironmentDeclarations(accessor));
    expect(error.code).toBe('invalid-environment-ref');
    expect(error.field).toBe('environmentRef');
    expect(error.message).not.toContain(CANARY);
    expect(
      readEnvironmentDeclarations({ environmentRef: undefined, restoreFrom: undefined }),
    ).toEqual({});
    expect(readEnvironmentDeclarations({ environmentRef: DIGEST })).toEqual({
      environmentRef: DIGEST,
    });
  });

  test('a record whose started or closed phase holds a malformed ref, or a __proto__ key, is refused', () => {
    for (const [label, value] of MALFORMED) {
      expect(
        () => parseSessionStarted({ ...started(), environmentRef: value }),
        `started: ${label}`,
      ).toThrow(SessionRecordError);
      expect(
        () => parseSessionClosed({ ...closed(), environmentRef: value }),
        `closed: ${label}`,
      ).toThrow(SessionRecordError);
    }
    const smuggled = JSON.parse(
      '{"mode":"pty","profileId":"shell","dimensions":{"columns":80,"rows":24},"grant":"interactive","startedAt":"2026-12-11T10:00:00.000Z","__proto__":{"environmentRef":"x"}}',
    ) as unknown;
    expect(() => parseSessionStarted(smuggled)).toThrow(SessionRecordError);
  });
});

describe('the checkpoint descriptor (AC8)', () => {
  const key = keyOf(SESSION_ONE, 'user-1', 'workspace-1');
  const valid = () => ({
    version: 1 as const,
    environmentRef: DIGEST,
    key: { ...key },
    artifacts: ['artifact://state/1', 'artifact://state/2'],
  });

  test('a valid descriptor parses to a frozen copy, and survives a JSON round trip', () => {
    expect(CHECKPOINT_DESCRIPTOR_VERSION).toBe(1);
    const input = valid();
    const parsed = parseCheckpointDescriptor(input);
    expect(parsed).toEqual(valid());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.key)).toBe(true);
    expect(Object.isFrozen(parsed.artifacts)).toBe(true);
    // A change to the input afterwards reaches nothing the parser returned.
    input.artifacts.push('artifact://late');
    input.key.subject = 'someone-else';
    input.environmentRef = OTHER_DIGEST;
    expect(parsed).toEqual(valid());
    expect(parseCheckpointDescriptor(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(parseCheckpointDescriptor({ ...valid(), artifacts: [] }).artifacts).toEqual([]);
  });

  const REFUSED: readonly (readonly [string, unknown, ResourceDeclarationErrorCode])[] = [
    ['a non-object', 'checkpoint', 'invalid-checkpoint'],
    ['null', null, 'invalid-checkpoint'],
    ['an array', [], 'invalid-checkpoint'],
    ['an unknown version', { ...valid(), version: 2 }, 'invalid-checkpoint'],
    ['a version as text', { ...valid(), version: '1' }, 'invalid-checkpoint'],
    ['a missing version', { ...valid(), version: undefined }, 'invalid-checkpoint'],
    [
      'a missing ref',
      (() => {
        const { environmentRef: _removed, ...rest } = valid();
        return rest;
      })(),
      'invalid-checkpoint',
    ],
    [
      'a missing key',
      (() => {
        const { key: _removed, ...rest } = valid();
        return rest;
      })(),
      'invalid-checkpoint',
    ],
    [
      'missing artifacts',
      (() => {
        const { artifacts: _removed, ...rest } = valid();
        return rest;
      })(),
      'invalid-checkpoint',
    ],
    ['an extra field', { ...valid(), processMemory: 'abc' }, 'invalid-checkpoint'],
    [
      'a __proto__ key',
      JSON.parse(
        `{"version":1,"environmentRef":"${DIGEST}","key":${JSON.stringify(key)},"artifacts":[],"__proto__":{"admin":true}}`,
      ) as unknown,
      'invalid-checkpoint',
    ],
    [
      'an accessor',
      Object.defineProperty({ ...valid() }, 'artifacts', { enumerable: true, get: () => [] }),
      'invalid-checkpoint',
    ],
    ['a symbol key', { ...valid(), [Symbol('extra')]: 1 }, 'invalid-checkpoint'],
    ['a non-plain prototype', Object.setPrototypeOf(valid(), new Map()), 'invalid-checkpoint'],
    ['a numeric ref', { ...valid(), environmentRef: 7 }, 'invalid-environment-ref'],
    ['an empty ref', { ...valid(), environmentRef: '' }, 'invalid-environment-ref'],
    ['a whitespace ref', { ...valid(), environmentRef: '  ' }, 'invalid-environment-ref'],
    ['a NUL in the ref', { ...valid(), environmentRef: 'a\0b' }, 'invalid-environment-ref'],
    [
      'an oversize ref',
      { ...valid(), environmentRef: 'a'.repeat(MAXIMUM_ENVIRONMENT_REF_BYTES + 1) },
      'invalid-environment-ref',
    ],
    [
      'artifacts that are not an array',
      { ...valid(), artifacts: 'a' },
      'invalid-artifact-references',
    ],
    [
      'too many references',
      {
        ...valid(),
        artifacts: Array.from({ length: MAXIMUM_ARTIFACT_REFERENCES + 1 }, (_, i) => `ref-${i}`),
      },
      'invalid-artifact-references',
    ],
    ['a non-string reference', { ...valid(), artifacts: [1] }, 'invalid-artifact-references'],
    ['an empty reference', { ...valid(), artifacts: [''] }, 'invalid-artifact-references'],
    [
      'a control character in a reference',
      { ...valid(), artifacts: ['a\u0007'] },
      'invalid-artifact-references',
    ],
    [
      'an oversize reference',
      { ...valid(), artifacts: ['a'.repeat(MAXIMUM_ARTIFACT_REFERENCE_BYTES + 1)] },
      'invalid-artifact-references',
    ],
    ['a repeated reference', { ...valid(), artifacts: ['a', 'a'] }, 'invalid-artifact-references'],
  ];

  test('the bounds hold at their edge: 64 references and 1,024 bytes are accepted', () => {
    const artifacts = Array.from({ length: MAXIMUM_ARTIFACT_REFERENCES }, (_, i) => `r${i}`);
    expect(parseCheckpointDescriptor({ ...valid(), artifacts }).artifacts).toHaveLength(64);
    const longest = 'a'.repeat(MAXIMUM_ARTIFACT_REFERENCE_BYTES);
    expect(parseCheckpointDescriptor({ ...valid(), artifacts: [longest] }).artifacts).toEqual([
      longest,
    ]);
  });

  test('each malformed descriptor is refused with a typed error', () => {
    for (const [label, value, code] of REFUSED) {
      const error = refusal(() => parseCheckpointDescriptor(value));
      expect(error.code, label).toBe(code);
    }
  });

  test('a malformed key is refused with the record error naming the key field', () => {
    for (const badKey of [
      { ...key, sessionId: 'not-a-uuid' },
      { ...key, subject: '' },
      { workspaceId: 'w', subject: 's' },
      { ...key, extra: 'x' },
      'user-1',
    ]) {
      const parse = () => parseCheckpointDescriptor({ ...valid(), key: badKey });
      expect(parse).toThrow(SessionRecordError);
      try {
        parse();
      } catch (error) {
        expect((error as SessionRecordError).code).toBe('invalid-key');
      }
    }
  });

  test('a launch restoring from a malformed or unparsed descriptor closes 1011 and starts nothing', async () => {
    for (const [label, value] of REFUSED) {
      const subject = restoreRig({
        launch: () =>
          ({ ...LAUNCH, environmentRef: DIGEST, restoreFrom: value }) as unknown as LaunchSnapshot,
        verifyEnvironment: () => true,
      });
      subject.queue(scriptedProcess());
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode, label).toBe(1011);
      expectNothingStarted(subject);
    }
  });

  test('a descriptor the host built from a parsed copy is accepted by the restore path, and a mutable one is copied', async () => {
    const input = valid();
    const subject = restoreRig({
      launch: () => ({ ...LAUNCH, environmentRef: DIGEST, restoreFrom: input }),
      verifyEnvironment: () => {
        input.environmentRef = OTHER_DIGEST;
        return true;
      },
    });
    subject.queue(scriptedProcess());
    const connection = subject.client();
    await connection.hello();
    await turns();
    // The change made during the check reached neither the comparison nor the launch.
    expect(connection.closeCode).toBeUndefined();
    expect(subject.verified).toEqual([DIGEST]);
  });
});
