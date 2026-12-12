import { describe, expect, test } from 'bun:test';

import type { HostedProcess } from '../bun/process-types.ts';
import { ClientEndpoint } from '../protocol/client-endpoint.ts';
import { describeFailure } from '../protocol/failure-table.ts';
import type { ServerMessage } from '../protocol/messages.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import {
  MemorySessionRecordStore,
  type SessionRecordStore,
} from '../session/session-record-store.ts';
import type { ExecutionKey, SessionClosed } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import { flush } from '../session/session.test-support.ts';
import type { Session } from '../session/session.ts';
import { createBunProcessFactory } from './bun-process-factory.ts';
import { SessionRecorder } from './session-recorder.ts';
import { TerminalConnection, type TerminalSocket } from './terminal-connection.ts';
import { resolveWebSocketLimits } from './websocket-limits.ts';
import type { LaunchSnapshot, RecordErrorReport } from './websocket-types.ts';
import {
  LAUNCH,
  SESSION_IDENTIFIER,
  TICKET,
  scriptedProcess,
  type ScriptedProcessOptions,
} from './websocket.test-support.ts';

const CANARY = 'sk-canary-environment-b41f';
const MOUNTS = [
  {
    id: 'workspace',
    source: { kind: 'directory', path: '/srv/workspace' },
    target: '/workspace',
    access: 'read-write',
    lifetime: 'session',
  },
] as const;

class FakeSocket implements TerminalSocket {
  readonly data = { subject: 'user-1', expiresInMilliseconds: 3_600_000, profileId: 'shell' };
  readonly sent: (string | Uint8Array)[] = [];
  readonly closes: { readonly code: number; readonly reason: string | undefined }[] = [];
  readyState = 1;

  send(frame: string | Uint8Array): number {
    this.sent.push(frame);
    return 1;
  }
  ping(): number {
    return 1;
  }
  close(code?: number, reason?: string): void {
    this.closes.push({ code: code ?? 1005, reason });
    this.readyState = 3;
  }
  getBufferedAmount(): number {
    return 0;
  }
}

/** A store whose final write fails until a test lets it through, so `onRecordError` is reached. */
class FailingFinishStore extends MemorySessionRecordStore {
  failing = true;
  override async finish(key: ExecutionKey, phase: SessionClosed) {
    if (this.failing) throw new Error('disk full');
    return super.finish(key, phase);
  }
}

type RigOptions = {
  readonly launch?: LaunchSnapshot;
  readonly process?: ScriptedProcessOptions;
  readonly createProcess?: (launch: LaunchSnapshot) => HostedProcess;
  readonly store?: SessionRecordStore;
  readonly onRecordError?: (report: RecordErrorReport) => void;
  readonly slot?: SessionSlot;
};

/**
 * The host's seam for an abort signal (OC-9): the signal is on `SessionOptions` only, so a host
 * that builds the slot adds it to every session the slot creates.
 */
class SignalSlot extends SessionSlot {
  readonly controller = new AbortController();
  override create(
    options: Parameters<SessionSlot['create']>[0],
  ): ReturnType<SessionSlot['create']> {
    return super.create({ ...options, signal: this.controller.signal });
  }
}

function rig(options: RigOptions = {}) {
  const socket = new FakeSocket();
  const clock = new ManualClock();
  const slot = options.slot ?? new SessionSlot();
  const process = scriptedProcess(options.process);
  const created: LaunchSnapshot[] = [];
  const recorder =
    options.store === undefined
      ? undefined
      : new SessionRecorder({
          records: options.store,
          workspaceIdFor: (subject) => `workspace-of-${subject}`,
          onRecordError: options.onRecordError,
          hostIncarnation: undefined,
          recordedAt: () => new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
        });
  const connection = new TerminalConnection(
    socket,
    {
      host: {
        authenticate: () => ({ ok: false, denial: 'unauthenticated' }),
        authorize: () => ({
          allowed: true,
          grant: 'interactive',
          launch: options.launch ?? LAUNCH,
        }),
      },
      createProcess: (launch) => {
        created.push(launch);
        return options.createProcess?.(launch) ?? process.hosted;
      },
      clock,
      limits: resolveWebSocketLimits(),
      slotFor: () => slot,
      ...(recorder === undefined ? {} : { recorder }),
    },
    () => undefined,
  );
  const client = new ClientEndpoint({
    sessionId: SESSION_IDENTIFIER,
    requestedMode: 'interactive',
    token: TICKET,
  });
  return {
    socket,
    clock,
    slot,
    process,
    created,
    connection,
    recorder,
    async hello(): Promise<void> {
      connection.open();
      const frame = client.hello();
      if (!frame.ok) throw new Error('no hello');
      await connection.receive(frame.value);
    },
    session: (): Session => slot.current as Session,
    messages(): ServerMessage[] {
      const reader = new ClientEndpoint({
        sessionId: SESSION_IDENTIFIER,
        requestedMode: 'interactive',
        token: TICKET,
      });
      reader.hello();
      const decoded: ServerMessage[] = [];
      for (const frame of socket.sent) {
        const result = reader.receive(frame);
        if (result.ok) decoded.push(result.value);
      }
      return decoded;
    },
  };
}

/** A frame as the text a reader would search: a binary frame decoded, never listed as numbers. */
function text(frame: string | Uint8Array): string {
  return typeof frame === 'string' ? frame : new TextDecoder().decode(frame);
}

function kinds(messages: readonly ServerMessage[]): string[] {
  return messages.map((message) => message.kind);
}

function backendCalls(subject: ReturnType<typeof rig>): string[] {
  return (subject.process.backend as unknown as { calls: { call: string }[] }).calls.map(
    (call) => call.call,
  );
}

describe('a launch the backend cannot honor starts no process (AC3)', () => {
  const refused = describeFailure('unsupported-runtime').closeCode;

  test.each([
    ['mounts on a backend that does not state supportsMounts', { mounts: MOUNTS }, {}],
    [
      'mounts on a backend that states supportsMounts: false',
      { mounts: MOUNTS },
      { supportsMounts: false },
    ],
    ['a limit no one enforces', { limits: { cpuMilliseconds: 1_000 } }, {}],
    [
      'a limit the backend does not list, beside one it does',
      { limits: { cpuMilliseconds: 1_000, memoryBytes: 4_096 } },
      { enforcedLimits: ['cpuMilliseconds'] },
    ],
    [
      'mounts, with every limit listed',
      { mounts: MOUNTS, limits: { processCount: 4 } },
      { enforcedLimits: ['processCount'] },
    ],
  ] as const)('%s', async (_name, declared, backend) => {
    const subject = rig({ launch: { ...LAUNCH, ...declared }, process: backend });
    await subject.hello();
    await subject.session().closed;
    expect(subject.messages().map((message) => message.kind)).toEqual(['attachment-error']);
    expect(subject.messages()[0]).toMatchObject({
      kind: 'attachment-error',
      code: 'unsupported-runtime',
    });
    expect(subject.socket.closes.map((close) => close.code)).toEqual([refused]);
    expect(backendCalls(subject)).toEqual(['cleanup']);
    expect(subject.process.cleanups).toBe(1);
    expect(subject.session().startFailureCode).toBe('unsupported-runtime');
  });

  test('the refusal is recorded: the record says the process failed to start, and why', async () => {
    const store = new MemorySessionRecordStore();
    const subject = rig({ launch: { ...LAUNCH, mounts: MOUNTS }, store });
    await subject.hello();
    await subject.session().closed;
    await subject.recorder?.settled();
    const fate = await subject.recorder?.readFate('user-1', SESSION_IDENTIFIER);
    expect(fate).toEqual({
      state: 'failed-to-start',
      reason: 'start-rejected',
      code: 'unsupported-runtime',
    });
    expect(backendCalls(subject)).not.toContain('start');
  });

  test('a backend that supports mounts and lists its limits starts, and the client attaches', async () => {
    const subject = rig({
      launch: {
        ...LAUNCH,
        mounts: MOUNTS,
        limits: { cpuMilliseconds: 1_000, wallClockMilliseconds: 60_000, totalOutputBytes: 1_024 },
      },
      process: { supportsMounts: true, enforcedLimits: ['cpuMilliseconds'] },
    });
    await subject.hello();
    expect(kinds(subject.messages())).toEqual(['capabilities']);
    expect(backendCalls(subject)).toEqual(['start']);
    expect(subject.socket.closes).toEqual([]);
    await subject.session().stop();
  });

  test('the core limits need no listing by the backend', async () => {
    const subject = rig({
      launch: { ...LAUNCH, limits: { wallClockMilliseconds: 60_000, totalOutputBytes: 1_024 } },
    });
    await subject.hello();
    expect(kinds(subject.messages())).toEqual(['capabilities']);
    expect(backendCalls(subject)).toEqual(['start']);
    await subject.session().stop();
  });

  // spawn-free: the session refuses the launch before the helper's backend can start, so nothing spawns
  test('the Bun helpers state they mount nothing, so a launch with mounts is refused before any spawn', async () => {
    const hosted = createBunProcessFactory()({ ...LAUNCH, mounts: MOUNTS });
    expect(hosted.backend.supportsMounts).toBe(false);
    expect(hosted.backend.enforcedLimits).toEqual([]);
    const pipe = createBunProcessFactory()({ ...LAUNCH, mode: 'pipe' });
    expect(pipe.backend.supportsMounts).toBe(false);
    const subject = rig({
      launch: { ...LAUNCH, mounts: MOUNTS },
      createProcess: (launch) => createBunProcessFactory()(launch),
    });
    await subject.hello();
    await subject.session().closed;
    expect(subject.messages()[0]).toMatchObject({ code: 'unsupported-runtime' });
    expect(subject.session().startFailureCode).toBe('unsupported-runtime');
  });
});

describe('the launch is validated, copied and frozen (AC1, AC2)', () => {
  test('a mount array the host mutates after the launch changes nothing', async () => {
    const source = { kind: 'directory', path: '/srv/workspace' };
    const mount = {
      id: 'workspace',
      source,
      target: '/workspace',
      access: 'read-write',
      lifetime: 'session',
    };
    const mounts = [mount];
    const limits = { wallClockMilliseconds: 60_000 };
    const subject = rig({
      launch: { ...LAUNCH, mounts: mounts as never, limits },
      process: { supportsMounts: true },
    });
    await subject.hello();
    const [launch] = subject.created;
    const before = JSON.stringify(launch);
    mounts.push({ ...mount, id: 'late', target: '/late' });
    mount.target = '/etc';
    source.path = '/etc';
    limits.wallClockMilliseconds = 1;
    expect(JSON.stringify(launch)).toBe(before);
    expect(launch?.mounts).toHaveLength(1);
    expect(Object.isFrozen(launch)).toBe(true);
    expect(Object.isFrozen(launch?.mounts)).toBe(true);
    expect(Object.isFrozen(launch?.mounts?.[0])).toBe(true);
    expect(Object.isFrozen(launch?.mounts?.[0]?.source)).toBe(true);
    expect(Object.isFrozen(launch?.limits)).toBe(true);
    expect(subject.connection.launch).toBe(launch);
    await subject.session().stop();
  });

  test.each([
    ['a relative mount target', { mounts: [{ ...MOUNTS[0], target: `workspace-${CANARY}` }] }],
    ['an s3 mount source', { mounts: [{ ...MOUNTS[0], source: { kind: 's3', path: '/b' } }] }],
    ['mounts that are not an array', { mounts: 'workspace' }],
    ['a null mounts', { mounts: null }],
    ['a NaN limit', { limits: { wallClockMilliseconds: Number.NaN } }],
    ['an unknown limit', { limits: { diskBytes: 5 } }],
    ['duplicate step names', { cleanupSteps: [step('a'), step('a')] }],
    ['a step with no function', { cleanupSteps: [{ name: 'a', run: CANARY }] }],
  ] as const)('%s closes the socket and starts nothing', async (_name, declared) => {
    const subject = rig({ launch: { ...LAUNCH, ...declared } as never });
    await subject.hello();
    expect(subject.created).toEqual([]);
    expect(subject.slot.current).toBeUndefined();
    expect(subject.socket.closes).toEqual([{ code: 1011, reason: undefined }]);
    expect(subject.socket.sent).toEqual([]);
    expect(subject.connection.launch).toBeUndefined();
    expect(JSON.stringify(subject.socket.closes)).not.toContain(CANARY);
  });
});

function step(name: string, run: () => unknown = () => undefined) {
  return { name, run } as never;
}

describe('a limit or an abort close is the cleanup result and a normal close (AC8)', () => {
  test('the wall-clock limit', async () => {
    const subject = rig({ launch: { ...LAUNCH, limits: { wallClockMilliseconds: 1_000 } } });
    await subject.hello();
    subject.clock.advance(1_000);
    const summary = await subject.session().closed;
    expect(summary.cause).toBe('deadline-exceeded');
    expect(subject.messages()).toMatchObject([
      { kind: 'capabilities' },
      { kind: 'cleanup-result' },
    ]);
    expect(subject.socket.closes.map((close) => close.code)).toEqual([1000]);
  });

  test('the output-byte limit delivers up to the limit and then closes the same way', async () => {
    const subject = rig({ launch: { ...LAUNCH, limits: { totalOutputBytes: 5 } } });
    await subject.hello();
    subject.process.stream.push(new Uint8Array(6).fill(0x61));
    const summary = await subject.session().closed;
    expect(summary.cause).toBe('output-limit-exceeded');
    const messages = subject.messages();
    expect(kinds(messages)).toEqual(['capabilities', 'output', 'cleanup-result']);
    expect(messages[1]).toMatchObject({ kind: 'output', payload: new Uint8Array(5).fill(0x61) });
    expect(subject.socket.closes.map((close) => close.code)).toEqual([1000]);
  });

  test('an abort through the host slot closes the same way, with the reason never sent', async () => {
    const slot = new SignalSlot();
    const subject = rig({ slot });
    await subject.hello();
    slot.controller.abort(new Error(`reason holding ${CANARY}`));
    const summary = await subject.session().closed;
    expect(summary.cause).toBe('aborted');
    expect(subject.messages()).toMatchObject([
      { kind: 'capabilities' },
      { kind: 'cleanup-result' },
    ]);
    expect(subject.socket.closes.map((close) => close.code)).toEqual([1000]);
    expect(JSON.stringify(subject.socket.sent.map(text))).not.toContain(CANARY);
    expect(JSON.stringify(subject.socket.closes)).not.toContain(CANARY);
  });

  test('the frame search finds a canary that is sent (a positive control for the searches above)', async () => {
    const subject = rig();
    await subject.hello();
    subject.process.stream.push(new TextEncoder().encode(CANARY));
    await flush();
    await subject.session().stop();
    expect(JSON.stringify(subject.socket.sent.map(text))).toContain(CANARY);
  });

  test('a signal aborted before the connection starts runs no process', async () => {
    const slot = new SignalSlot();
    slot.controller.abort();
    const subject = rig({ slot });
    await subject.hello();
    const summary = await subject.session().closed;
    expect(summary.cause).toBe('aborted');
    expect(subject.created.length).toBe(1);
    expect(backendCalls(subject)).not.toContain('start');
  });

  test('the frames are the ones a host stop produces: a limit adds no message kind', async () => {
    const stopped = rig();
    await stopped.hello();
    await stopped.session().stop();
    const limited = rig({ launch: { ...LAUNCH, limits: { wallClockMilliseconds: 1_000 } } });
    await limited.hello();
    limited.clock.advance(1_000);
    await limited.session().closed;
    expect(kinds(limited.messages())).toEqual(kinds(stopped.messages()));
    expect(limited.socket.closes.map((close) => close.code)).toEqual(
      stopped.socket.closes.map((close) => close.code),
    );
  });
});

describe('the record of a launch with limits and steps', () => {
  test('keeps the cause, the usage, and each step with the artifacts it returned', async () => {
    const store = new MemorySessionRecordStore();
    const subject = rig({
      launch: {
        ...LAUNCH,
        limits: { wallClockMilliseconds: 1_000 },
        cleanupSteps: [
          { name: 'capture', run: () => ['artifact://logs', 'artifact://report'] },
          { name: 'noop', run: () => undefined },
        ],
      },
      store,
    });
    await subject.hello();
    subject.clock.advance(1_000);
    await subject.session().closed;
    await subject.recorder?.settled();
    const [record] = await store.list('workspace-of-user-1', 'user-1');
    expect(record?.closed).toMatchObject({
      cause: 'deadline-exceeded',
      cleanup: 'complete',
      usage: { wallClockMilliseconds: 1_000, outputBytes: 0 },
      steps: [
        {
          name: 'capture',
          outcome: 'complete',
          artifacts: ['artifact://logs', 'artifact://report'],
        },
        { name: 'noop', outcome: 'complete' },
      ],
    });
    expect(await subject.recorder?.readFate('user-1', SESSION_IDENTIFIER)).toEqual({
      state: 'killed-by-cleanup',
      cause: 'deadline-exceeded',
    });
  });

  test('a failed step is recorded by name and outcome, and quarantines the slot', async () => {
    const store = new MemorySessionRecordStore();
    const subject = rig({
      launch: {
        ...LAUNCH,
        cleanupSteps: [
          { name: 'upload', run: () => Promise.reject(new Error(CANARY)) },
          { name: 'capture', run: () => ['artifact://logs'] },
        ],
      },
      store,
    });
    await subject.hello();
    await subject.session().stop();
    await subject.recorder?.settled();
    const [record] = await store.list('workspace-of-user-1', 'user-1');
    expect(record?.closed?.steps).toEqual([
      { name: 'upload', outcome: 'incomplete' },
      { name: 'capture', outcome: 'complete', artifacts: ['artifact://logs'] },
    ]);
    expect(record?.closed).toMatchObject({ cleanup: 'incomplete', quarantined: true });
    expect(JSON.stringify(record)).not.toContain(CANARY);
  });
});

describe('a secret in the launch lives only as long as the session (AC12)', () => {
  const secretLaunch: LaunchSnapshot = {
    ...LAUNCH,
    profile: {
      ...LAUNCH.profile,
      argumentList: ['--token', CANARY],
      environment: { PATH: '/usr/bin:/bin', SECRET_TOKEN: CANARY },
    },
    cleanupSteps: [{ name: 'upload', run: () => Promise.reject(new Error('upload failed')) }],
  };

  test('the connection and the session read undefined once the session has closed', async () => {
    const subject = rig({ launch: secretLaunch });
    expect(subject.connection.launch).toBeUndefined();
    await subject.hello();
    // While the session lives the launch is held, so that the reads below are not vacuous.
    expect(subject.connection.launch?.profile.environment['SECRET_TOKEN']).toBe(CANARY);
    expect(subject.session().launch?.cleanupSteps).toHaveLength(1);
    subject.process.stream.end();
    subject.process.exit(0);
    await subject.session().closed;
    expect(subject.connection.launch).toBeUndefined();
    expect(subject.session().launch).toBeUndefined();
  });

  test('the connection drops the launch when the client leaves and the session is disposed', async () => {
    const subject = rig({ launch: secretLaunch });
    await subject.hello();
    expect(subject.connection.launch).toBeDefined();
    await subject.connection.transportClosed();
    await subject.session().closed;
    expect(subject.connection.launch).toBeUndefined();
    expect(subject.session().launch).toBeUndefined();
  });

  test('the canary is in no summary, frame, error, close reason, error report or record', async () => {
    const store = new FailingFinishStore();
    const reports: RecordErrorReport[] = [];
    const subject = rig({
      launch: secretLaunch,
      store,
      onRecordError: (report) => reports.push(report),
    });
    await subject.hello();
    subject.process.stream.end();
    subject.process.exit(0);
    const summary = await subject.session().closed;
    await subject.recorder?.settled();
    // The final write failed, so `onRecordError` ran: the report it was handed is checked below.
    expect(reports.length).toBeGreaterThan(0);
    store.failing = false;
    expect(await subject.recorder?.retry()).toBe(0);
    const records = await store.list('workspace-of-user-1', 'user-1');
    expect(records).toHaveLength(1);

    const everything = {
      summary,
      frames: subject.socket.sent.map(text),
      closes: subject.socket.closes,
      reports: reports.map((report) => ({
        key: report.key,
        error: String(report.error),
        message: report.error instanceof Error ? report.error.message : undefined,
        name: report.error instanceof Error ? report.error.name : undefined,
      })),
      records,
      fate: await subject.recorder?.readFate('user-1', SESSION_IDENTIFIER),
    };
    expect(JSON.stringify(everything)).not.toContain(CANARY);
    expect(summary.steps).toEqual([{ name: 'upload', outcome: 'incomplete' }]);
  });

  test('a launch the server refuses leaks nothing either', async () => {
    const subject = rig({
      launch: {
        ...secretLaunch,
        mounts: [{ ...MOUNTS[0], target: `relative-${CANARY}` }],
      },
    });
    await subject.hello();
    expect(JSON.stringify([subject.socket.sent.map(text), subject.socket.closes])).not.toContain(
      CANARY,
    );
    expect(subject.connection.launch).toBeUndefined();
  });
});
