import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';
import { yieldEventLoopTurn } from '@lostgradient/testing/wait-until';
import type { HostedProcess } from '../bun/process-types.ts';
import { ClientEndpoint } from '../protocol/client-endpoint.ts';
import { createDeferred, type Deferred } from '../session/fixtures/deferred.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import type { ScriptedBackend } from '../session/fixtures/scripted-backend.ts';
import {
  MemorySessionRecordStore,
  type SessionRecordStore,
} from '../session/session-record-store.ts';
import {
  SESSION_ONE,
  SESSION_THREE,
  SESSION_TWO,
  closed,
  identity,
  keyOf,
} from '../session/session-record.test-support.ts';
import {
  SessionRecordError,
  type CleanupAttestation,
  type ExecutionKey,
  type SessionClosed,
  type SessionStarted,
} from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import type { ProcessBackend } from '../session/session-types.ts';
import type { ServerSocket } from './websocket-server.ts';
import { createTerminalWebSocketServer } from './websocket-server.ts';
import type { Authorization, RecordErrorReport } from './websocket-types.ts';
import { LAUNCH, TICKET, scriptedProcess, type ScriptedProcess } from './websocket.test-support.ts';

const CANARY = 'sk-canary-secret-9f3a';

/** A turn-based negative window: load can delay what this proves absent, never cause it. */
async function turns(count = 6): Promise<void> {
  // load-proof: a negative window: every caller asserts that something did not happen, and load can delay it but never cause it
  for (let turn = 0; turn < count; turn += 1) await yieldEventLoopTurn();
}

class FakeSocket implements ServerSocket {
  readonly data: ServerSocket['data'];
  readonly sent: (string | Uint8Array)[] = [];
  readonly closes: number[] = [];
  readyState = 1;
  binaryType?: string;

  constructor(subject: string) {
    this.data = { subject, expiresInMilliseconds: 3_600_000, profileId: 'shell' };
  }

  send(frame: string | Uint8Array): number {
    this.sent.push(frame);
    return 1;
  }
  ping(): number {
    return 1;
  }
  close(code?: number): void {
    this.closes.push(code ?? 1005);
    this.readyState = 3;
  }
  getBufferedAmount(): number {
    return 0;
  }
}

type Method = 'begin' | 'finish' | 'attest' | 'readFate';
type Hook = (key: ExecutionKey) => Promise<void> | void;

/** A store whose every call a test can hold, fail, or follow with a failure after it committed. */
class ScriptedStore implements SessionRecordStore {
  readonly inner: MemorySessionRecordStore;
  readonly calls: {
    readonly method: Method;
    readonly key: ExecutionKey;
    readonly phase?: unknown;
  }[] = [];
  readonly before: Partial<Record<Method, Hook | undefined>> = {};
  readonly after: Partial<Record<Method, Hook | undefined>> = {};

  constructor(retainPerSubject?: number) {
    this.inner = new MemorySessionRecordStore(
      retainPerSubject === undefined ? {} : { retainPerSubject },
    );
  }

  count(method: Method): number {
    return this.calls.filter((call) => call.method === method).length;
  }

  async begin(key: ExecutionKey, started: SessionStarted) {
    this.calls.push({ method: 'begin', key, phase: started });
    await this.before.begin?.(key);
    const result = await this.inner.begin(key, started);
    await this.after.begin?.(key);
    return result;
  }

  async finish(key: ExecutionKey, phase: SessionClosed) {
    this.calls.push({ method: 'finish', key, phase });
    await this.before.finish?.(key);
    const result = await this.inner.finish(key, phase);
    await this.after.finish?.(key);
    return result;
  }

  async attest(key: ExecutionKey, attestation: CleanupAttestation) {
    this.calls.push({ method: 'attest', key, phase: attestation });
    await this.before.attest?.(key);
    return this.inner.attest(key, attestation);
  }

  async readFate(key: ExecutionKey) {
    this.calls.push({ method: 'readFate', key });
    await this.before.readFate?.(key);
    return this.inner.readFate(key);
  }
}

/** Hold a store call at `before` until the test releases it, and tell the test the call arrived. */
function gate(store: ScriptedStore, method: 'begin' | 'finish' | 'readFate') {
  const reached = createDeferred<void>();
  const release = createDeferred<void>();
  store.before[method] = async () => {
    store.before[method] = undefined;
    reached.resolve();
    await release.promise;
  };
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    fail: (message: string) => release.reject(new Error(message)),
  };
}

/** Fail a store call once, at `before`, so nothing was committed. */
function failOnce(store: ScriptedStore, method: 'begin' | 'finish' | 'readFate', message: string) {
  store.before[method] = () => {
    store.before[method] = undefined;
    throw new Error(message);
  };
}

type RigOptions = {
  readonly retainPerSubject?: number;
  readonly authorize?: () => Authorization | Promise<Authorization>;
  readonly workspaceIdFor?: (subject: string) => string;
  readonly onRecordError?: (report: RecordErrorReport) => void;
  readonly createProcess?: () => HostedProcess;
  readonly hostIncarnation?: string;
};

function rig(options: RigOptions = {}) {
  const clock = new ManualClock();
  const store = new ScriptedStore(options.retainPerSubject);
  const slots = new Map<string, SessionSlot>();
  const processes: ScriptedProcess[] = [];
  const reports: RecordErrorReport[] = [];
  const failed = createDeferred<void>();
  let tick = 0;
  let created = 0;
  const slotFor = (subject: string): SessionSlot => {
    let slot = slots.get(subject);
    if (slot === undefined) {
      slot = new SessionSlot();
      slots.set(subject, slot);
    }
    return slot;
  };
  const server = createTerminalWebSocketServer({
    host: {
      authenticate: () => ({ ok: false, denial: 'unauthenticated' }),
      authorize:
        options.authorize ?? (() => ({ allowed: true, grant: 'interactive', launch: LAUNCH })),
    },
    createProcess:
      options.createProcess ??
      (() => {
        created += 1;
        const next = processes.shift() ?? scriptedProcess();
        return next.hosted;
      }),
    allowedOrigins: ['https://terminal.example'],
    allowInsecureLoopback: true,
    boundHostname: '127.0.0.1',
    slotFor,
    clock,
    records: store,
    workspaceIdFor: options.workspaceIdFor ?? ((subject) => `workspace-of-${subject}`),
    onRecordError: (report) => {
      reports.push(report);
      failed.resolve();
      options.onRecordError?.(report);
    },
    recordedAt: () => new Date(Date.UTC(2026, 11, 11, 10, 0, (tick += 1))),
    ...(options.hostIncarnation === undefined ? {} : { hostIncarnation: options.hostIncarnation }),
  });
  function client(subject = 'user-1', sessionId = SESSION_ONE, token = TICKET) {
    const socket = new FakeSocket(subject);
    const endpoint = new ClientEndpoint({ sessionId, requestedMode: 'interactive', token });
    const opened = server.handleOpen(socket);
    return {
      socket,
      async hello(): Promise<void> {
        await opened;
        const frame = endpoint.hello();
        if (!frame.ok) throw new Error('no hello');
        await server.handleMessage(socket, frame.value);
      },
      leave: () => server.handleClose(socket, 1001, ''),
      get closeCode(): number | undefined {
        return socket.closes[0];
      },
    };
  }
  return {
    server,
    store,
    clock,
    reports,
    failed: failed.promise,
    slot: slotFor,
    client,
    createdProcesses: () => created,
    queue(process: ScriptedProcess): ScriptedProcess {
      processes.push(process);
      return process;
    },
    started(sessionId = SESSION_ONE, subject = 'user-1') {
      return store.calls.find(
        (call) =>
          call.method === 'begin' &&
          call.key.sessionId === sessionId &&
          call.key.subject === subject,
      )?.phase;
    },
    async list(subject = 'user-1') {
      return store.inner.list(`workspace-of-${subject}`, subject);
    },
  };
}

type Rig = ReturnType<typeof rig>;

async function stateOf(subject: Rig, name: string, sessionId: string): Promise<string> {
  const fate = await subject.server.readFate(name, sessionId);
  return fate.state;
}

/** Attach one client and let its process exit on its own, so the session closes naturally. */
async function runToExit(
  subject: Rig,
  exitCode = 0,
  sessionId = SESSION_ONE,
  process?: ScriptedProcess,
) {
  const proc = process ?? subject.queue(scriptedProcess());
  const connection = subject.client('user-1', sessionId);
  await connection.hello();
  proc.stream.end();
  proc.exit(exitCode);
  await (subject.slot('user-1').current as { closed: Promise<unknown> }).closed;
  return { connection, proc };
}

describe('the write order (AC5)', () => {
  test('begin completes before the backend starts, and the record names launch facts only', async () => {
    const subject = rig({ hostIncarnation: 'incarnation-7' });
    const proc = subject.queue(scriptedProcess());
    const begin = gate(subject.store, 'begin');
    const connection = subject.client();
    const attaching = connection.hello();
    await begin.reached;
    await turns();
    const calls = (proc.backend as ScriptedBackend).calls.map((call) => call.call);
    expect(calls).not.toContain('start');
    expect(subject.store.count('begin')).toBe(1);
    begin.release();
    await attaching;
    proc.stream.end();
    proc.exit(0);
    await (subject.slot('user-1').current as { closed: Promise<unknown> }).closed;
    await subject.server.retryRecordWrites();
    expect((proc.backend as ScriptedBackend).calls.map((call) => call.call)[0]).toBe('start');
    expect(subject.started()).toEqual({
      mode: 'pty',
      profileId: 'shell',
      dimensions: { columns: 80, rows: 24 },
      grant: 'interactive',
      startedAt: '2026-12-11T10:00:01.000Z',
      hostIncarnation: 'incarnation-7',
    });
    const [record] = await subject.list();
    expect(record?.key).toEqual({
      workspaceId: 'workspace-of-user-1',
      subject: 'user-1',
      sessionId: SESSION_ONE,
    });
    expect(record?.closed?.cause).toBe('process-exit');
  });

  test('a canary in the launch environment, arguments, ticket and output appears in no record', async () => {
    const launch = {
      ...LAUNCH,
      profile: {
        ...LAUNCH.profile,
        argumentList: ['--token', CANARY],
        environment: { PATH: '/usr/bin:/bin', SECRET_TOKEN: CANARY },
      },
    };
    const subject = rig({
      authorize: () => ({ allowed: true, grant: 'interactive', launch }),
    });
    const proc = subject.queue(scriptedProcess());
    const connection = subject.client('user-1', SESSION_ONE, CANARY);
    await connection.hello();
    proc.stream.push(new TextEncoder().encode(`output ${CANARY}`));
    await subject.slot('user-1').current?.dispose();
    await subject.server.retryRecordWrites();
    const records = await subject.list();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain(CANARY);
    expect(Object.keys(records[0] ?? {}).toSorted()).toEqual([
      'closed',
      'key',
      'started',
      'version',
    ]);
    expect(Object.keys(records[0]?.started ?? {}).toSorted()).toEqual([
      'dimensions',
      'grant',
      'mode',
      'profileId',
      'startedAt',
    ]);
    expect(Object.keys(records[0]?.closed ?? {}).toSorted()).toEqual([
      'cause',
      'cleanup',
      'closedAt',
      'drain',
      'process',
      'quarantined',
      'usage',
    ]);
    expect(subject.reports).toEqual([]);
  });

  test('a rejected begin closes 1013, starts nothing, and writes no closed record', async () => {
    const subject = rig();
    const proc = subject.queue(scriptedProcess());
    failOnce(subject.store, 'begin', 'disk full');
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1013);
    expect((proc.backend as ScriptedBackend).calls.map((call) => call.call)).not.toContain('start');
    await subject.server.retryRecordWrites();
    expect(subject.store.count('finish')).toBe(0);
    expect(await subject.list()).toEqual([]);
    // The slot is free again for a session with a fresh identity.
    const next = subject.client('user-1', SESSION_TWO);
    await next.hello();
    expect(next.closeCode).toBeUndefined();
    expect(subject.slot('user-1').current?.sessionId).toBe(SESSION_TWO);
  });

  test('an existing key closes 1008, starts nothing, and never touches the record that exists (IDN-6)', async () => {
    const subject = rig();
    const proc = subject.queue(scriptedProcess());
    await subject.store.inner.begin(keyOf(SESSION_ONE, 'user-1', 'workspace-of-user-1'), {
      mode: 'pipe',
      profileId: 'earlier',
      dimensions: { columns: 80, rows: 24 },
      grant: 'read-only',
      startedAt: '2026-12-10T10:00:00.000Z',
    });
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1008);
    expect((proc.backend as ScriptedBackend).calls.map((call) => call.call)).not.toContain('start');
    await subject.server.retryRecordWrites();
    expect(subject.store.count('finish')).toBe(0);
    const [record] = await subject.list();
    expect(record?.started.profileId).toBe('earlier');
    expect(record?.closed).toBeUndefined();
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
  });

  test('a workspace mapping that throws or answers with an unusable value closes 1013 before authorize', async () => {
    for (const workspaceIdFor of [
      (): string => {
        throw new Error('no such tenant');
      },
      () => '',
      () => 'w'.repeat(300),
      () => 7 as unknown as string,
    ]) {
      let authorized = 0;
      const subject = rig({
        workspaceIdFor,
        authorize: () => {
          authorized += 1;
          return { allowed: true, grant: 'interactive', launch: LAUNCH };
        },
      });
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode).toBe(1013);
      expect(authorized).toBe(0);
      expect(subject.createdProcesses()).toBe(0);
      expect(subject.store.calls).toEqual([]);
    }
  });

  test('the server needs records and workspaceIdFor together, or neither', () => {
    const base = {
      host: {
        authenticate: () => ({ ok: false as const, denial: 'unauthenticated' as const }),
        authorize: () => ({ allowed: false as const, denial: 'forbidden' as const }),
      },
      createProcess: () => scriptedProcess().hosted,
      allowedOrigins: ['https://terminal.example'],
      slotFor: () => new SessionSlot(),
    };
    const records = new MemorySessionRecordStore();
    expect(() => createTerminalWebSocketServer({ ...base, records })).toThrow(TypeError);
    expect(() => createTerminalWebSocketServer({ ...base, workspaceIdFor: () => 'w' })).toThrow(
      TypeError,
    );
    expect(() =>
      createTerminalWebSocketServer({
        ...base,
        records: {} as SessionRecordStore,
        workspaceIdFor: () => 'w',
      }),
    ).toThrow(TypeError);
    expect(() => createTerminalWebSocketServer(base)).not.toThrow();
  });

  test('a server without records answers readFate and retryRecordWrites with a TypeError', async () => {
    const server = createTerminalWebSocketServer({
      host: {
        authenticate: () => ({ ok: false, denial: 'unauthenticated' }),
        authorize: () => ({ allowed: false, denial: 'forbidden' }),
      },
      createProcess: () => scriptedProcess().hosted,
      allowedOrigins: ['https://terminal.example'],
      slotFor: () => new SessionSlot(),
    });
    expect(await rejectionOf(server.readFate('user-1', SESSION_ONE))).toBeInstanceOf(TypeError);
    expect(await rejectionOf(server.retryRecordWrites())).toBeInstanceOf(TypeError);
  });
});

describe('the interleaving matrix (AC6)', () => {
  test('the client leaves during authorize: no process, no slot, no record', async () => {
    const decision = createDeferred<Authorization>();
    const reached = createDeferred<void>();
    const subject = rig({
      authorize: () => {
        reached.resolve();
        return decision.promise;
      },
    });
    const connection = subject.client();
    const attaching = connection.hello();
    await reached.promise;
    await connection.leave();
    decision.resolve({ allowed: true, grant: 'interactive', launch: LAUNCH });
    await attaching;
    await turns();
    expect(subject.createdProcesses()).toBe(0);
    expect(subject.store.calls).toEqual([]);
    expect(subject.slot('user-1').current).toBeUndefined();
  });

  test('the client leaves during begin: the started record is closed out, and nothing starts', async () => {
    const subject = rig();
    const proc = subject.queue(scriptedProcess());
    const begin = gate(subject.store, 'begin');
    const connection = subject.client();
    const attaching = connection.hello();
    await begin.reached;
    await connection.leave();
    begin.release();
    await attaching;
    expect(await subject.server.retryRecordWrites()).toBe(0);
    expect((proc.backend as ScriptedBackend).calls.map((call) => call.call)).not.toContain('start');
    const [record] = await subject.list();
    expect(record?.closed?.cause).toBe('host-dispose');
    expect(record?.closed?.process).toEqual({ kind: 'failed', reason: 'closed-during-startup' });
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'failed-to-start',
      reason: 'closed-during-startup',
    });
    // Released: a replacement is admitted.
    const next = subject.client('user-1', SESSION_TWO);
    await next.hello();
    expect(subject.slot('user-1').current?.sessionId).toBe(SESSION_TWO);
  });

  test('begin rejects after the client left: no record exists and none is written', async () => {
    const subject = rig();
    const begin = gate(subject.store, 'begin');
    const connection = subject.client();
    const attaching = connection.hello();
    await begin.reached;
    await connection.leave();
    begin.fail('disk full');
    await attaching;
    await subject.server.retryRecordWrites();
    expect(subject.store.count('finish')).toBe(0);
    expect(await subject.list()).toEqual([]);
  });

  test('the slot refuses after authorize: begin never runs and no started record is left', async () => {
    const subject = rig();
    const first = subject.client('user-1', SESSION_ONE);
    await first.hello();
    const second = subject.client('user-1', SESSION_TWO);
    await second.hello();
    expect(second.closeCode).toBe(1013);
    expect(subject.store.count('begin')).toBe(1);
    expect(subject.createdProcesses()).toBe(2);
    expect(subject.store.calls.some((call) => call.key.sessionId === SESSION_TWO)).toBe(false);
    expect(await subject.server.readFate('user-1', SESSION_TWO)).toEqual({ state: 'not-found' });
  });

  test('finish rejects: the outcome stands, the host is told, the fate is unknown and the slot stays quarantined until a retry succeeds', async () => {
    const subject = rig();
    failOnce(subject.store, 'finish', 'disk full');
    const { connection } = await runToExit(subject, 3);
    await subject.failed;
    expect(subject.reports).toHaveLength(1);
    expect(subject.reports[0]?.key).toEqual({
      workspaceId: 'workspace-of-user-1',
      subject: 'user-1',
      sessionId: SESSION_ONE,
    });
    expect(subject.reports[0]?.error).toEqual(new Error('disk full'));
    const summary = await (
      subject.slot('user-1').current as { closed: Promise<{ cleanup: string; process: unknown }> }
    ).closed;
    expect(summary.cleanup).toBe('complete');
    expect(summary.process).toEqual({ kind: 'exited', exitCode: 3, signal: null });
    expect(connection.closeCode).toBe(1000);
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
    const blocked = subject.client('user-1', SESSION_TWO);
    await blocked.hello();
    expect(blocked.closeCode).toBe(1008);
    expect(await subject.server.retryRecordWrites()).toBe(0);
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'exited',
      exitCode: 3,
      signal: null,
    });
    const admitted = subject.client('user-1', SESSION_THREE);
    await admitted.hello();
    expect(admitted.closeCode).toBeUndefined();
    expect(subject.slot('user-1').current?.sessionId).toBe(SESSION_THREE);
  });

  test('the slot is held from admission: a hello arriving between the close and the record is not admitted', async () => {
    const subject = rig();
    const finish = gate(subject.store, 'finish');
    await runToExit(subject);
    await finish.reached;
    const early = subject.client('user-1', SESSION_TWO);
    await early.hello();
    expect(early.closeCode).toBe(1013);
    finish.release();
    expect(await subject.server.retryRecordWrites()).toBe(0);
  });

  test('finish repeated identically is accepted: a retry after a lost acknowledgement replays the same record', async () => {
    const subject = rig();
    let lost = false;
    subject.store.after.finish = () => {
      if (lost) return;
      lost = true;
      throw new Error('the acknowledgement was lost');
    };
    await runToExit(subject);
    await subject.failed;
    expect(await subject.server.retryRecordWrites()).toBe(0);
    const finishes = subject.store.calls.filter((call) => call.method === 'finish');
    expect(finishes).toHaveLength(2);
    expect(finishes[1]?.phase).toBe(finishes[0]?.phase);
    expect(subject.reports).toHaveLength(1);
    const next = subject.client('user-1', SESSION_TWO);
    await next.hello();
    expect(next.closeCode).toBeUndefined();
  });

  test('finish repeated differently conflicts: the first record stands and the slot stays quarantined', async () => {
    const subject = rig();
    let written = false;
    subject.store.before.finish = async (key) => {
      if (written) return;
      written = true;
      await subject.store.inner.finish(
        key,
        closed({ cause: 'host-stop', process: { kind: 'running' } }),
      );
    };
    await runToExit(subject);
    await subject.failed;
    const error = subject.reports[0]?.error;
    expect(error).toBeInstanceOf(SessionRecordError);
    expect((error as SessionRecordError).code).toBe('write-refused');
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'killed-by-cleanup',
      cause: 'host-stop',
    });
    expect(await subject.server.retryRecordWrites()).toBe(1);
    expect(subject.reports).toHaveLength(2);
    const blocked = subject.client('user-1', SESSION_TWO);
    await blocked.hello();
    expect(blocked.closeCode).toBe(1008);
  });

  test('readFate during begin reads not-found, and during finish reads unknown, never an error', async () => {
    const subject = rig();
    const begin = gate(subject.store, 'begin');
    const connection = subject.client();
    const attaching = connection.hello();
    await begin.reached;
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({ state: 'not-found' });
    begin.release();
    await attaching;
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
    const finish = gate(subject.store, 'finish');
    subject.slot('user-1').current?.dispose();
    await finish.reached;
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
    finish.release();
    await subject.server.retryRecordWrites();
    expect(await stateOf(subject, 'user-1', SESSION_ONE)).toBe('killed-by-cleanup');
  });

  test('eviction during begin: the evicted key reads not-found only once the new record exists', async () => {
    const subject = rig({ retainPerSubject: 1 });
    await runToExit(subject);
    await subject.server.retryRecordWrites();
    expect(await stateOf(subject, 'user-1', SESSION_ONE)).toBe('exited');
    const begin = gate(subject.store, 'begin');
    const next = subject.client('user-1', SESSION_TWO);
    const attaching = next.hello();
    await begin.reached;
    expect(await stateOf(subject, 'user-1', SESSION_ONE)).toBe('exited');
    begin.release();
    await attaching;
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({ state: 'not-found' });
    expect(await subject.server.readFate('user-1', SESSION_TWO)).toEqual({
      state: 'unknown',
      reason: 'no-final-record',
    });
  });

  test('an onRecordError that throws never breaks teardown', async () => {
    const subject = rig({
      onRecordError: () => {
        throw new Error('the host callback broke');
      },
    });
    failOnce(subject.store, 'finish', 'disk full');
    await runToExit(subject);
    await subject.failed;
    expect(await subject.server.retryRecordWrites()).toBe(0);
    await subject.server.close();
  });

  test('close waits for a final record still being written', async () => {
    const subject = rig();
    const finish = gate(subject.store, 'finish');
    await runToExit(subject);
    await finish.reached;
    let closing = false;
    const done = subject.server.close().then(() => {
      closing = true;
    });
    await turns();
    expect(closing).toBe(false);
    finish.release();
    await done;
    expect(closing).toBe(true);
    const [record] = await subject.list();
    expect(record?.closed?.cause).toBe('process-exit');
  });

  test('server.close() during begin waits for the started record and the closed record that follows', async () => {
    const subject = rig();
    subject.queue(scriptedProcess());
    const begin = gate(subject.store, 'begin');
    const connection = subject.client();
    const attaching = connection.hello();
    await begin.reached;
    let closing = false;
    const done = subject.server.close().then(() => {
      closing = true;
    });
    await turns();
    expect(closing).toBe(false);
    begin.release();
    await done;
    await attaching;
    expect(closing).toBe(true);
    const [record] = await subject.list();
    expect(record?.closed?.cause).toBe('host-dispose');
    expect(subject.store.count('finish')).toBe(1);
    expect(subject.reports).toEqual([]);
  });

  test('retryRecordWrites resolves while another subject keeps a recorded session attached', async () => {
    const subject = rig();
    subject.queue(scriptedProcess());
    const live = subject.client('user-2', SESSION_TWO);
    await live.hello();
    failOnce(subject.store, 'finish', 'disk full');
    await runToExit(subject);
    await subject.failed;
    expect(subject.slot('user-2').current?.snapshot.closed).toBe(false);
    expect(await subject.server.retryRecordWrites()).toBe(0);
    expect(subject.slot('user-2').current?.snapshot.closed).toBe(false);
  });

  test('a begin that rejects after the store committed is reported, like a finish that fails', async () => {
    const subject = rig();
    subject.queue(scriptedProcess());
    subject.store.after.begin = () => {
      subject.store.after.begin = undefined;
      throw new Error('the acknowledgement was lost');
    };
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1013);
    expect(subject.reports).toHaveLength(1);
    expect(subject.reports[0]?.key).toEqual({
      workspaceId: 'workspace-of-user-1',
      subject: 'user-1',
      sessionId: SESSION_ONE,
    });
    expect(subject.reports[0]?.error).toEqual(new Error('the acknowledgement was lost'));
    expect(subject.store.count('finish')).toBe(0);
  });

  test('a begin that rejects before the store committed is reported', async () => {
    const subject = rig();
    subject.queue(scriptedProcess());
    failOnce(subject.store, 'begin', 'disk full');
    const connection = subject.client();
    await connection.hello();
    expect(subject.reports).toHaveLength(1);
    expect(subject.reports[0]?.error).toEqual(new Error('disk full'));
  });
});

describe('who may read a fate (AC7)', () => {
  test('is keyed by the authenticated subject and workspace: another one reads not-found, never an error', async () => {
    const mapping = new Map([
      ['user-1', 'workspace-of-user-1'],
      ['user-2', 'workspace-of-user-2'],
    ]);
    const subject = rig({ workspaceIdFor: (name) => mapping.get(name) ?? 'unmapped' });
    await runToExit(subject);
    await subject.server.retryRecordWrites();
    expect(await stateOf(subject, 'user-1', SESSION_ONE)).toBe('exited');
    expect(await subject.server.readFate('user-2', SESSION_ONE)).toEqual({ state: 'not-found' });
    mapping.set('user-1', 'another-workspace');
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({ state: 'not-found' });
    mapping.set('user-1', 'workspace-of-user-1');
    expect(await stateOf(subject, 'user-1', SESSION_ONE)).toBe('exited');
  });

  test('a store outage rejects and is never answered as exited or not-found', async () => {
    const subject = rig();
    await runToExit(subject);
    await subject.server.retryRecordWrites();
    failOnce(subject.store, 'readFate', 'the store is down');
    const outage = await rejectionOf(subject.server.readFate('user-1', SESSION_ONE));
    expect(outage).toEqual(new Error('the store is down'));
    expect(await subject.server.readFate('user-1', SESSION_TWO)).toEqual({ state: 'not-found' });
  });

  test('refuses a malformed session identity or subject with a typed error', async () => {
    const subject = rig();
    for (const [name, sessionId] of [
      ['user-1', 'not-a-uuid'],
      ['user-1', SESSION_ONE.toUpperCase()],
      ['user-1', ''],
      ['', SESSION_ONE],
      ['a'.repeat(300), SESSION_ONE],
    ] as const) {
      const error = await subject.server.readFate(name, sessionId).then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
      expect(error).toBeInstanceOf(SessionRecordError);
    }
    expect(subject.store.count('readFate')).toBe(0);
  });
});

describe('what a backend reports and why a session ended (AC12)', () => {
  function withIdentity(
    proc: ScriptedProcess,
    report: ProcessBackend['processIdentity'],
  ): ScriptedProcess {
    const backend = Object.assign(Object.create(proc.backend) as ProcessBackend, {
      processIdentity: report,
    });
    return { ...proc, backend, hosted: { ...proc.hosted, backend } };
  }

  test('the closed record stores the identity and keeps the first close cause', async () => {
    const subject = rig();
    const proc = withIdentity(scriptedProcess(), () => identity({ pid: 77, processGroup: 77 }));
    subject.queue(proc);
    const connection = subject.client();
    await connection.hello();
    const session = subject.slot('user-1').current;
    void session?.stop();
    void session?.dispose();
    void session?.revokeAuthorization();
    await session?.closed;
    await subject.server.retryRecordWrites();
    const [record] = await subject.list();
    expect(record?.closed?.cause).toBe('host-stop');
    expect(record?.closed?.processIdentity).toEqual(identity({ pid: 77, processGroup: 77 }));
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'killed-by-cleanup',
      cause: 'host-stop',
    });
  });

  test('an identity with no start time is not recorded', async () => {
    const subject = rig();
    const { pidStartedAt: _dropped, ...partial } = identity();
    subject.queue(
      withIdentity(scriptedProcess(), () => partial as unknown as ReturnType<typeof identity>),
    );
    const connection = subject.client();
    await connection.hello();
    await subject.slot('user-1').current?.dispose();
    await subject.server.retryRecordWrites();
    const [record] = await subject.list();
    expect(record?.closed).toBeDefined();
    expect(record?.closed && 'processIdentity' in record.closed).toBe(false);
  });

  test('a process that fails to start reads failed-to-start with the start failure code', async () => {
    const subject = rig();
    subject.queue(scriptedProcess({ startFailure: 'spawn-failed' }));
    const connection = subject.client();
    await connection.hello();
    await (subject.slot('user-1').current as { closed: Promise<unknown> }).closed;
    await subject.server.retryRecordWrites();
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'failed-to-start',
      reason: 'start-rejected',
      code: 'spawn-failed',
    });
  });

  test('a cleanup that is not complete reads unknown and quarantines the next hello', async () => {
    const subject = rig();
    const connection = subject.client();
    subject.queue(scriptedProcess({ cleanup: 'unknown' }));
    await connection.hello();
    await subject.slot('user-1').current?.dispose();
    await subject.server.retryRecordWrites();
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'unknown',
      reason: 'cleanup-not-complete',
      cleanup: 'unknown',
      quarantined: true,
    });
    const next = subject.client('user-1', SESSION_TWO);
    await next.hello();
    expect(next.closeCode).toBe(1008);
  });
});

// A reference so the unused import of Deferred does not hide a typing change.
export type { Deferred };
