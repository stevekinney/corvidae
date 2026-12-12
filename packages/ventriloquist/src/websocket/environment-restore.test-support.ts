import { yieldEventLoopTurn } from '@lostgradient/testing/wait-until';
import type { HostedProcess } from '../bun/process-types.ts';
import { ClientEndpoint } from '../protocol/client-endpoint.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import type { ScriptedBackend } from '../session/fixtures/scripted-backend.ts';
import {
  MemorySessionRecordStore,
  type SessionRecordStore,
} from '../session/session-record-store.ts';
import { SESSION_ONE } from '../session/session-record.test-support.ts';
import type { ExecutionKey, SessionClosed, SessionStarted } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import type { ServerSocket } from './websocket-server.ts';
import { createTerminalWebSocketServer } from './websocket-server.ts';
import type { Authorization, AuthorizationRequest, LaunchSnapshot } from './websocket-types.ts';
import { LAUNCH, TICKET, scriptedProcess, type ScriptedProcess } from './websocket.test-support.ts';

/** A turn-based negative window: load can delay what this proves absent, never cause it. */
export async function turns(count = 6): Promise<void> {
  // load-proof: a negative window: every caller asserts that something did not happen, and load can delay it but never cause it
  for (let turn = 0; turn < count; turn += 1) await yieldEventLoopTurn();
}

export class FakeSocket implements ServerSocket {
  readonly data: ServerSocket['data'];
  readonly closes: number[] = [];
  readyState = 1;
  binaryType?: string;

  constructor(subject: string) {
    this.data = { subject, expiresInMilliseconds: 3_600_000, profileId: 'shell' };
  }

  send(): number {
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

/** A memory store that counts every call, and that a test can make fail on `begin`. */
export class CountingStore implements SessionRecordStore {
  readonly inner = new MemorySessionRecordStore();
  readonly begun: SessionStarted[] = [];
  readonly finished: SessionClosed[] = [];
  failBegin: Error | undefined;

  async begin(key: ExecutionKey, started: SessionStarted) {
    this.begun.push(started);
    if (this.failBegin !== undefined) {
      const failure = this.failBegin;
      this.failBegin = undefined;
      throw failure;
    }
    return this.inner.begin(key, started);
  }
  async finish(key: ExecutionKey, closed: SessionClosed) {
    this.finished.push(closed);
    return this.inner.finish(key, closed);
  }
  attest: SessionRecordStore['attest'] = (key, attestation) => this.inner.attest(key, attestation);
  readFate: SessionRecordStore['readFate'] = (key) => this.inner.readFate(key);
}

export type RestoreRigOptions = {
  /** The launch the host decides for each `authorize`. Defaults to the plain test launch. */
  readonly launch?: (request: AuthorizationRequest) => LaunchSnapshot | Promise<LaunchSnapshot>;
  /** The host's environment check. Omit it for a server with no `verifyEnvironment` at all. */
  readonly verifyEnvironment?: (reference: string) => boolean | Promise<boolean>;
};

/** A recording server over a counting store, the scripted backend and a verifier that logs its calls. */
export function restoreRig(options: RestoreRigOptions = {}) {
  const clock = new ManualClock();
  const store = new CountingStore();
  const slots = new Map<string, SessionSlot>();
  const processes: ScriptedProcess[] = [];
  const created: ScriptedProcess[] = [];
  const verified: string[] = [];
  const slotFor = (subject: string): SessionSlot => {
    let slot = slots.get(subject);
    if (slot === undefined) {
      slot = new SessionSlot();
      slots.set(subject, slot);
    }
    return slot;
  };
  const { verifyEnvironment } = options;
  const server = createTerminalWebSocketServer({
    host: {
      authenticate: () => ({ ok: false, denial: 'unauthenticated' }),
      authorize: async (request): Promise<Authorization> => ({
        allowed: true,
        grant: 'interactive',
        launch: (await options.launch?.(request)) ?? LAUNCH,
      }),
    },
    createProcess: (): HostedProcess => {
      const next = processes.shift() ?? scriptedProcess();
      created.push(next);
      return next.hosted;
    },
    allowedOrigins: ['https://terminal.example'],
    allowInsecureLoopback: true,
    boundHostname: '127.0.0.1',
    slotFor,
    clock,
    records: store,
    workspaceIdFor: (subject) => `workspace-of-${subject}`,
    recordedAt: () => new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
    ...(verifyEnvironment === undefined
      ? {}
      : {
          verifyEnvironment: (reference: string) => {
            verified.push(reference);
            return verifyEnvironment(reference);
          },
        }),
  });
  function client(subject = 'user-1', sessionId = SESSION_ONE) {
    const socket = new FakeSocket(subject);
    const endpoint = new ClientEndpoint({ sessionId, requestedMode: 'interactive', token: TICKET });
    const opened = server.handleOpen(socket);
    return {
      socket,
      /** Send the hello and wait until the host has finished deciding it. */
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
    verified,
    created,
    slot: slotFor,
    client,
    queue(process: ScriptedProcess): ScriptedProcess {
      processes.push(process);
      return process;
    },
    /** The backend calls a scripted process saw, in order. */
    callsOf: (process: ScriptedProcess): string[] =>
      (process.backend as ScriptedBackend).calls.map((call) => call.call),
    async list(subject = 'user-1') {
      return store.inner.list(`workspace-of-${subject}`, subject);
    },
    /** Let the process of the session in `subject`'s slot end on its own and its final record land. */
    async finishSession(process: ScriptedProcess, subject = 'user-1'): Promise<void> {
      const session = slotFor(subject).current;
      process.stream.end();
      process.exit(0);
      await session?.closed;
      await server.retryRecordWrites();
    },
  };
}

export type RestoreRig = ReturnType<typeof restoreRig>;
