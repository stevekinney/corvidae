import type { CleanupOutcome } from '../protocol/messages.ts';
import { encodeUtf8 } from '../protocol/utf8.ts';
import type { CleanupStep } from '../session/cleanup-steps.ts';
import { createDeferred } from '../session/fixtures/deferred.ts';
import {
  createFixtureTransport,
  type FixtureTransport,
} from '../session/fixtures/fixture-transport.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import type { MountDeclaration } from '../session/mount-declaration.ts';
import type { ResourceLimits } from '../session/resource-limits.ts';
import type {
  AttestResult,
  BeginResult,
  FinishResult,
  SessionRecordStore,
} from '../session/session-record-store.ts';
import type {
  CleanupAttestation,
  ExecutionKey,
  SessionClosed,
  SessionFate,
  SessionStarted,
} from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import type {
  AbortSignalLike,
  AttachmentListener,
  AttachResult,
  ProcessBackend,
  SessionAttachment,
  SessionClosedSummary,
  SessionEvent,
  TerminalDimensions,
} from '../session/session-types.ts';
import { Session } from '../session/session.ts';
import { SessionRecorder } from '../websocket/session-recorder.ts';
import { holds } from './rules.ts';
import type {
  ConformanceLaunch,
  ConformanceProcess,
  ConformanceProcessFactory,
  ConformanceScenario,
  ListableSessionRecordStore,
  SessionRecordStoreOptions,
} from './subjects.ts';

/** The workspace every rule's records are keyed under. */
export const WORKSPACE = 'conformance-workspace';
/** The subject every rule's records are keyed under. */
export const SUBJECT = 'conformance-subject';
/** The profile name every rule's sessions run. */
export const PROFILE = 'conformance';
/** The known line a process writes. */
export const KNOWN_LINE = 'conformance-line-7f3a';
/** The value planted in the launch environment, which no record, summary or fate may carry. */
export const CANARY = 'canary-4c91e27d-launch-environment';
/** The size every rule's sessions are created at. */
export const DIMENSIONS: TerminalDimensions = { columns: 80, rows: 24 };

const EPOCH_MILLISECONDS = Date.UTC(2026, 11, 1);

/** A canonical session identity: lowercase UUID shape, unique for each `index`. */
export function sessionIdentifier(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

/** The key of the session `index` of a subject in a workspace. */
export function keyOf(
  index: number,
  workspaceId: string = WORKSPACE,
  subject: string = SUBJECT,
): ExecutionKey {
  return { workspaceId, subject, sessionId: sessionIdentifier(index) };
}

/** A well-formed `started` phase. */
export function startedOf(overrides: Partial<SessionStarted> = {}): SessionStarted {
  return {
    mode: 'pty',
    profileId: PROFILE,
    dimensions: { columns: 80, rows: 24 },
    grant: 'interactive',
    startedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A well-formed `closed` phase whose cleanup was complete. */
export function closedOf(overrides: Partial<SessionClosed> = {}): SessionClosed {
  return {
    cause: 'host-stop',
    process: { kind: 'running' },
    cleanup: 'complete',
    drain: { state: 'drained', unavailableBytes: 0 },
    quarantined: false,
    closedAt: '2026-12-01T00:00:05.000Z',
    ...overrides,
  };
}

/** A well-formed attestation of `sessionId`'s quarantine at `attachmentGeneration`. */
export function attestationOf(
  sessionId: string,
  attachmentGeneration: number | null,
): CleanupAttestation {
  return {
    sessionId,
    attachmentGeneration,
    processIdentity: null,
    observedChecks: ['the process group is empty'],
    authority: 'conformance-operator',
    attestedAt: '2026-12-01T00:10:00.000Z',
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).toSorted(([first], [second]) =>
      first < second ? -1 : first > second ? 1 : 0,
    );
    return Object.fromEntries(entries.map(([name, inner]) => [name, canonical(inner)]));
  }
  return value;
}

/** The JSON of `value` with every object's keys in one order, so two equal values compare equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/** Whether two values hold the same content, whatever order their keys were written in. */
export function sameValue(first: unknown, second: unknown): boolean {
  return canonicalJson(first) === canonicalJson(second);
}

/** Whether a store call answered `ok`. */
export async function isOk(result: Promise<{ readonly ok: boolean }>): Promise<boolean> {
  const { ok } = await result;
  return ok;
}

/** Why a store call refused, or `undefined` when it answered `ok`. */
export async function refusalOf(
  result: Promise<{ readonly ok: boolean; readonly reason?: string }>,
): Promise<string | undefined> {
  const answer = await result;
  return answer.ok ? undefined : answer.reason;
}

/** The state of a fate a store is about to read. */
export async function stateOf(fate: Promise<SessionFate>): Promise<SessionFate['state']> {
  const { state } = await fate;
  return state;
}

/** Whether `fate` is the answer for a record that has a `started` phase and no `closed` one. */
export function isNoFinalRecord(fate: SessionFate): boolean {
  return fate.state === 'unknown' && fate.reason === 'no-final-record';
}

/** Whether `fate` is the answer for a record that closed with complete cleanup because of `cause`. */
export function isKilledBy(fate: SessionFate, cause: string): boolean {
  return fate.state === 'killed-by-cleanup' && fate.cause === cause;
}

/** Whether `needle` occurs in `haystack`, byte for byte. */
export function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0) return true;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length && matched; offset += 1) {
      matched = haystack[start + offset] === needle[offset];
    }
    if (matched) return true;
  }
  return false;
}

/** The launch a rule passes the host's factory, frozen as the session's own launch is. */
export function launchOf(overrides: Partial<ConformanceLaunch> = {}): ConformanceLaunch {
  const launch = {
    line: KNOWN_LINE,
    environment: { CONFORMANCE_SECRET: CANARY },
    dimensions: { ...DIMENSIONS },
    ...overrides,
  };
  Object.freeze(launch.environment);
  Object.freeze(launch.dimensions);
  if (launch.mounts !== undefined) Object.freeze(launch.mounts);
  if (launch.limits !== undefined) Object.freeze(launch.limits);
  return Object.freeze(launch);
}

/** The bytes of the known line. */
export function knownLineBytes(): Uint8Array {
  return encodeUtf8(KNOWN_LINE);
}

/** A backend as the session sees it, with a count of the calls it made and what cleanup answered. */
type ObservedBackend = {
  /** The backend to give the session: it forwards every call to the host's backend. */
  readonly backend: ProcessBackend;
  /** How many times the session called `start`. */
  readonly startCalls: () => number;
  /** How many times the session called `cleanup`. */
  readonly cleanupCalls: () => number;
  /** What the host's `cleanup` answered, in order. */
  readonly cleanupOutcomes: () => readonly CleanupOutcome[];
};

/** Wrap `inner` so the rules can see what the session asked of it. Every member is forwarded as it was. */
function observeBackend(inner: ProcessBackend): ObservedBackend {
  let starts = 0;
  const outcomes: CleanupOutcome[] = [];
  const backend: ProcessBackend = {
    mode: inner.mode,
    start: () => {
      starts += 1;
      return inner.start();
    },
    write: (bytes, hold) => inner.write(bytes, hold),
    cleanup: async () => {
      const outcome = await inner.cleanup();
      outcomes.push(outcome);
      return outcome;
    },
    ...(inner.acceptsInput === undefined ? {} : { acceptsInput: inner.acceptsInput }),
    ...(inner.resize === undefined
      ? {}
      : {
          resize: (columns: number, rows: number) =>
            inner.resize?.(columns, rows) ?? Promise.resolve(),
        }),
    ...(inner.supportsMounts === undefined ? {} : { supportsMounts: inner.supportsMounts }),
    ...(inner.enforcedLimits === undefined ? {} : { enforcedLimits: inner.enforcedLimits }),
    ...(inner.processIdentity === undefined
      ? {}
      : { processIdentity: () => inner.processIdentity?.() }),
    ...(inner.usage === undefined ? {} : { usage: () => inner.usage?.() }),
  };
  return {
    backend,
    startCalls: () => starts,
    cleanupCalls: () => outcomes.length,
    cleanupOutcomes: () => outcomes,
  };
}

/** A signal the rules abort, with the same members `AbortSignalLike` names. */
export type ConformanceAbort = {
  /** The signal to give the session. */
  readonly signal: AbortSignalLike;
  /** Abort it, once. */
  abort(): void;
};

/** Make a signal that nothing outside the rules can abort. */
export function createAbort(): ConformanceAbort {
  const listeners = new Set<() => void>();
  let aborted = false;
  const signal: AbortSignalLike = {
    get aborted() {
      return aborted;
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  return {
    signal,
    abort: () => {
      aborted = true;
      for (const listener of listeners) listener();
    },
  };
}

/** What a store was asked to keep, as the rules saw it pass. */
export type SpiedStore = {
  /** The store to give the recorder: it forwards every call to the host's store. */
  readonly store: SessionRecordStore;
  /** Every `started` phase handed to `begin`, in order. */
  readonly started: readonly SessionStarted[];
  /** Every `closed` phase handed to `finish`, in order. */
  readonly closed: readonly SessionClosed[];
};

/** Wrap `inner` so the rules can read the phases the recorder wrote. */
export function spyOnStore(inner: SessionRecordStore): SpiedStore {
  const started: SessionStarted[] = [];
  const closed: SessionClosed[] = [];
  const store: SessionRecordStore = {
    begin: (key, phase): Promise<BeginResult> => {
      started.push(phase);
      return inner.begin(key, phase);
    },
    finish: (key, phase): Promise<FinishResult> => {
      closed.push(phase);
      return inner.finish(key, phase);
    },
    attest: (key, attestation): Promise<AttestResult> => inner.attest(key, attestation),
    readFate: (key): Promise<SessionFate> => inner.readFate(key),
  };
  return { store, started, closed };
}

/** Collects the output an attachment is told, and reports each chunk parsed as it arrives. */
export type OutputCollector = {
  /** The listener to give `Session.attach`. */
  readonly listener: AttachmentListener;
  /** Give the collector the attachment, so it can report chunks parsed. */
  bind(attachment: SessionAttachment): void;
  /** Every byte the session delivered, in order. */
  bytes(): Uint8Array;
  /** Every event the session delivered, in order. */
  events(): readonly SessionEvent[];
};

/** Make a collector; `bind` it once the attachment exists. */
export function collectOutput(): OutputCollector {
  const events: SessionEvent[] = [];
  const unparsed: number[] = [];
  let attachment: SessionAttachment | undefined;
  return {
    listener: (event) => {
      events.push(event);
      if (event.type !== 'output') return;
      if (attachment === undefined) unparsed.push(event.chunkId);
      else attachment.outputParsed(event.chunkId);
    },
    bind: (bound) => {
      attachment = bound;
      for (const chunkId of unparsed.splice(0)) bound.outputParsed(chunkId);
    },
    bytes: () => {
      const chunks = events.flatMap((event) => (event.type === 'output' ? [event.bytes] : []));
      const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
      }
      return joined;
    },
    events: () => events,
  };
}

/** What a rule declares beyond the process. */
export type RunDeclarations = {
  readonly mounts?: readonly MountDeclaration[];
  readonly limits?: ResourceLimits;
  readonly cleanupSteps?: readonly CleanupStep[];
  readonly signal?: AbortSignalLike;
};

/** A session over a host process, with no record keeping. */
export type ProcessRun = {
  readonly clock: ManualClock;
  readonly session: Session;
  readonly observed: ObservedBackend;
  readonly hosted: ConformanceProcess;
  readonly output: OutputCollector;
  /** The exit report the host made, as `[exitCode, signal]` pairs. */
  readonly exitReports: readonly (readonly [number | null, string | null])[];
  /** The promise of `process.reportExitTo`, which settles once the host has nothing more to report. */
  readonly exitReported: Promise<void>;
  /** Whether `process.reportExitTo` rejected, which fails the rule that asked. */
  exitFailed(): boolean;
  /** The promise of the session's own start. */
  readonly started: Promise<void>;
};

/** The session the rules run against a host's process. The host reports its exit as it would to a server. */
export function openProcessRun(
  hosted: ConformanceProcess,
  declarations: RunDeclarations = {},
): ProcessRun {
  const clock = new ManualClock();
  const observed = observeBackend(hosted.backend);
  const session = new Session({
    sessionId: sessionIdentifier(1),
    profile: { profileId: PROFILE },
    dimensions: DIMENSIONS,
    clock,
    sources: hosted.sources,
    backend: observed.backend,
    ...(declarations.mounts === undefined ? {} : { mounts: declarations.mounts }),
    ...(declarations.limits === undefined ? {} : { limits: declarations.limits }),
    ...(declarations.cleanupSteps === undefined ? {} : { cleanupSteps: declarations.cleanupSteps }),
    ...(declarations.signal === undefined ? {} : { signal: declarations.signal }),
  });
  const output = collectOutput();
  const attached: AttachResult = session.attach({
    requestedMode: 'interactive',
    grant: 'interactive',
    listener: output.listener,
  });
  holds(attached.accepted);
  output.bind(attached.attachment);
  const exitReports: (readonly [number | null, string | null])[] = [];
  let exitFailed = false;
  const started = session.start();
  const exitReported = hosted
    .reportExitTo({
      start: () => session.start(),
      reportProcessExit: (exitCode, signal) => {
        exitReports.push([exitCode, signal]);
        return session.reportProcessExit(exitCode, signal);
      },
    })
    .catch(async () => {
      // The reporter failed, so no exit will come and no timer will close the session: end it and
      // let the rule that waits on it see the failure, instead of hanging on a running process.
      exitFailed = true;
      await disposeQuietly(session);
    });
  return {
    clock,
    session,
    observed,
    hosted,
    output,
    exitReports,
    exitReported,
    exitFailed: () => exitFailed,
    started,
  };
}

/** Make the host's process for a rule. */
export async function makeProcess(
  create: ConformanceProcessFactory,
  scenario: ConformanceScenario,
  launch: ConformanceLaunch = launchOf(),
): Promise<ConformanceProcess> {
  return await create(scenario, launch);
}

/** Dispose a session and swallow what that raises: a rule's own failure is the one worth reporting. */
export async function disposeQuietly(session: Session): Promise<void> {
  try {
    await session.dispose();
  } catch {
    // Teardown: the rule's own failure is the one to report.
  }
}

/**
 * The real `SessionRecorder` over `records`, with a fixed workspace and a clock that reads the
 * injected one, so every timestamp it writes is deterministic.
 */
export function createRecorder(
  records: SessionRecordStore,
  clock: ManualClock = new ManualClock(),
  onRecordError?: (error: unknown) => void,
): SessionRecorder {
  return new SessionRecorder({
    records,
    workspaceIdFor: () => WORKSPACE,
    onRecordError:
      onRecordError === undefined ? undefined : (report) => onRecordError(report.error),
    hostIncarnation: 'conformance-host',
    recordedAt: () => new Date(EPOCH_MILLISECONDS + clock.now()),
  });
}

/** A session recorded through the real `SessionRecorder` and watched over the fixture transport. */
export type InterruptionRun = {
  readonly clock: ManualClock;
  readonly session: Session;
  readonly recorder: SessionRecorder;
  readonly key: ExecutionKey;
  readonly transport: FixtureTransport;
  readonly observed: ObservedBackend;
  /** What the recorder handed the store, and the store itself for reading fates. */
  readonly spy: SpiedStore;
  /** The host's own store, read back for what it persisted rather than what it was handed. */
  persistedSteps(): Promise<SessionClosed['steps']>;
  /** What the recorder reported to the host's `onRecordError`. */
  readonly recordErrors: readonly unknown[];
  /** Resolves once the client has been given an output frame; rejects if the session closed first. */
  untilOutput(): Promise<void>;
  /** Wait for the session to close and its final record to be written, and return the summary. */
  closed(): Promise<SessionClosedSummary>;
};

/** What `startInterruptionRun` was asked for. */
export type InterruptionRunOptions = RunDeclarations & {
  readonly scenario?: ConformanceScenario;
  readonly launch?: Partial<ConformanceLaunch>;
  /** The key's index; defaults to 1. */
  readonly index?: number;
};

/**
 * Admit one session the way a server does, over the fixture transport: the slot admits it, the
 * recorder writes `started`, the transport attaches a client, and only then does the backend start.
 */
export async function startInterruptionRun(
  subject: {
    readonly createStore: (
      options: SessionRecordStoreOptions,
    ) => ListableSessionRecordStore | Promise<ListableSessionRecordStore>;
    readonly createBackend: ConformanceProcessFactory;
  },
  options: InterruptionRunOptions = {},
): Promise<InterruptionRun> {
  const clock = new ManualClock();
  const records = await subject.createStore({ retainPerSubject: 16 });
  const spy = spyOnStore(records);
  const launch = launchOf({
    ...options.launch,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  const hosted = await subject.createBackend(options.scenario ?? 'run-until-stopped', launch);
  const observed = observeBackend(hosted.backend);
  const recordErrors: unknown[] = [];
  const recorder = createRecorder(spy.store, clock, (error) => recordErrors.push(error));
  const slot = new SessionSlot();
  const key = recorder.keyFor(WORKSPACE, SUBJECT, sessionIdentifier(options.index ?? 1));
  const admission = slot.create({
    sessionId: key.sessionId,
    profile: { profileId: PROFILE },
    dimensions: DIMENSIONS,
    clock,
    sources: hosted.sources,
    backend: observed.backend,
    ...(options.mounts === undefined ? {} : { mounts: options.mounts }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.cleanupSteps === undefined ? {} : { cleanupSteps: options.cleanupSteps }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  holds(admission.accepted);
  const { session } = admission;
  const recording = recorder.open(slot, key, session);
  const begun = await recording.begin({
    mode: hosted.backend.mode,
    profileId: PROFILE,
    dimensions: DIMENSIONS,
    grant: 'interactive',
    environmentRef: undefined,
  });
  holds(begun === 'recorded');
  let frames = createDeferred();
  const transport = createFixtureTransport({
    session,
    onFrame: () => {
      const reached = frames;
      frames = createDeferred();
      reached.resolve();
    },
  });
  transport.connect();
  holds(session.snapshot.connection.kind === 'attached');
  let sessionClosed = false;
  void session.closed.then(() => {
    sessionClosed = true;
    return undefined;
  });
  const started = session.start();
  void hosted
    .reportExitTo({
      start: () => session.start(),
      reportProcessExit: (exitCode, signal) => session.reportProcessExit(exitCode, signal),
    })
    // A reporter that fails leaves a session no timer will ever close, so end it: the rule that
    // waits on it then fails on the cause it expected instead of hanging.
    .catch(() => disposeQuietly(session));
  // Running before any rule acts, so a close that follows is a close of a running process.
  await started;
  return {
    clock,
    session,
    recorder,
    key,
    transport,
    observed,
    spy,
    persistedSteps: async () => {
      const listed = await records.list(WORKSPACE, SUBJECT);
      return listed.find(({ key: held }) => held.sessionId === key.sessionId)?.closed?.steps;
    },
    recordErrors,
    untilOutput: async () => {
      for (;;) {
        const next = frames.promise;
        transport.pump();
        if (transport.received.some((message) => message.kind === 'output')) return;
        if (sessionClosed)
          throw new Error('the session closed before any output reached the client');
        await Promise.race([next, session.closed]);
      }
    },
    closed: async () => {
      const summary = await session.closed;
      await recorder.settled();
      return summary;
    },
  };
}

/** Run `body` against a started run and dispose its session afterwards, whatever `body` did. */
export async function withInterruptionRun<Result>(
  subject: Parameters<typeof startInterruptionRun>[0],
  options: InterruptionRunOptions,
  body: (run: InterruptionRun) => Promise<Result>,
): Promise<Result> {
  const run = await startInterruptionRun(subject, options);
  try {
    return await body(run);
  } finally {
    await disposeQuietly(run.session);
  }
}
