import { describe, expect, test } from 'bun:test';

import { ManualClock } from './fixtures/manual-clock.ts';
import { createScriptedBackend, type ScriptedBackendOptions } from './fixtures/scripted-backend.ts';
import { createScriptedStream, type ReleaseBehavior } from './fixtures/scripted-sources.ts';
import {
  attestation,
  closed,
  identity,
  keyOf,
  quarantinedClose,
  recordOf,
  SESSION_ONE,
  SESSION_THREE,
  SESSION_TWO,
  started,
} from './session-record.test-support.ts';
import { SessionRecordError } from './session-record.ts';
import { SessionSlot } from './session-slot.ts';
import { flush, Recorder } from './session.test-support.ts';

function options(sessionId: string, backend?: ScriptedBackendOptions) {
  return {
    sessionId,
    profile: { profileId: 'shell' },
    dimensions: { columns: 80, rows: 24 },
    clock: new ManualClock(),
    sources: [createScriptedStream('pty').source],
    backend: createScriptedBackend(backend),
  };
}

function request(recorder = new Recorder()) {
  return {
    requestedMode: 'interactive' as const,
    grant: 'interactive' as const,
    listener: recorder.listener,
  };
}

const CANARY = 'sk-canary-secret-9f3a';

describe('seeding a slot from records (PER-7)', () => {
  test('a closed record whose cleanup is incomplete or unknown quarantines the slot', () => {
    for (const cleanup of ['incomplete', 'unknown'] as const) {
      const slot = new SessionSlot();
      expect(slot.restore([recordOf(SESSION_ONE, { closed: quarantinedClose(cleanup) })])).toEqual([
        SESSION_ONE,
      ]);
      expect(slot.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });
    }
  });

  test('a started record with no closed one, a host that crashed, quarantines the slot', () => {
    const slot = new SessionSlot();
    expect(slot.restore([recordOf(SESSION_ONE)])).toEqual([SESSION_ONE]);
    expect(slot.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });
  });

  test('a record whose cleanup was complete leaves the slot free', () => {
    const slot = new SessionSlot();
    expect(slot.restore([recordOf(SESSION_ONE, { closed: closed() })])).toEqual([]);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('a record an attestation already cleared leaves the slot free', () => {
    const slot = new SessionSlot();
    const cleared = [
      recordOf(SESSION_ONE, { closed: quarantinedClose(), attested: [attestation()] }),
      recordOf(SESSION_TWO, { attested: [attestation({ sessionId: SESSION_TWO })] }),
    ];
    expect(slot.restore(cleared)).toEqual([]);
    expect(slot.create(options(SESSION_THREE)).accepted).toBe(true);
  });

  test('an empty set of records changes nothing', () => {
    const slot = new SessionSlot();
    expect(slot.restore([])).toEqual([]);
    expect(slot.create(options(SESSION_ONE)).accepted).toBe(true);
  });

  test('the scope is the subject slot: another slot is untouched, and records of two subjects are refused', () => {
    const first = new SessionSlot();
    const second = new SessionSlot();
    first.restore([recordOf(SESSION_ONE)]);
    expect(first.create(options(SESSION_TWO)).accepted).toBe(false);
    expect(second.create(options(SESSION_TWO)).accepted).toBe(true);

    const mixed = new SessionSlot();
    const otherSubject = { ...recordOf(SESSION_TWO), key: keyOf(SESSION_TWO, 'user-2') };
    const otherWorkspace = { ...recordOf(SESSION_TWO), key: keyOf(SESSION_TWO, 'user-1', 'w-2') };
    for (const stray of [otherSubject, otherWorkspace]) {
      expect(() => mixed.restore([recordOf(SESSION_ONE), stray])).toThrow(SessionRecordError);
    }
    expect(mixed.create(options(SESSION_THREE)).accepted).toBe(true);
  });

  test('every record is checked before any quarantine is applied', () => {
    const slot = new SessionSlot();
    const malformed = { ...recordOf(SESSION_TWO), version: 2 };
    expect(() => slot.restore([recordOf(SESSION_ONE), malformed as never])).toThrow(
      SessionRecordError,
    );
    expect(slot.create(options(SESSION_THREE)).accepted).toBe(true);
  });

  test('two records need two attestations', () => {
    const slot = new SessionSlot();
    expect(slot.restore([recordOf(SESSION_ONE), recordOf(SESSION_TWO)])).toEqual([
      SESSION_ONE,
      SESSION_TWO,
    ]);
    expect(slot.clear(attestation({ sessionId: SESSION_ONE })).cleared).toBe(true);
    expect(slot.create(options(SESSION_THREE))).toEqual({ accepted: false, reason: 'quarantined' });
    expect(slot.clear(attestation({ sessionId: SESSION_TWO })).cleared).toBe(true);
    expect(slot.create(options(SESSION_THREE)).accepted).toBe(true);
  });
});

describe('clearing a quarantine with an attestation (CLN-7)', () => {
  test('an attestation naming the restored session lifts the quarantine', () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE, { closed: quarantinedClose('incomplete') })]);
    expect(slot.clear(attestation())).toEqual({ cleared: true });
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('refuses an attestation for another session, and the quarantine stands', () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE)]);
    expect(slot.clear(attestation({ sessionId: SESSION_TWO }))).toEqual({
      cleared: false,
      reason: 'session-mismatch',
    });
    expect(slot.create(options(SESSION_THREE))).toEqual({ accepted: false, reason: 'quarantined' });
  });

  test('refuses an attestation for another generation, and the quarantine stands', () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE)]);
    expect(slot.clear(attestation({ attachmentGeneration: 1 }))).toEqual({
      cleared: false,
      reason: 'generation-mismatch',
    });
    expect(slot.create(options(SESSION_THREE))).toEqual({ accepted: false, reason: 'quarantined' });
  });

  test('refuses a clear when nothing is quarantined', () => {
    const slot = new SessionSlot();
    expect(slot.clear(attestation())).toEqual({ cleared: false, reason: 'not-quarantined' });
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('lifts a live session’s quarantine for its own generation, and never rewrites its outcome', async () => {
    const slot = new SessionSlot();
    const admission = slot.create(
      options(SESSION_ONE, { cleanup: () => Promise.resolve('unknown') }),
    );
    if (!admission.accepted) throw new Error('refused');
    const attached = slot.attach(SESSION_ONE, request());
    if (!attached.accepted) throw new Error('refused');
    const generation = attached.attachment.generation;
    await admission.session.dispose();
    expect(slot.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });

    expect(slot.clear(attestation({ attachmentGeneration: generation + 1 }))).toEqual({
      cleared: false,
      reason: 'generation-mismatch',
    });
    expect(slot.clear(attestation({ attachmentGeneration: null }))).toEqual({
      cleared: false,
      reason: 'generation-mismatch',
    });
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(false);

    expect(slot.clear(attestation({ attachmentGeneration: generation }))).toEqual({
      cleared: true,
    });
    expect(admission.session.snapshot.cleanup).toEqual({ kind: 'finished', outcome: 'unknown' });
    expect(admission.session.snapshot.quarantined).toBe(true);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('a session that never attached is cleared with a null generation', async () => {
    const slot = new SessionSlot();
    const admission = slot.create(
      options(SESSION_ONE, { cleanup: () => Promise.resolve('incomplete') }),
    );
    if (!admission.accepted) throw new Error('refused');
    await admission.session.dispose();
    expect(slot.clear(attestation({ attachmentGeneration: 1 })).cleared).toBe(false);
    expect(slot.clear(attestation({ attachmentGeneration: null })).cleared).toBe(true);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('a repeated clear changes nothing', async () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE)]);
    expect(slot.clear(attestation()).cleared).toBe(true);
    expect(slot.clear(attestation())).toEqual({ cleared: false, reason: 'not-quarantined' });
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('lifts the quarantine of a session whose sources could not be released', async () => {
    const slot = new SessionSlot();
    const release: ReleaseBehavior = 'reject';
    const locked = {
      kind: 'stream' as const,
      channel: 'pty' as const,
      stream: {
        getReader: (): never => {
          throw new TypeError('stream is locked');
        },
      },
    };
    const acquired = createScriptedStream('pty', { cancel: release });
    expect(() =>
      slot.create({ ...options(SESSION_ONE), sources: [acquired.source, locked] }),
    ).toThrow('stream is locked');
    await flush();
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(false);
    expect(slot.clear(attestation({ sessionId: SESSION_TWO })).cleared).toBe(false);
    expect(slot.clear(attestation({ sessionId: SESSION_ONE })).cleared).toBe(true);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });
});

describe('a record hold', () => {
  test('refuses a replacement as occupied while pending and as quarantined once failed', () => {
    const slot = new SessionSlot();
    const hold = slot.holdUntilRecorded();
    expect(slot.create(options(SESSION_ONE))).toEqual({ accepted: false, reason: 'occupied' });
    hold.fail();
    expect(slot.create(options(SESSION_ONE))).toEqual({ accepted: false, reason: 'quarantined' });
    hold.release();
    expect(slot.create(options(SESSION_ONE)).accepted).toBe(true);
  });

  test('is lifted by its holder alone, never by an attestation', () => {
    const slot = new SessionSlot();
    const hold = slot.holdUntilRecorded();
    hold.fail();
    expect(slot.clear(attestation())).toEqual({ cleared: false, reason: 'not-quarantined' });
    expect(slot.create(options(SESSION_ONE)).accepted).toBe(false);
    hold.release();
    hold.release();
    expect(slot.create(options(SESSION_ONE)).accepted).toBe(true);
  });

  test('a cleared cleanup quarantine does not lift a hold, and a released hold does not lift a cleanup quarantine', () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE)]);
    const hold = slot.holdUntilRecorded();
    hold.fail();
    expect(slot.clear(attestation()).cleared).toBe(true);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(false);
    hold.release();
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);

    const other = new SessionSlot();
    other.restore([recordOf(SESSION_ONE)]);
    const second = other.holdUntilRecorded();
    second.release();
    expect(other.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });
  });

  test('a failed hold that was already released stays released', () => {
    const slot = new SessionSlot();
    const hold = slot.holdUntilRecorded();
    hold.release();
    hold.fail();
    expect(slot.create(options(SESSION_ONE)).accepted).toBe(true);
  });
});

describe('malformed attestations and records are refused and change nothing', () => {
  const valid = () => ({ ...attestation() });
  const bad: readonly [string, (value: Record<string, unknown>) => void][] = [
    ['a missing generation', (value) => void delete value['attachmentGeneration']],
    ['a missing authority', (value) => void delete value['authority']],
    ['an empty authority', (value) => void (value['authority'] = '')],
    ['an oversized authority', (value) => void (value['authority'] = 'a'.repeat(300))],
    ['a NaN generation', (value) => void (value['attachmentGeneration'] = Number.NaN)],
    ['a negative generation', (value) => void (value['attachmentGeneration'] = -2)],
    ['a fractional generation', (value) => void (value['attachmentGeneration'] = 0.5)],
    ['no observed checks', (value) => void (value['observedChecks'] = [])],
    ['an extra field', (value) => void (value['token'] = CANARY)],
    [
      'an identity with no start time',
      (value) =>
        void (value['processIdentity'] = { pid: 1, processGroup: 1, processGroupStartedAt: 'x' }),
    ],
    ['a wrong-typed session', (value) => void (value['sessionId'] = 5)],
    ['a bad timestamp', (value) => void (value['attestedAt'] = '2026')],
  ];

  for (const [name, mutate] of bad) {
    test(`clear refuses ${name}, and the quarantine stands`, () => {
      const slot = new SessionSlot();
      slot.restore([recordOf(SESSION_ONE)]);
      const input = valid();
      mutate(input);
      let thrown: unknown;
      try {
        slot.clear(input);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(SessionRecordError);
      expect((thrown as SessionRecordError).code).toBe('invalid-attestation');
      expect((thrown as Error).message).not.toContain(CANARY);
      expect(slot.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });
    });
  }

  test('clear refuses an own __proto__ key', () => {
    const slot = new SessionSlot();
    slot.restore([recordOf(SESSION_ONE)]);
    const forged = JSON.parse(
      `{"sessionId":"${SESSION_ONE}","attachmentGeneration":null,"processIdentity":null,"observedChecks":["x"],"authority":"a","attestedAt":"2026-12-11T11:00:00.000Z","__proto__":{"polluted":true}}`,
    ) as never;
    expect(() => slot.clear(forged)).toThrow(SessionRecordError);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(false);
  });

  test('restore refuses a malformed record of every kind, and a slot that was free stays free', () => {
    const malformed: readonly unknown[] = [
      { ...recordOf(SESSION_ONE), extra: CANARY },
      { ...recordOf(SESSION_ONE), version: 0 },
      { ...recordOf(SESSION_ONE), started: { ...started(), mode: 'shell' } },
      { ...recordOf(SESSION_ONE), closed: { ...closed(), cleanup: 'maybe' } },
      {
        ...recordOf(SESSION_ONE),
        closed: { ...closed(), drain: { state: 'drained', unavailableBytes: Number.NaN } },
      },
      { ...recordOf(SESSION_ONE), closed: { ...closed(), processIdentity: { pid: 1 } } },
      {
        ...recordOf(SESSION_ONE),
        attested: [attestation({ sessionId: SESSION_TWO })],
      },
      JSON.parse(`{"__proto__":{"version":1}}`),
      null,
      'record',
    ];
    for (const record of malformed) {
      const slot = new SessionSlot();
      expect(() => slot.restore([record as never])).toThrow(SessionRecordError);
      expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
    }
    expect(() => new SessionSlot().restore('records' as never)).toThrow(SessionRecordError);
  });
});

describe('the host recipe for a crashed host (OC-6)', () => {
  /**
   * The host calls process-lease with the recorded identity, which this package never imports: the
   * stand-in below plays `cleanupOutcomeOf(retireOwnedProcessLease(...))`, whose real behavior the
   * process-lease probe verifies against a killed owner.
   */
  async function recover(
    slot: SessionSlot,
    record: ReturnType<typeof recordOf>,
    retire: () => Promise<'complete' | 'incomplete' | 'unknown'>,
  ): Promise<void> {
    const outcome = await retire();
    if (outcome !== 'complete') return;
    const lease = identity();
    slot.clear(
      attestation({
        sessionId: record.key.sessionId,
        processIdentity: lease,
        observedChecks: ['the recorded process group was retired and verified gone'],
      }),
    );
  }

  test('retirement that verified the group gone, plus an attestation, frees the quarantine', async () => {
    const slot = new SessionSlot();
    const crashed = recordOf(SESSION_ONE);
    slot.restore([crashed]);
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(false);
    await recover(slot, crashed, () => Promise.resolve('complete'));
    expect(slot.create(options(SESSION_TWO)).accepted).toBe(true);
  });

  test('a retirement that could not verify the group leaves the quarantine standing', async () => {
    for (const outcome of ['incomplete', 'unknown'] as const) {
      const slot = new SessionSlot();
      const crashed = recordOf(SESSION_ONE);
      slot.restore([crashed]);
      await recover(slot, crashed, () => Promise.resolve(outcome));
      expect(slot.create(options(SESSION_TWO))).toEqual({ accepted: false, reason: 'quarantined' });
    }
  });
});
