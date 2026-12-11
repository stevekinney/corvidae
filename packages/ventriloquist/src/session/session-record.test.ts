import { describe, expect, test } from 'bun:test';

import { ManualClock } from './fixtures/manual-clock.ts';
import { createScriptedBackend } from './fixtures/scripted-backend.ts';
import {
  SESSION_ONE,
  attestation,
  closed,
  identity,
  keyOf,
  quarantinedClose,
  recordOf,
  started,
} from './session-record.test-support.ts';
import {
  CLOSE_CAUSES,
  SESSION_RECORD_VERSION,
  SessionRecordError,
  deriveSessionFate,
  holdsQuarantine,
  parseCleanupAttestation,
  parseExecutionKey,
  parseProcessIdentity,
  parseSessionClosed,
  parseSessionRecord,
  parseSessionStarted,
  type ProcessIdentity,
  type SessionClosed,
  type SessionRecordErrorCode,
} from './session-record.ts';
import { SessionSlot } from './session-slot.ts';
import type { ProcessBackend, SessionClosedSummary } from './session-types.ts';
import { Session } from './session.ts';

const CANARY = 'sk-canary-secret-9f3a';

type Plain = Record<string, unknown>;

function refusal(parse: (value: unknown) => unknown, value: unknown): SessionRecordError {
  try {
    parse(value);
  } catch (error) {
    if (error instanceof SessionRecordError) return error;
    throw error;
  }
  throw new Error('the input was accepted');
}

/** One malformed input and the field its refusal names. */
type Case = readonly [name: string, mutate: (value: Plain) => void, field: RegExp];

function without(name: string): Case {
  return [`${name} missing`, (value) => void delete value[name], new RegExp(`${name}$`)];
}

function runMatrix(
  parse: (value: unknown) => unknown,
  valid: () => Plain,
  code: SessionRecordErrorCode,
  cases: readonly Case[],
): void {
  for (const [name, mutate, field] of cases) {
    test(`refuses ${name}`, () => {
      const input = valid();
      mutate(input);
      const error = refusal(parse, input);
      expect(error.code).toBe(code);
      expect(error.field).toMatch(field);
    });
  }
}

describe('the persisted shapes', () => {
  test('a record carries exactly the PER-3 fields and a version', () => {
    const full = parseSessionRecord({
      ...recordOf(SESSION_ONE, { closed: closed({ startFailureCode: 'spawn-failed' }) }),
      started: started({ hostIncarnation: 'incarnation-1' }),
      attested: [attestation()],
    });
    expect(full.version).toBe(SESSION_RECORD_VERSION);
    expect(Object.keys(full).toSorted()).toEqual([
      'attested',
      'closed',
      'key',
      'started',
      'version',
    ]);
    expect(Object.keys(full.key).toSorted()).toEqual(['sessionId', 'subject', 'workspaceId']);
    expect(Object.keys(full.started).toSorted()).toEqual([
      'dimensions',
      'grant',
      'hostIncarnation',
      'mode',
      'profileId',
      'startedAt',
    ]);
    expect(Object.keys(full.closed ?? {}).toSorted()).toEqual([
      'cause',
      'cleanup',
      'closedAt',
      'drain',
      'process',
      'quarantined',
      'startFailureCode',
    ]);
  });

  test('a canary in any field the schema does not name is refused, so no record can carry it', () => {
    const carriers = [
      'environment',
      'argumentList',
      'arguments',
      'ticket',
      'token',
      'output',
      'profile',
      'launch',
    ];
    for (const carrier of carriers) {
      const input = { ...recordOf(SESSION_ONE, { closed: closed() }), [carrier]: CANARY };
      expect(refusal(parseSessionRecord, input).code).toBe('invalid-record');
      for (const [parse, phase] of [
        [parseSessionStarted, started()],
        [parseSessionClosed, closed()],
      ] as const) {
        const error = refusal(parse, { ...phase, [carrier]: CANARY });
        expect(error.code).toBe('invalid-record');
        expect(error.message).not.toContain(CANARY);
      }
    }
  });

  test('a refusal names the field and never its value', () => {
    const error = refusal(parseSessionStarted, started({ profileId: `bad\u0000${CANARY}` }));
    expect(error.field).toBe('started.profileId');
    expect(error.message).not.toContain(CANARY);
  });

  test('a parsed record is a frozen copy that a later change to the input cannot reach', () => {
    const input = recordOf(SESSION_ONE, { closed: closed() });
    const parsed = parseSessionRecord(input);
    (input.key as { subject: string }).subject = 'someone-else';
    (input.started.dimensions as { columns: number }).columns = 1;
    expect(parsed.key.subject).toBe('user-1');
    expect(parsed.started.dimensions.columns).toBe(80);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.key)).toBe(true);
    expect(Object.isFrozen(parsed.started.dimensions)).toBe(true);
    expect(Object.isFrozen(parsed.closed?.drain)).toBe(true);
  });
});

describe('the malformed-input matrix', () => {
  const longText = 'a'.repeat(257);

  describe('an execution key', () => {
    runMatrix(parseExecutionKey, () => ({ ...keyOf() }), 'invalid-key', [
      without('workspaceId'),
      without('subject'),
      without('sessionId'),
      ['an extra field', (value) => void (value['tenant'] = 'x'), /key$/],
      ['an empty workspace', (value) => void (value['workspaceId'] = ''), /workspaceId$/],
      ['an empty subject', (value) => void (value['subject'] = ''), /subject$/],
      ['an oversized subject', (value) => void (value['subject'] = longText), /subject$/],
      ['an oversized workspace', (value) => void (value['workspaceId'] = longText), /workspaceId$/],
      ['a wrong-typed subject', (value) => void (value['subject'] = 7), /subject$/],
      [
        'a subject with a control character',
        (value) => void (value['subject'] = 'a\nb'),
        /subject$/,
      ],
      [
        'a subject with a lone surrogate',
        (value) => void (value['subject'] = '\ud800'),
        /subject$/,
      ],
      [
        'an uppercase session identity',
        (value) => void (value['sessionId'] = SESSION_ONE.toUpperCase()),
        /sessionId$/,
      ],
      [
        'a session identity that is no UUID',
        (value) => void (value['sessionId'] = 'session'),
        /sessionId$/,
      ],
    ]);

    test('refuses a key that is not an object', () => {
      for (const value of [null, undefined, 'key', 7, [], () => undefined]) {
        expect(refusal(parseExecutionKey, value).code).toBe('invalid-key');
      }
    });
  });

  describe('a process identity', () => {
    runMatrix(parseProcessIdentity, () => ({ ...identity() }), 'invalid-process-identity', [
      without('pid'),
      without('pidStartedAt'),
      without('processGroup'),
      without('processGroupStartedAt'),
      ['an extra field', (value) => void (value['command'] = CANARY), /processIdentity$/],
      ['a zero pid', (value) => void (value['pid'] = 0), /pid$/],
      ['a negative pid', (value) => void (value['pid'] = -1), /pid$/],
      ['a NaN pid', (value) => void (value['pid'] = Number.NaN), /pid$/],
      ['a fractional pid', (value) => void (value['pid'] = 1.5), /pid$/],
      ['a string pid', (value) => void (value['pid'] = '42'), /pid$/],
      ['an infinite group', (value) => void (value['processGroup'] = Infinity), /processGroup$/],
      ['an empty start time', (value) => void (value['pidStartedAt'] = ''), /pidStartedAt$/],
      [
        'an oversized start time',
        (value) => void (value['pidStartedAt'] = 'x'.repeat(129)),
        /pidStartedAt$/,
      ],
      [
        'a group start time of the wrong type',
        (value) => void (value['processGroupStartedAt'] = 5),
        /processGroupStartedAt$/,
      ],
    ]);
  });

  describe('the started phase', () => {
    runMatrix(
      parseSessionStarted,
      () => ({ ...started(), dimensions: { columns: 80, rows: 24 } }),
      'invalid-record',
      [
        without('mode'),
        without('profileId'),
        without('dimensions'),
        without('grant'),
        without('startedAt'),
        ['an extra field', (value) => void (value['environment'] = { SECRET: CANARY }), /started$/],
        ['an unknown mode', (value) => void (value['mode'] = 'shell'), /mode$/],
        ['a wrong-typed mode', (value) => void (value['mode'] = 1), /mode$/],
        ['an empty profile', (value) => void (value['profileId'] = ''), /profileId$/],
        ['an oversized profile', (value) => void (value['profileId'] = longText), /profileId$/],
        ['an unknown grant', (value) => void (value['grant'] = 'admin'), /grant$/],
        [
          'a NaN column count',
          (value) => void (value['dimensions'] = { columns: Number.NaN, rows: 24 }),
          /columns$/,
        ],
        [
          'a negative row count',
          (value) => void (value['dimensions'] = { columns: 80, rows: -1 }),
          /rows$/,
        ],
        [
          'a zero row count',
          (value) => void (value['dimensions'] = { columns: 80, rows: 0 }),
          /rows$/,
        ],
        [
          'an oversized column count',
          (value) => void (value['dimensions'] = { columns: 70_000, rows: 24 }),
          /columns$/,
        ],
        [
          'a fractional row count',
          (value) => void (value['dimensions'] = { columns: 80, rows: 2.5 }),
          /rows$/,
        ],
        [
          'dimensions with an extra field',
          (value) => void (value['dimensions'] = { columns: 80, rows: 24, depth: 1 }),
          /dimensions$/,
        ],
        [
          'a timestamp that is no instant',
          (value) => void (value['startedAt'] = '2026-02-31T10:00:00.000Z'),
          /startedAt$/,
        ],
        [
          'a timestamp in another spelling',
          (value) => void (value['startedAt'] = '2026-12-11T10:00:00Z'),
          /startedAt$/,
        ],
        [
          'a numeric timestamp',
          (value) => void (value['startedAt'] = 1_765_000_000_000),
          /startedAt$/,
        ],
        [
          'an empty incarnation',
          (value) => void (value['hostIncarnation'] = ''),
          /hostIncarnation$/,
        ],
        [
          'an oversized incarnation',
          (value) => void (value['hostIncarnation'] = 'x'.repeat(129)),
          /hostIncarnation$/,
        ],
      ],
    );
  });

  describe('the closed phase', () => {
    const valid = (): Plain => ({ ...closed() });
    runMatrix(parseSessionClosed, valid, 'invalid-record', [
      without('cause'),
      without('process'),
      without('cleanup'),
      without('drain'),
      without('quarantined'),
      without('closedAt'),
      ['an extra field', (value) => void (value['ticket'] = CANARY), /closed$/],
      ['an unknown cause', (value) => void (value['cause'] = 'because'), /cause$/],
      ['an unknown cleanup', (value) => void (value['cleanup'] = 'done'), /cleanup$/],
      [
        'quarantined with a complete cleanup',
        (value) => void (value['quarantined'] = true),
        /quarantined$/,
      ],
      [
        'a complete close that is not quarantined, with an unknown cleanup',
        (value) => void (value['cleanup'] = 'unknown'),
        /quarantined$/,
      ],
      ['a numeric quarantined', (value) => void (value['quarantined'] = 0), /quarantined$/],
      [
        'a process that is still starting',
        (value) => void (value['process'] = { kind: 'starting' }),
        /kind$/,
      ],
      [
        'an exited process with no exit code',
        (value) => void (value['process'] = { kind: 'exited', signal: null }),
        /process$/,
      ],
      [
        'an exited process with no signal',
        (value) => void (value['process'] = { kind: 'exited', exitCode: 0 }),
        /process$/,
      ],
      [
        'a NaN exit code',
        (value) => void (value['process'] = { kind: 'exited', exitCode: Number.NaN, signal: null }),
        /exitCode$/,
      ],
      [
        'a fractional exit code',
        (value) => void (value['process'] = { kind: 'exited', exitCode: 0.5, signal: null }),
        /exitCode$/,
      ],
      [
        'a string exit code',
        (value) => void (value['process'] = { kind: 'exited', exitCode: '0', signal: null }),
        /exitCode$/,
      ],
      [
        'a signal with a space',
        (value) => void (value['process'] = { kind: 'exited', exitCode: null, signal: 'SIG TERM' }),
        /signal$/,
      ],
      [
        'an oversized signal',
        (value) =>
          void (value['process'] = { kind: 'exited', exitCode: null, signal: 'S'.repeat(33) }),
        /signal$/,
      ],
      [
        'a failed process with no reason',
        (value) => void (value['process'] = { kind: 'failed' }),
        /reason$/,
      ],
      [
        'a failed process with a free-text reason',
        (value) => void (value['process'] = { kind: 'failed', reason: `broke ${CANARY}` }),
        /reason$/,
      ],
      [
        'a running process with an exit code',
        (value) => void (value['process'] = { kind: 'running', exitCode: 0 }),
        /exitCode$/,
      ],
      [
        'a failed process with an exit code',
        (value) =>
          void (value['process'] = { kind: 'failed', reason: 'start-rejected', exitCode: 1 }),
        /exitCode$/,
      ],
      [
        'an unknown drain state',
        (value) => void (value['drain'] = { state: 'lost', unavailableBytes: 0 }),
        /state$/,
      ],
      [
        'a NaN byte count',
        (value) => void (value['drain'] = { state: 'drained', unavailableBytes: Number.NaN }),
        /unavailableBytes$/,
      ],
      [
        'a negative byte count',
        (value) => void (value['drain'] = { state: 'truncated', unavailableBytes: -1 }),
        /unavailableBytes$/,
      ],
      [
        'an infinite byte count',
        (value) => void (value['drain'] = { state: 'truncated', unavailableBytes: Infinity }),
        /unavailableBytes$/,
      ],
      [
        'a fractional byte count',
        (value) => void (value['drain'] = { state: 'truncated', unavailableBytes: 0.5 }),
        /unavailableBytes$/,
      ],
      ['a bad closing time', (value) => void (value['closedAt'] = 'later'), /closedAt$/],
      [
        'an unknown start failure code',
        (value) => void (value['startFailureCode'] = 'oops'),
        /startFailureCode$/,
      ],
      [
        'an identity with no start time',
        (value) =>
          void (value['processIdentity'] = { pid: 1, processGroup: 1, processGroupStartedAt: 'x' }),
        /pidStartedAt$/,
      ],
      ['an identity that is empty', (value) => void (value['processIdentity'] = {}), /pid$/],
    ]);
  });

  describe('a cleanup attestation', () => {
    runMatrix(parseCleanupAttestation, () => ({ ...attestation() }), 'invalid-attestation', [
      without('sessionId'),
      without('attachmentGeneration'),
      without('processIdentity'),
      without('observedChecks'),
      without('authority'),
      without('attestedAt'),
      ['an extra field', (value) => void (value['secret'] = CANARY), /attestation$/],
      ['a session that is no UUID', (value) => void (value['sessionId'] = 'session'), /sessionId$/],
      [
        'a negative generation',
        (value) => void (value['attachmentGeneration'] = -1),
        /attachmentGeneration$/,
      ],
      [
        'a NaN generation',
        (value) => void (value['attachmentGeneration'] = Number.NaN),
        /attachmentGeneration$/,
      ],
      [
        'a fractional generation',
        (value) => void (value['attachmentGeneration'] = 1.5),
        /attachmentGeneration$/,
      ],
      [
        'an undefined generation',
        (value) => (value['attachmentGeneration'] = undefined),
        /attachmentGeneration$/,
      ],
      [
        'a process identity with no start time',
        (value) =>
          void (value['processIdentity'] = { pid: 1, processGroup: 1, processGroupStartedAt: 'x' }),
        /pidStartedAt$/,
      ],
      ['no observed checks', (value) => void (value['observedChecks'] = []), /observedChecks$/],
      [
        'too many observed checks',
        (value) => void (value['observedChecks'] = Array.from({ length: 33 }, () => 'checked')),
        /observedChecks$/,
      ],
      [
        'an empty observed check',
        (value) => void (value['observedChecks'] = ['']),
        /observedChecks\[0\]$/,
      ],
      [
        'an oversized observed check',
        (value) => void (value['observedChecks'] = ['x'.repeat(257)]),
        /observedChecks\[0\]$/,
      ],
      [
        'a wrong-typed observed check',
        (value) => void (value['observedChecks'] = [5]),
        /observedChecks\[0\]$/,
      ],
      [
        'observed checks that are not a list',
        (value) => void (value['observedChecks'] = 'checked'),
        /observedChecks$/,
      ],
      ['an empty authority', (value) => void (value['authority'] = ''), /authority$/],
      [
        'an oversized authority',
        (value) => void (value['authority'] = 'x'.repeat(257)),
        /authority$/,
      ],
      ['a bad time', (value) => void (value['attestedAt'] = 'noon'), /attestedAt$/],
    ]);

    test('accepts a null generation and a null identity, which a session that never ran has', () => {
      const parsed = parseCleanupAttestation(
        attestation({ attachmentGeneration: null, processIdentity: null }),
      );
      expect(parsed.attachmentGeneration).toBeNull();
      expect(parsed.processIdentity).toBeNull();
    });
  });

  describe('a whole record', () => {
    const valid = (): Plain => ({ ...recordOf(SESSION_ONE, { closed: closed(), attested: [] }) });
    runMatrix(parseSessionRecord, valid, 'invalid-record', [
      without('version'),
      without('key'),
      without('started'),
      ['an extra field', (value) => void (value['environment'] = { TOKEN: CANARY }), /record$/],
      ['another version', (value) => void (value['version'] = 2), /version$/],
      ['a string version', (value) => void (value['version'] = '1'), /version$/],
      [
        'a key with a missing part',
        (value) => void (value['key'] = { subject: 'user-1', sessionId: SESSION_ONE }),
        /workspaceId$/,
      ],
      [
        'an attestation that names another session',
        (value) =>
          void (value['attested'] = [
            attestation({ sessionId: '6d9d9a52-3a1e-4f67-8f7b-0c0f2f0c5e11' }),
          ]),
        /sessionId$/,
      ],
      [
        'seventeen attestations',
        (value) => void (value['attested'] = Array.from({ length: 17 }, () => attestation())),
        /attested$/,
      ],
      ['attestations that are not a list', (value) => void (value['attested'] = {}), /attested$/],
      [
        'a malformed closed phase',
        (value) => void (value['closed'] = { ...closed(), cause: 'because' }),
        /cause$/,
      ],
    ]);

    test('refuses a value that is not an object', () => {
      for (const value of [null, undefined, 'record', 7, [], [recordOf()]]) {
        expect(refusal(parseSessionRecord, value).code).toBe('invalid-record');
      }
    });
  });

  describe('input a type annotation cannot stop', () => {
    test('refuses an own __proto__ key, as JSON.parse creates one', () => {
      const text = JSON.stringify(recordOf(SESSION_ONE, { closed: closed() })).replace(
        '"version":1',
        `"version":1,"__proto__":{"polluted":"${CANARY}"}`,
      );
      const parsedJson: unknown = JSON.parse(text);
      expect(Object.hasOwn(parsedJson as object, '__proto__')).toBe(true);
      const error = refusal(parseSessionRecord, parsedJson);
      expect(error.message).not.toContain(CANARY);
      expect(({} as Plain)['polluted']).toBeUndefined();
    });

    test('refuses an own __proto__ key nested in a phase and in a key', () => {
      const nested = JSON.parse(
        `{"workspaceId":"w","subject":"s","sessionId":"${SESSION_ONE}","__proto__":{"x":1}}`,
      ) as unknown;
      expect(refusal(parseExecutionKey, nested).code).toBe('invalid-key');
      const started = JSON.parse(
        '{"mode":"pty","profileId":"shell","dimensions":{"columns":80,"rows":24,"__proto__":{}},"grant":"interactive","startedAt":"2026-12-11T10:00:00.000Z"}',
      ) as unknown;
      expect(refusal(parseSessionStarted, started).field).toBe('started.dimensions');
    });

    test('refuses a symbol key, an accessor and an explicit undefined', () => {
      const symbolic = { ...keyOf(), [Symbol('hidden')]: 'x' };
      expect(refusal(parseExecutionKey, symbolic).code).toBe('invalid-key');
      let reads = 0;
      const accessor = {
        ...keyOf(),
        get subject() {
          reads += 1;
          return reads === 1 ? 'user-1' : 'someone-else';
        },
      };
      expect(refusal(parseExecutionKey, accessor).field).toBe('key.subject');
      expect(reads).toBe(0);
      expect(refusal(parseExecutionKey, { ...keyOf(), subject: undefined }).field).toBe(
        'key.subject',
      );
    });

    test('refuses an object that is not plain', () => {
      class Key {
        workspaceId = 'w';
        subject = 's';
        sessionId = SESSION_ONE;
      }
      expect(refusal(parseExecutionKey, new Key()).code).toBe('invalid-key');
      expect(parseExecutionKey(Object.assign(Object.create(null), keyOf())).subject).toBe('user-1');
    });
  });
});

describe('the fate a record holds', () => {
  const failedToStart = (reason: string): SessionClosed['process'] => ({ kind: 'failed', reason });

  test('no record reads not-found', () => {
    expect(deriveSessionFate(undefined)).toEqual({ state: 'not-found' });
  });

  test('a started record with no final one reads unknown, no-final-record', () => {
    expect(deriveSessionFate(recordOf())).toEqual({ state: 'unknown', reason: 'no-final-record' });
  });

  test('a natural exit with a complete cleanup reads exited, with its code and signal', () => {
    for (const process of [
      { kind: 'exited', exitCode: 0, signal: null },
      { kind: 'exited', exitCode: 3, signal: null },
      { kind: 'exited', exitCode: null, signal: 'SIGKILL' },
    ] as const) {
      const fate = deriveSessionFate(recordOf(SESSION_ONE, { closed: closed({ process }) }));
      expect(fate).toEqual({ state: 'exited', exitCode: process.exitCode, signal: process.signal });
    }
  });

  test('every other cause with a complete cleanup reads killed-by-cleanup, whatever the process field says', () => {
    const processes: SessionClosed['process'][] = [
      { kind: 'running' },
      { kind: 'exited', exitCode: 0, signal: null },
    ];
    for (const cause of CLOSE_CAUSES) {
      if (cause === 'process-exit' || cause === 'start-failed') continue;
      for (const process of processes) {
        const fate = deriveSessionFate(
          recordOf(SESSION_ONE, { closed: closed({ cause, process }) }),
        );
        expect(fate).toEqual({ state: 'killed-by-cleanup', cause });
      }
    }
  });

  test('a process that failed, or never started, reads failed-to-start with the start failure code', () => {
    for (const [cause, reason, code] of [
      ['start-failed', 'start-rejected', 'spawn-failed'],
      ['start-failed', 'start-rejected', 'unsupported-runtime'],
      ['host-dispose', 'closed-during-startup', undefined],
      ['disconnect', 'closed-during-startup', undefined],
    ] as const) {
      const fate = deriveSessionFate(
        recordOf(SESSION_ONE, {
          closed: closed({
            cause,
            process: failedToStart(reason),
            ...(code === undefined ? {} : { startFailureCode: code }),
          }),
        }),
      );
      expect(fate).toEqual({
        state: 'failed-to-start',
        reason,
        ...(code === undefined ? {} : { code }),
      });
    }
  });

  test('a cleanup that is not complete reads unknown, whatever the cause and the process say', () => {
    const processes: SessionClosed['process'][] = [
      { kind: 'running' },
      { kind: 'exited', exitCode: 0, signal: null },
      failedToStart('closed-during-startup'),
    ];
    for (const cleanup of ['incomplete', 'unknown'] as const) {
      for (const cause of CLOSE_CAUSES) {
        for (const process of processes) {
          const fate = deriveSessionFate(
            recordOf(SESSION_ONE, {
              closed: closed({ cause, process, cleanup, quarantined: true }),
            }),
          );
          expect(fate).toEqual({
            state: 'unknown',
            reason: 'cleanup-not-complete',
            cleanup,
            quarantined: true,
          });
        }
      }
    }
  });

  test('an attestation changes neither the recorded cleanup nor the fate', () => {
    const bare = recordOf(SESSION_ONE, { closed: quarantinedClose('incomplete') });
    const cleared = recordOf(SESSION_ONE, {
      closed: quarantinedClose('incomplete'),
      attested: [attestation()],
    });
    expect(deriveSessionFate(cleared)).toEqual(deriveSessionFate(bare));
    expect(cleared.closed?.cleanup).toBe('incomplete');
  });

  test('which records hold a quarantine across a restart', () => {
    expect(holdsQuarantine(recordOf())).toBe(true);
    expect(holdsQuarantine(recordOf(SESSION_ONE, { closed: closed() }))).toBe(false);
    for (const cleanup of ['incomplete', 'unknown'] as const) {
      expect(holdsQuarantine(recordOf(SESSION_ONE, { closed: quarantinedClose(cleanup) }))).toBe(
        true,
      );
    }
    expect(holdsQuarantine(recordOf(SESSION_ONE, { attested: [attestation()] }))).toBe(false);
  });

  test('an attestation that names a generation never clears the quarantine a restart restores', () => {
    const numbered = recordOf(SESSION_ONE, {
      closed: quarantinedClose('incomplete'),
      attested: [attestation({ attachmentGeneration: 5 })],
    });
    expect(holdsQuarantine(numbered)).toBe(true);
    const both = recordOf(SESSION_ONE, {
      closed: quarantinedClose('incomplete'),
      attested: [
        attestation({ attachmentGeneration: 5 }),
        attestation({ attachmentGeneration: null }),
      ],
    });
    expect(holdsQuarantine(both)).toBe(false);
    const slot = new SessionSlot();
    expect(slot.restore([numbered])).toEqual([SESSION_ONE]);
  });
});

describe('a backend-reported identity and the first cause', () => {
  function sessionOver(backend: ProcessBackend): Session {
    return new Session({
      sessionId: SESSION_ONE,
      profile: { profileId: 'shell' },
      dimensions: { columns: 80, rows: 24 },
      clock: new ManualClock(),
      sources: [],
      backend,
    });
  }

  test('the closing summary carries the identity a backend reports, all four fields', async () => {
    const backend = { ...createScriptedBackend(), processIdentity: () => identity({ pid: 77 }) };
    const summary = await sessionOver(backend).dispose();
    expect(summary.processIdentity).toEqual(identity({ pid: 77 }));
    expect(parseSessionClosed(closedFrom(summary)).processIdentity).toEqual(identity({ pid: 77 }));
  });

  test('an identity with no start time is dropped rather than half trusted', async () => {
    const { pidStartedAt: _dropped, ...incomplete } = identity();
    const backend = {
      ...createScriptedBackend(),
      processIdentity: () => incomplete as unknown as ProcessIdentity,
    };
    const summary = await sessionOver(backend).dispose();
    expect('processIdentity' in summary).toBe(false);
    expect(summary.cleanup).toBe('complete');
  });

  test('a backend that throws while reporting never fails the close', async () => {
    const backend = {
      ...createScriptedBackend(),
      processIdentity: (): never => {
        throw new Error(CANARY);
      },
    };
    const summary = await sessionOver(backend).dispose();
    expect('processIdentity' in summary).toBe(false);
    expect(summary.cleanup).toBe('complete');
  });

  test('a backend that reports nothing leaves the summary without the key', async () => {
    const summary = await sessionOver(createScriptedBackend()).dispose();
    expect('processIdentity' in summary).toBe(false);
  });

  test('the first close cause stands when later ones arrive', async () => {
    const session = sessionOver({ ...createScriptedBackend(), processIdentity: () => identity() });
    void session.stop();
    void session.dispose();
    void session.revokeAuthorization();
    const summary = await session.closed;
    expect(summary.cause).toBe('host-stop');
    expect(parseSessionClosed(closedFrom(summary)).cause).toBe('host-stop');
  });
});

/** The persisted `closed` phase a summary maps to; the server does the same with a timestamp. */
function closedFrom(summary: SessionClosedSummary): Plain {
  return {
    cause: summary.cause,
    process: summary.process,
    cleanup: summary.cleanup,
    drain: summary.drain,
    quarantined: summary.quarantined,
    closedAt: '2026-12-11T10:05:00.000Z',
    ...(summary.processIdentity === undefined ? {} : { processIdentity: summary.processIdentity }),
  };
}
