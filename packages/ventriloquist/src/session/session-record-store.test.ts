import { describe, expect, test } from 'bun:test';

import { MemorySessionRecordStore } from './session-record-store.ts';
import {
  SESSION_ONE,
  SESSION_THREE,
  SESSION_TWO,
  attestation,
  closed,
  keyOf,
  quarantinedClose,
  started,
} from './session-record.test-support.ts';
import {
  SessionRecordError,
  holdsQuarantine,
  type ExecutionKey,
  type SessionClosed,
  type SessionRecord,
} from './session-record.ts';

/** A fresh canonical session identity for the nth record, so retention tests can write many. */
function sessionNumber(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

async function stateOf(store: MemorySessionRecordStore, key: ExecutionKey): Promise<string> {
  const fate = await store.readFate(key);
  return fate.state;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the call resolved');
}

describe('begin', () => {
  test('writes the started record, and the fate reads unknown until a final one exists', async () => {
    const store = new MemorySessionRecordStore();
    expect(await store.begin(keyOf(), started())).toEqual({ ok: true });
    expect(await store.readFate(keyOf())).toEqual({ state: 'unknown', reason: 'no-final-record' });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.started).toEqual(started());
    expect(record?.closed).toBeUndefined();
  });

  test('refuses an existing key, even for identical content, and changes nothing', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    await store.finish(keyOf(), closed());
    expect(await store.begin(keyOf(), started())).toEqual({ ok: false, reason: 'exists' });
    expect(await store.begin(keyOf(), started({ profileId: 'other' }))).toEqual({
      ok: false,
      reason: 'exists',
    });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.started.profileId).toBe('shell');
    expect(record?.closed).toEqual(closed());
  });

  test('keeps a copy: changing what was passed in afterwards changes nothing stored', async () => {
    const store = new MemorySessionRecordStore();
    const key = { ...keyOf() };
    const phase = { ...started(), dimensions: { columns: 80, rows: 24 } };
    await store.begin(key, phase);
    key.subject = 'someone-else';
    phase.dimensions.columns = 1;
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.started.dimensions.columns).toBe(80);
    expect(await store.list('workspace-1', 'someone-else')).toEqual([]);
  });
});

describe('finish is write-once', () => {
  test('accepts the final record, then an identical repeat', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    expect(await store.finish(keyOf(), closed())).toEqual({ ok: true });
    expect(await store.finish(keyOf(), { ...closed() })).toEqual({ ok: true });
    expect(await store.readFate(keyOf())).toEqual({ state: 'exited', exitCode: 0, signal: null });
  });

  test('a different final record conflicts and the first one stands', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    await store.finish(keyOf(), closed());
    const different: SessionClosed = closed({
      process: { kind: 'exited', exitCode: 9, signal: null },
    });
    expect(await store.finish(keyOf(), different)).toEqual({ ok: false, reason: 'conflict' });
    expect(await store.finish(keyOf(), closed({ closedAt: '2026-12-11T10:06:00.000Z' }))).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(await store.readFate(keyOf())).toEqual({ state: 'exited', exitCode: 0, signal: null });
  });

  test('a key with no started record is not-found and nothing is created', async () => {
    const store = new MemorySessionRecordStore();
    expect(await store.finish(keyOf(), closed())).toEqual({ ok: false, reason: 'not-found' });
    expect(await store.readFate(keyOf())).toEqual({ state: 'not-found' });
    expect(await store.list('workspace-1', 'user-1')).toEqual([]);
  });
});

describe('attest', () => {
  test('appends a clearance, repeats identically, and never changes the recorded cleanup', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    await store.finish(keyOf(), quarantinedClose('incomplete'));
    expect(await store.attest(keyOf(), attestation())).toEqual({ ok: true });
    expect(await store.attest(keyOf(), attestation())).toEqual({ ok: true });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.attested).toEqual([attestation()]);
    expect(record?.closed?.cleanup).toBe('incomplete');
    expect(await store.readFate(keyOf())).toEqual({
      state: 'unknown',
      reason: 'cleanup-not-complete',
      cleanup: 'incomplete',
      quarantined: true,
    });
  });

  test('a record that crashed with no final phase can be attested', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    expect(await store.attest(keyOf(), attestation())).toEqual({ ok: true });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.closed).toBeUndefined();
    expect(record?.attested).toHaveLength(1);
  });

  test('refuses a generation a crashed or restored session cannot hold, so the quarantine a restart restores stands', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    expect(await store.attest(keyOf(), attestation({ attachmentGeneration: 3 }))).toEqual({
      ok: false,
      reason: 'generation-mismatch',
    });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.attested).toBeUndefined();
    expect(holdsQuarantine(record as SessionRecord)).toBe(true);
    expect(await store.attest(keyOf(), attestation({ attachmentGeneration: null }))).toEqual({
      ok: true,
    });
  });

  test('refuses an attestation for another session, a missing record, or a full list', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    expect(await store.attest(keyOf(), attestation({ sessionId: SESSION_TWO }))).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(await store.attest(keyOf(SESSION_TWO), attestation({ sessionId: SESSION_TWO }))).toEqual(
      {
        ok: false,
        reason: 'not-found',
      },
    );
    for (let index = 0; index < 16; index += 1) {
      const stamp = `2026-12-11T11:${index.toString().padStart(2, '0')}:00.000Z`;
      expect(await store.attest(keyOf(), attestation({ attestedAt: stamp }))).toEqual({ ok: true });
    }
    expect(
      await store.attest(keyOf(), attestation({ attestedAt: '2026-12-11T12:00:00.000Z' })),
    ).toEqual({ ok: false, reason: 'full' });
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.attested).toHaveLength(16);
  });
});

describe('readFate is scoped to the whole key', () => {
  test('another subject, workspace or session reads not-found, never an error', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    await store.finish(keyOf(), closed());
    expect(await store.readFate(keyOf(SESSION_ONE, 'user-2'))).toEqual({ state: 'not-found' });
    expect(await store.readFate(keyOf(SESSION_ONE, 'user-1', 'workspace-2'))).toEqual({
      state: 'not-found',
    });
    expect(await store.readFate(keyOf(SESSION_TWO))).toEqual({ state: 'not-found' });
  });

  test('two tuples whose parts concatenate alike never reach each other', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(SESSION_ONE, 'c', 'ab'), started());
    await store.finish(keyOf(SESSION_ONE, 'c', 'ab'), closed());
    expect(await store.readFate(keyOf(SESSION_ONE, 'bc', 'a'))).toEqual({ state: 'not-found' });
    expect(await store.begin(keyOf(SESSION_ONE, 'bc', 'a'), started())).toEqual({ ok: true });
    expect(await store.readFate(keyOf(SESSION_ONE, 'c', 'ab'))).toEqual({
      state: 'exited',
      exitCode: 0,
      signal: null,
    });
  });
});

describe('retention keeps the latest N records for each subject', () => {
  async function write(store: MemorySessionRecordStore, count: number, subject = 'user-1') {
    for (let index = 1; index <= count; index += 1) {
      const key = keyOf(sessionNumber(index), subject);
      await store.begin(key, started());
      await store.finish(key, closed());
    }
  }

  async function reads(store: MemorySessionRecordStore, count: number, subject = 'user-1') {
    const states: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      states.push(await stateOf(store, keyOf(sessionNumber(index), subject)));
    }
    return states;
  }

  test('defaults to sixteen: the seventeenth write evicts the first and only the first', async () => {
    const store = new MemorySessionRecordStore();
    await write(store, 16);
    expect(await reads(store, 16)).toEqual(Array.from({ length: 16 }, () => 'exited'));
    await write(store, 17);
    const states = await reads(store, 17);
    expect(states[0]).toBe('not-found');
    expect(states.slice(1)).toEqual(Array.from({ length: 16 }, () => 'exited'));
  });

  test('one record is the smallest limit: each new record evicts the one before it', async () => {
    const store = new MemorySessionRecordStore({ retainPerSubject: 1 });
    await write(store, 3);
    expect(await reads(store, 3)).toEqual(['not-found', 'not-found', 'exited']);
  });

  test('an evicted key reads not-found and can be admitted again', async () => {
    const store = new MemorySessionRecordStore({ retainPerSubject: 1 });
    await write(store, 2);
    expect(await store.readFate(keyOf(sessionNumber(1)))).toEqual({ state: 'not-found' });
    expect(await store.finish(keyOf(sessionNumber(1)), closed())).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await store.begin(keyOf(sessionNumber(1)), started())).toEqual({ ok: true });
  });

  test("one subject's eviction never touches another's", async () => {
    const store = new MemorySessionRecordStore({ retainPerSubject: 2 });
    await write(store, 2, 'user-2');
    await write(store, 2, 'other-workspace');
    await store.begin(keyOf(SESSION_ONE, 'user-1', 'workspace-2'), started());
    await write(store, 6, 'user-1');
    expect(await reads(store, 2, 'user-2')).toEqual(['exited', 'exited']);
    expect(await reads(store, 2, 'other-workspace')).toEqual(['exited', 'exited']);
    expect(await store.readFate(keyOf(SESSION_ONE, 'user-1', 'workspace-2'))).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
    expect(await reads(store, 6, 'user-1')).toEqual([
      'not-found',
      'not-found',
      'not-found',
      'not-found',
      'exited',
      'exited',
    ]);
  });

  test('a record a restart would read as a quarantine is never evicted', async () => {
    const store = new MemorySessionRecordStore({ retainPerSubject: 1 });
    const crashed = keyOf(sessionNumber(1));
    const unclean = keyOf(sessionNumber(2));
    await store.begin(crashed, started());
    await store.begin(unclean, started());
    await store.finish(unclean, quarantinedClose('unknown'));
    await write(store, 0);
    await store.begin(keyOf(sessionNumber(3)), started());
    await store.finish(keyOf(sessionNumber(3)), closed());
    await store.begin(keyOf(sessionNumber(4)), started());
    await store.finish(keyOf(sessionNumber(4)), closed());
    expect(await stateOf(store, crashed)).toBe('unknown');
    expect(await stateOf(store, unclean)).toBe('unknown');
    expect(await reads(store, 4)).toEqual(['unknown', 'unknown', 'not-found', 'exited']);
    // Attesting releases them to retention: they are evicted by the next write.
    await store.attest(crashed, attestation({ sessionId: sessionNumber(1) }));
    await store.attest(unclean, attestation({ sessionId: sessionNumber(2) }));
    await store.begin(keyOf(sessionNumber(5)), started());
    await store.finish(keyOf(sessionNumber(5)), closed());
    expect(await reads(store, 5)).toEqual([
      'not-found',
      'not-found',
      'not-found',
      'not-found',
      'exited',
    ]);
  });

  test('a record still awaiting its final phase survives the next subject write, then retention resumes', async () => {
    const store = new MemorySessionRecordStore({ retainPerSubject: 1 });
    const first = keyOf(sessionNumber(1));
    const second = keyOf(sessionNumber(2));
    await store.begin(first, started());
    await store.begin(second, started());
    expect(await reads(store, 2)).toEqual(['unknown', 'unknown']);
    expect(await store.finish(first, closed())).toEqual({ ok: true });
    expect(await reads(store, 2)).toEqual(['not-found', 'unknown']);
    expect(await store.finish(second, closed())).toEqual({ ok: true });
    expect(await reads(store, 2)).toEqual(['not-found', 'exited']);
  });

  test('refuses a limit that is not a whole number from one up', () => {
    for (const retainPerSubject of [0, -1, 1.5, Number.NaN, Infinity, 100_001, '16' as never]) {
      expect(() => new MemorySessionRecordStore({ retainPerSubject })).toThrow(RangeError);
    }
  });
});

describe('malformed input is refused with a typed error and changes nothing', () => {
  const CANARY = 'sk-canary-secret-9f3a';

  async function untouched(store: MemorySessionRecordStore): Promise<void> {
    const [record] = await store.list('workspace-1', 'user-1');
    expect(record?.started).toEqual(started());
    expect(record?.closed).toBeUndefined();
    expect(record?.attested).toBeUndefined();
    expect(await store.list('workspace-1', 'user-1')).toHaveLength(1);
  }

  const badKeys: readonly [string, unknown][] = [
    ['a missing session', { workspaceId: 'w', subject: 's' }],
    ['an extra part', { ...keyOf(), tenant: CANARY }],
    ['an empty subject', keyOf(SESSION_ONE, '')],
    ['an oversized workspace', keyOf(SESSION_ONE, 'user-1', 'w'.repeat(257))],
    ['a NaN part', { ...keyOf(), subject: Number.NaN }],
    ['an uppercase session', keyOf(SESSION_ONE.toUpperCase())],
    [
      'a __proto__ part',
      JSON.parse(`{"workspaceId":"w","subject":"s","sessionId":"${SESSION_ONE}","__proto__":{}}`),
    ],
    ['null', null],
  ];

  for (const [name, key] of badKeys) {
    test(`every method refuses ${name} as a key`, async () => {
      const store = new MemorySessionRecordStore();
      await store.begin(keyOf(), started());
      for (const call of [
        () => store.begin(key as never, started({ profileId: 'other' })),
        () => store.finish(key as never, closed()),
        () => store.attest(key as never, attestation()),
        () => store.readFate(key as never),
      ]) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(SessionRecordError);
        expect((error as SessionRecordError).code).toBe('invalid-key');
      }
      await untouched(store);
    });
  }

  test('begin refuses a malformed started phase, one carrying a canary included', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    for (const phase of [
      { ...started(), environment: { TOKEN: CANARY } },
      { ...started(), profileId: `bad\n${CANARY}` },
      { ...started(), dimensions: { columns: Number.NaN, rows: 24 } },
      { ...started(), dimensions: { columns: 80, rows: -1 } },
      { ...started(), startedAt: '' },
      { mode: 'pty' },
      JSON.parse(`{"__proto__":{"mode":"pty"}}`),
    ]) {
      const error = await rejection(store.begin(keyOf(SESSION_TWO), phase as never));
      expect(error).toBeInstanceOf(SessionRecordError);
      expect((error as SessionRecordError).code).toBe('invalid-record');
      expect((error as Error).message).not.toContain(CANARY);
    }
    expect(await store.readFate(keyOf(SESSION_TWO))).toEqual({ state: 'not-found' });
    await untouched(store);
  });

  test('finish refuses a malformed closed phase and the first record stays writable', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    for (const phase of [
      { ...closed(), ticket: CANARY },
      { ...closed(), cleanup: 'done' },
      { ...closed(), quarantined: true },
      { ...closed(), drain: { state: 'drained', unavailableBytes: -1 } },
      { ...closed(), drain: { state: 'drained', unavailableBytes: Number.NaN } },
      { ...closed(), processIdentity: { pid: 1, processGroup: 1, processGroupStartedAt: 'x' } },
      { cause: 'process-exit' },
    ]) {
      const error = await rejection(store.finish(keyOf(), phase as never));
      expect(error).toBeInstanceOf(SessionRecordError);
      expect((error as SessionRecordError).code).toBe('invalid-record');
    }
    await untouched(store);
    expect(await store.finish(keyOf(), closed())).toEqual({ ok: true });
  });

  test('attest refuses a malformed attestation', async () => {
    const store = new MemorySessionRecordStore();
    await store.begin(keyOf(), started());
    for (const entry of [
      { ...attestation(), secret: CANARY },
      { ...attestation(), observedChecks: [] },
      { ...attestation(), attachmentGeneration: -1 },
      { ...attestation(), attachmentGeneration: Number.NaN },
      { ...attestation(), authority: '' },
      {
        ...attestation(),
        processIdentity: { pid: 1, processGroup: 1, processGroupStartedAt: 'x' },
      },
      JSON.parse(`{"__proto__":{}}`),
    ]) {
      const error = await rejection(store.attest(keyOf(), entry as never));
      expect(error).toBeInstanceOf(SessionRecordError);
      expect((error as SessionRecordError).code).toBe('invalid-attestation');
    }
    await untouched(store);
  });

  test('list refuses a malformed workspace or subject', async () => {
    const store = new MemorySessionRecordStore();
    for (const [workspaceId, subject] of [
      ['', 'user-1'],
      ['workspace-1', ''],
      ['w'.repeat(257), 'user-1'],
      [7 as never, 'user-1'],
    ] as const) {
      const error = await rejection(store.list(workspaceId, subject));
      expect(error).toBeInstanceOf(SessionRecordError);
    }
  });

  test('a store with three sessions of one subject keeps each independent', async () => {
    const store = new MemorySessionRecordStore();
    for (const sessionId of [SESSION_ONE, SESSION_TWO, SESSION_THREE]) {
      await store.begin(keyOf(sessionId), started());
    }
    await store.finish(keyOf(SESSION_TWO), closed());
    expect(await stateOf(store, keyOf(SESSION_ONE))).toBe('unknown');
    expect(await stateOf(store, keyOf(SESSION_TWO))).toBe('exited');
    expect(await stateOf(store, keyOf(SESSION_THREE))).toBe('unknown');
  });
});
