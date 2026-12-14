import { isSessionIdentifier } from '../protocol/message-fields.ts';
import type { CleanupOutcome } from '../protocol/messages.ts';
import {
  MAXIMUM_TERMINAL_DIMENSION,
  MINIMUM_TERMINAL_DIMENSION,
} from '../protocol/protocol-constants.ts';
import {
  MAXIMUM_ARTIFACT_REFERENCES,
  MAXIMUM_CLEANUP_STEPS,
  MAXIMUM_STEP_NAME_LENGTH,
  artifactReferenceProblem,
  type CleanupStepOutcome,
} from './cleanup-steps.ts';
import { environmentRefProblem } from './environment-ref.ts';
import { hasControlOrBrokenCharacter } from './opaque-text.ts';
import type { ResourceUsage } from './resource-limits.ts';
import type {
  AttachmentGrant,
  CloseCause,
  DrainResult,
  ProcessState,
  StartFailureCode,
  TerminalDimensions,
} from './session-types.ts';

/** The persisted record format version. A reader that meets another version refuses the record. */
export const SESSION_RECORD_VERSION = 1;

/**
 * The tuple that keys every durable record (IDN-5). All three parts are opaque strings: the host
 * chooses the workspace and the subject, and the client chooses the session identity, so none of
 * them is ever trusted to name another principal's record.
 */
export type ExecutionKey = {
  /** The host's own identity for the workspace the subject belongs to, from `workspaceIdFor`. */
  readonly workspaceId: string;
  /** The authenticated subject, never a request value. */
  readonly subject: string;
  /** The session identity, a canonical lowercase UUID. */
  readonly sessionId: string;
};

/**
 * The identity of the child a backend started, in the names and string forms process-lease records,
 * so a host passes it through unmapped. All four fields are required: a record without a start time
 * is never trusted to signal a process (IDN-7).
 */
export type ProcessIdentity = {
  /** The child's process identifier. */
  readonly pid: number;
  /** The child's start time as `ps` reports it, which tells a reused pid from the original. */
  readonly pidStartedAt: string;
  /** The process group the child leads. */
  readonly processGroup: number;
  /** The start time of the group's leader. */
  readonly processGroupStartedAt: string;
};

/** What a session was started with. Names only: no environment, argument, ticket or secret. */
export type SessionStarted = {
  /** How the process is attached: a terminal, a pipe, or no process at all. */
  readonly mode: 'pty' | 'pipe' | 'output-only';
  /** The profile's name, never its contents. */
  readonly profileId: string;
  /** The validated initial size. */
  readonly dimensions: TerminalDimensions;
  /** What the host's authorization allowed the attachment. */
  readonly grant: AttachmentGrant;
  /** When the record was written, as `Date#toISOString` spells it. */
  readonly startedAt: string;
  /** An opaque identifier of one host process start; absent when the host supplies none. */
  readonly hostIncarnation?: string;
  /**
   * The pinned environment the session was started in (OC-10): an opaque string the host defined and
   * verified, such as an image digest. Absent when the launch declared none. The packages never
   * interpret it.
   */
  readonly environmentRef?: string;
};

/**
 * Cleared quarantine, as the host's attestation states it (CLN-7). The package validates the shape
 * and the match; it cannot manufacture the attestation or verify what it claims to have observed.
 */
export type CleanupAttestation = {
  /** The quarantined session. */
  readonly sessionId: string;
  /**
   * The attachment generation the quarantine names, or `null` when it names none: a quarantine
   * restored from a record holds no generation, because `begin` runs before one is issued.
   */
  readonly attachmentGeneration: number | null;
  /** The process-group identity the host checked, or `null` when the session had no process. */
  readonly processIdentity: ProcessIdentity | null;
  /** What the host observed, each a short sentence; at least one. */
  readonly observedChecks: readonly string[];
  /** Who authorized the clearance. */
  readonly authority: string;
  /** When the host made the attestation, as `Date#toISOString` spells it. */
  readonly attestedAt: string;
};

/** What a session ended with: the `SessionClosedSummary` fields, plus when and what the backend knew. */
export type SessionClosed = {
  /** What started the close; the first cause wins (CAN-8). */
  readonly cause: CloseCause;
  /** The process state the session finalized with. */
  readonly process: ProcessState;
  /** The cleanup outcome. A later attestation never overwrites it. */
  readonly cleanup: CleanupOutcome;
  /** Whether every accepted output byte was accounted for. */
  readonly drain: DrainResult;
  /** Whether the slot was quarantined by this close; true exactly when `cleanup` is not `complete`. */
  readonly quarantined: boolean;
  /** When the record was written, as `Date#toISOString` spells it. */
  readonly closedAt: string;
  /** Why the backend refused to start, when it said so with a code. */
  readonly startFailureCode?: StartFailureCode;
  /** The child's identity, when the backend reported one. */
  readonly processIdentity?: ProcessIdentity;
  /**
   * What the session used (RES-5). Optional so a record written before it existed still reads;
   * a session this version closes always writes it.
   */
  readonly usage?: ResourceUsage;
  /**
   * How each declared cleanup step ended, in declaration order, with the opaque artifact references
   * it returned (CLN-8, OC-12). Absent when the session declared no steps. A reference is a string
   * the host resolves; the record never holds what it points to, and COR-3084 owns its checksum
   * and retention.
   */
  readonly steps?: readonly CleanupStepOutcome[];
  /**
   * The environment reference the `started` phase recorded, copied so the final phase names the
   * environment the session ended in (OC-10). Absent exactly when `started` has none.
   */
  readonly environmentRef?: string;
};

/**
 * One session's durable record: written as `started` before the backend starts, completed once with
 * `closed`, and extended only by attestations, which never change what was recorded (PER-3).
 */
export type SessionRecord = {
  /** The format version, `SESSION_RECORD_VERSION`. */
  readonly version: 1;
  /** The tuple that keys the record. */
  readonly key: ExecutionKey;
  /** The first phase, written before anything starts. */
  readonly started: SessionStarted;
  /** The final phase, written once; absent while the session runs or when the host crashed. */
  readonly closed?: SessionClosed;
  /** The host's clearances of this session's quarantine, oldest first, at most sixteen. */
  readonly attested?: readonly CleanupAttestation[];
};

/**
 * What the record says became of a session (PER-5). Computed from a record and never stored, and no
 * more than the record holds.
 */
export type SessionFate =
  | {
      /** The process ended on its own. */
      readonly state: 'exited';
      /** Its exit code, or `null` when a signal ended it. */
      readonly exitCode: number | null;
      /** The signal that ended it, or `null`. */
      readonly signal: string | null;
    }
  | {
      /** Something other than the process ended the session, and cleanup was complete. */
      readonly state: 'killed-by-cleanup';
      /** What started the close. */
      readonly cause: CloseCause;
    }
  | {
      /** The process never started, or failed to. */
      readonly state: 'failed-to-start';
      /** The session's reason, such as `start-rejected` or `closed-during-startup`. */
      readonly reason: string;
      /** The backend's start failure code, when it named one. */
      readonly code?: StartFailureCode;
    }
  | {
      /** The record cannot say: no final record was written. */
      readonly state: 'unknown';
      /** There is a `started` record and no `closed` one. */
      readonly reason: 'no-final-record';
    }
  | {
      /** The record cannot say: cleanup did not complete, so the process may still run. */
      readonly state: 'unknown';
      /** Cleanup was `incomplete` or `unknown`. */
      readonly reason: 'cleanup-not-complete';
      /** The recorded cleanup outcome. */
      readonly cleanup: Exclude<CleanupOutcome, 'complete'>;
      /** Always true: the close quarantined the slot. */
      readonly quarantined: true;
    }
  | {
      /** No record under the key, whether never admitted, evicted, or not the caller's. */
      readonly state: 'not-found';
    };

/** Why a record, key or attestation was refused. */
export type SessionRecordErrorCode =
  | 'invalid-key'
  | 'invalid-record'
  | 'invalid-attestation'
  | 'invalid-process-identity'
  | 'write-refused';

/**
 * A refusal the caller can classify by `code`. The message names the field that failed and never
 * its value, so a malformed field that held a secret cannot reach a log through this error.
 */
export class SessionRecordError extends Error {
  /** Which kind of input was refused. */
  readonly code: SessionRecordErrorCode;
  /** The path of the field that failed, such as `closed.drain.unavailableBytes`. */
  readonly field: string;

  constructor(code: SessionRecordErrorCode, field: string, problem: string) {
    super(`${field}: ${problem}`);
    this.name = 'SessionRecordError';
    this.code = code;
    this.field = field;
  }
}

const MODES = ['pty', 'pipe', 'output-only'] as const satisfies readonly SessionStarted['mode'][];
const GRANTS = ['read-only', 'interactive'] as const satisfies readonly AttachmentGrant[];
const CLEANUPS = ['complete', 'incomplete', 'unknown'] as const satisfies readonly CleanupOutcome[];
const START_FAILURE_CODES = [
  'unsupported-runtime',
  'spawn-failed',
] as const satisfies readonly StartFailureCode[];
/** Every `CloseCause`, so a caller can enumerate what a record's `cause` may hold. */
export const CLOSE_CAUSES = [
  'attachment-stop',
  'host-stop',
  'host-dispose',
  'disconnect',
  'protocol-failure',
  'liveness-expired',
  'authorization-revoked',
  'callback-failed',
  'backend-failed',
  'delivery-unknown',
  'output-overflow',
  'source-failed',
  'start-failed',
  'aborted',
  'deadline-exceeded',
  'output-limit-exceeded',
  'process-exit',
  'source-complete',
] as const satisfies readonly CloseCause[];

/** Compile-time proof that each list above names every member of its union. */
type Exhaustive<Union, List extends readonly Union[]> =
  Exclude<Union, List[number]> extends never ? true : never;
const LISTS_ARE_EXHAUSTIVE: [
  Exhaustive<SessionStarted['mode'], typeof MODES>,
  Exhaustive<AttachmentGrant, typeof GRANTS>,
  Exhaustive<CleanupOutcome, typeof CLEANUPS>,
  Exhaustive<StartFailureCode, typeof START_FAILURE_CODES>,
  Exhaustive<CloseCause, typeof CLOSE_CAUSES>,
] = [true, true, true, true, true];
void LISTS_ARE_EXHAUSTIVE;

const MAXIMUM_OPAQUE_LENGTH = 256;
const MAXIMUM_ATTESTATIONS = 16;
const MAXIMUM_OBSERVED_CHECKS = 32;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SIGNAL = /^[A-Za-z0-9_+-]{1,32}$/;
const FAILURE_REASON = /^[a-z][a-z-]{0,63}$/;

/** Reads untrusted input into fresh values, refusing anything the schema does not name. */
class Reader {
  readonly #code: SessionRecordErrorCode;

  constructor(code: SessionRecordErrorCode) {
    this.#code = code;
  }

  fail(path: string, problem: string): never {
    throw new SessionRecordError(this.#code, path, problem);
  }

  /**
   * An object with exactly the named fields: every required one present, no unnamed one (a
   * `__proto__` key included), no symbol key, no accessor and no explicit `undefined`. Values are
   * read once, so the caller cannot change them between a check and a use.
   */
  object<const Required extends readonly string[], const Optional extends readonly string[] = []>(
    value: unknown,
    path: string,
    required: Required,
    optional?: Optional,
  ): { readonly [Name in Required[number]]: unknown } & {
    readonly [Name in Optional[number]]?: unknown;
  } {
    const allowedOptional: readonly string[] = optional ?? [];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return this.fail(path, 'must be an object');
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return this.fail(path, 'must be a plain object');
    }
    const data = new Map<string, unknown>();
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !(required.includes(key) || allowedOptional.includes(key))) {
        return this.fail(path, 'has a field the schema does not name');
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !('value' in descriptor)) {
        return this.fail(`${path}.${key}`, 'must be a data property');
      }
      if (descriptor.value === undefined)
        return this.fail(`${path}.${key}`, 'must not be undefined');
      data.set(key, descriptor.value);
    }
    for (const key of required) {
      if (!data.has(key)) return this.fail(`${path}.${key}`, 'is required');
    }
    return Object.fromEntries(data) as never;
  }

  environmentRef(value: unknown, path: string): string {
    const problem = environmentRefProblem(value);
    if (problem !== undefined) return this.fail(path, problem);
    return value as string;
  }

  text(value: unknown, path: string, maximumLength = MAXIMUM_OPAQUE_LENGTH): string {
    if (typeof value !== 'string') return this.fail(path, 'must be a string');
    if (value.length === 0) return this.fail(path, 'must not be empty');
    if (value.length > maximumLength) return this.fail(path, 'is too long');
    if (hasControlOrBrokenCharacter(value)) {
      return this.fail(path, 'has a control or broken character');
    }
    return value;
  }

  integer(value: unknown, path: string, minimum: number, maximum: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      return this.fail(path, 'must be a safe integer');
    }
    if (value < minimum || value > maximum) return this.fail(path, 'is out of range');
    return value;
  }

  oneOf<Value extends string>(value: unknown, path: string, allowed: readonly Value[]): Value {
    const found = allowed.find((candidate) => candidate === value);
    if (found === undefined) return this.fail(path, 'is not an allowed value');
    return found;
  }

  boolean(value: unknown, path: string): boolean {
    if (typeof value !== 'boolean') return this.fail(path, 'must be a boolean');
    return value;
  }

  timestamp(value: unknown, path: string): string {
    if (typeof value !== 'string' || !TIMESTAMP.test(value)) {
      return this.fail(path, 'must be an ISO 8601 UTC timestamp with milliseconds');
    }
    const time = Date.parse(value);
    if (Number.isNaN(time) || new Date(time).toISOString() !== value) {
      return this.fail(path, 'must be a real instant');
    }
    return value;
  }

  list(value: unknown, path: string, minimum: number, maximum: number): unknown[] {
    if (!Array.isArray(value)) return this.fail(path, 'must be an array');
    if (value.length < minimum || value.length > maximum) {
      return this.fail(path, 'has an unallowed length');
    }
    const items: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) items.push(value[index]);
    return items;
  }
}

function readKey(reader: Reader, value: unknown, path: string): ExecutionKey {
  const data = reader.object(value, path, ['workspaceId', 'subject', 'sessionId']);
  const sessionId = reader.text(data.sessionId, `${path}.sessionId`);
  if (!isSessionIdentifier(sessionId)) {
    return reader.fail(`${path}.sessionId`, 'must be a canonical lowercase UUID');
  }
  return Object.freeze({
    workspaceId: reader.text(data.workspaceId, `${path}.workspaceId`),
    subject: reader.text(data.subject, `${path}.subject`),
    sessionId,
  });
}

function readIdentity(reader: Reader, value: unknown, path: string): ProcessIdentity {
  const data = reader.object(value, path, [
    'pid',
    'pidStartedAt',
    'processGroup',
    'processGroupStartedAt',
  ]);
  return Object.freeze({
    pid: reader.integer(data.pid, `${path}.pid`, 1, Number.MAX_SAFE_INTEGER),
    pidStartedAt: reader.text(data.pidStartedAt, `${path}.pidStartedAt`, 128),
    processGroup: reader.integer(
      data.processGroup,
      `${path}.processGroup`,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    processGroupStartedAt: reader.text(
      data.processGroupStartedAt,
      `${path}.processGroupStartedAt`,
      128,
    ),
  });
}

function readStarted(reader: Reader, value: unknown, path: string): SessionStarted {
  const data = reader.object(
    value,
    path,
    ['mode', 'profileId', 'dimensions', 'grant', 'startedAt'],
    ['hostIncarnation', 'environmentRef'],
  );
  const dimensions = reader.object(data.dimensions, `${path}.dimensions`, ['columns', 'rows']);
  return Object.freeze({
    mode: reader.oneOf(data.mode, `${path}.mode`, MODES),
    profileId: reader.text(data.profileId, `${path}.profileId`),
    dimensions: Object.freeze({
      columns: reader.integer(
        dimensions.columns,
        `${path}.dimensions.columns`,
        MINIMUM_TERMINAL_DIMENSION,
        MAXIMUM_TERMINAL_DIMENSION,
      ),
      rows: reader.integer(
        dimensions.rows,
        `${path}.dimensions.rows`,
        MINIMUM_TERMINAL_DIMENSION,
        MAXIMUM_TERMINAL_DIMENSION,
      ),
    }),
    grant: reader.oneOf(data.grant, `${path}.grant`, GRANTS),
    startedAt: reader.timestamp(data.startedAt, `${path}.startedAt`),
    ...(data.hostIncarnation === undefined
      ? {}
      : { hostIncarnation: reader.text(data.hostIncarnation, `${path}.hostIncarnation`, 128) }),
    ...(data.environmentRef === undefined
      ? {}
      : { environmentRef: reader.environmentRef(data.environmentRef, `${path}.environmentRef`) }),
  });
}

function readProcessState(reader: Reader, value: unknown, path: string): ProcessState {
  const data = reader.object(value, path, ['kind'], ['exitCode', 'signal', 'reason']);
  const kind = reader.oneOf(data.kind, `${path}.kind`, ['running', 'exited', 'failed'] as const);
  const allowed = {
    running: ['kind'],
    exited: ['kind', 'exitCode', 'signal'],
    failed: ['kind', 'reason'],
  }[kind];
  for (const name of Object.keys(data)) {
    if (!allowed.includes(name))
      return reader.fail(`${path}.${name}`, 'does not belong to this kind');
  }
  if (kind === 'running') return Object.freeze({ kind });
  if (kind === 'exited') {
    if (!('exitCode' in data) || !('signal' in data)) {
      return reader.fail(path, 'an exited process needs an exit code and a signal');
    }
    const signal =
      data.signal === null
        ? null
        : typeof data.signal === 'string' && SIGNAL.test(data.signal)
          ? data.signal
          : reader.fail(`${path}.signal`, 'must be a short signal name or null');
    return Object.freeze({
      kind,
      exitCode:
        data.exitCode === null
          ? null
          : reader.integer(data.exitCode, `${path}.exitCode`, -2_147_483_648, 2_147_483_647),
      signal,
    });
  }
  const reason = reader.text(data.reason, `${path}.reason`, 64);
  if (!FAILURE_REASON.test(reason)) return reader.fail(`${path}.reason`, 'must be a short name');
  return Object.freeze({ kind, reason });
}

function readUsage(reader: Reader, value: unknown, path: string): ResourceUsage {
  const data = reader.object(
    value,
    path,
    ['wallClockMilliseconds', 'outputBytes'],
    ['cpuMilliseconds', 'peakMemoryBytes'],
  );
  const figure = (name: keyof ResourceUsage, figureValue: unknown): number =>
    reader.integer(figureValue, `${path}.${name}`, 0, Number.MAX_SAFE_INTEGER);
  return Object.freeze({
    wallClockMilliseconds: figure('wallClockMilliseconds', data.wallClockMilliseconds),
    outputBytes: figure('outputBytes', data.outputBytes),
    ...(data.cpuMilliseconds === undefined
      ? {}
      : { cpuMilliseconds: figure('cpuMilliseconds', data.cpuMilliseconds) }),
    ...(data.peakMemoryBytes === undefined
      ? {}
      : { peakMemoryBytes: figure('peakMemoryBytes', data.peakMemoryBytes) }),
  });
}

function readSteps(reader: Reader, value: unknown, path: string): readonly CleanupStepOutcome[] {
  const names = new Set<string>();
  return Object.freeze(
    reader.list(value, path, 1, MAXIMUM_CLEANUP_STEPS).map((entry, index) => {
      const stepPath = `${path}[${index}]`;
      const data = reader.object(entry, stepPath, ['name', 'outcome'], ['artifacts']);
      const name = reader.text(data.name, `${stepPath}.name`, MAXIMUM_STEP_NAME_LENGTH);
      if (names.has(name)) return reader.fail(`${stepPath}.name`, 'repeats an earlier step');
      names.add(name);
      const outcome = reader.oneOf(data.outcome, `${stepPath}.outcome`, CLEANUPS);
      if (data.artifacts === undefined) return Object.freeze({ name, outcome });
      const seen = new Set<string>();
      const artifacts = reader
        .list(data.artifacts, `${stepPath}.artifacts`, 1, MAXIMUM_ARTIFACT_REFERENCES)
        .map((reference, referenceIndex) => {
          const referencePath = `${stepPath}.artifacts[${referenceIndex}]`;
          const problem = artifactReferenceProblem(reference);
          if (problem !== undefined) return reader.fail(referencePath, problem);
          const text = reference as string;
          if (seen.has(text)) return reader.fail(referencePath, 'repeats an earlier reference');
          seen.add(text);
          return text;
        });
      return Object.freeze({ name, outcome, artifacts: Object.freeze(artifacts) });
    }),
  );
}

function readClosed(reader: Reader, value: unknown, path: string): SessionClosed {
  const data = reader.object(
    value,
    path,
    ['cause', 'process', 'cleanup', 'drain', 'quarantined', 'closedAt'],
    ['startFailureCode', 'processIdentity', 'usage', 'steps', 'environmentRef'],
  );
  const drain = reader.object(data.drain, `${path}.drain`, ['state', 'unavailableBytes']);
  const cleanup = reader.oneOf(data.cleanup, `${path}.cleanup`, CLEANUPS);
  const quarantined = reader.boolean(data.quarantined, `${path}.quarantined`);
  if (quarantined !== (cleanup !== 'complete')) {
    return reader.fail(`${path}.quarantined`, 'contradicts the cleanup outcome');
  }
  return Object.freeze({
    cause: reader.oneOf(data.cause, `${path}.cause`, CLOSE_CAUSES),
    process: readProcessState(reader, data.process, `${path}.process`),
    cleanup,
    drain: Object.freeze({
      state: reader.oneOf(drain.state, `${path}.drain.state`, ['drained', 'truncated'] as const),
      unavailableBytes: reader.integer(
        drain.unavailableBytes,
        `${path}.drain.unavailableBytes`,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
    }),
    quarantined,
    closedAt: reader.timestamp(data.closedAt, `${path}.closedAt`),
    ...(data.startFailureCode === undefined
      ? {}
      : {
          startFailureCode: reader.oneOf(
            data.startFailureCode,
            `${path}.startFailureCode`,
            START_FAILURE_CODES,
          ),
        }),
    ...(data.processIdentity === undefined
      ? {}
      : { processIdentity: readIdentity(reader, data.processIdentity, `${path}.processIdentity`) }),
    ...(data.usage === undefined ? {} : { usage: readUsage(reader, data.usage, `${path}.usage`) }),
    ...(data.steps === undefined ? {} : { steps: readSteps(reader, data.steps, `${path}.steps`) }),
    ...(data.environmentRef === undefined
      ? {}
      : { environmentRef: reader.environmentRef(data.environmentRef, `${path}.environmentRef`) }),
  });
}

function readAttestation(reader: Reader, value: unknown, path: string): CleanupAttestation {
  const data = reader.object(value, path, [
    'sessionId',
    'attachmentGeneration',
    'processIdentity',
    'observedChecks',
    'authority',
    'attestedAt',
  ]);
  const sessionId = reader.text(data.sessionId, `${path}.sessionId`);
  if (!isSessionIdentifier(sessionId)) {
    return reader.fail(`${path}.sessionId`, 'must be a canonical lowercase UUID');
  }
  return Object.freeze({
    sessionId,
    attachmentGeneration:
      data.attachmentGeneration === null
        ? null
        : reader.integer(
            data.attachmentGeneration,
            `${path}.attachmentGeneration`,
            0,
            Number.MAX_SAFE_INTEGER,
          ),
    processIdentity:
      data.processIdentity === null
        ? null
        : readIdentity(reader, data.processIdentity, `${path}.processIdentity`),
    observedChecks: Object.freeze(
      reader
        .list(data.observedChecks, `${path}.observedChecks`, 1, MAXIMUM_OBSERVED_CHECKS)
        .map((check, index) => reader.text(check, `${path}.observedChecks[${index}]`)),
    ),
    authority: reader.text(data.authority, `${path}.authority`),
    attestedAt: reader.timestamp(data.attestedAt, `${path}.attestedAt`),
  });
}

/** Validate an execution key. Throws `SessionRecordError` (`invalid-key`) and returns a frozen copy. */
export function parseExecutionKey(value: unknown): ExecutionKey {
  return readKey(new Reader('invalid-key'), value, 'key');
}

/** Validate a process identity, every field required. Throws `invalid-process-identity`. */
export function parseProcessIdentity(value: unknown): ProcessIdentity {
  return readIdentity(new Reader('invalid-process-identity'), value, 'processIdentity');
}

/** Validate the `started` phase. Throws `invalid-record` and returns a frozen copy. */
export function parseSessionStarted(value: unknown): SessionStarted {
  return readStarted(new Reader('invalid-record'), value, 'started');
}

/** Validate the `closed` phase. Throws `invalid-record` and returns a frozen copy. */
export function parseSessionClosed(value: unknown): SessionClosed {
  return readClosed(new Reader('invalid-record'), value, 'closed');
}

/** Validate a cleanup attestation. Throws `invalid-attestation` and returns a frozen copy. */
export function parseCleanupAttestation(value: unknown): CleanupAttestation {
  return readAttestation(new Reader('invalid-attestation'), value, 'attestation');
}

/**
 * Validate a whole persisted record. Throws `invalid-record` on a missing, extra or mistyped field,
 * an unknown version, or an attestation that names another session, and returns a frozen copy no
 * later change to the input can reach.
 */
export function parseSessionRecord(value: unknown): SessionRecord {
  const reader = new Reader('invalid-record');
  const data = reader.object(
    value,
    'record',
    ['version', 'key', 'started'],
    ['closed', 'attested'],
  );
  if (data.version !== SESSION_RECORD_VERSION) {
    return reader.fail('record.version', 'is not a supported version');
  }
  const key = readKey(reader, data.key, 'record.key');
  const attested =
    data.attested === undefined
      ? undefined
      : Object.freeze(
          reader
            .list(data.attested, 'record.attested', 0, MAXIMUM_ATTESTATIONS)
            .map((entry, index) => {
              const attestation = readAttestation(reader, entry, `record.attested[${index}]`);
              if (attestation.sessionId !== key.sessionId) {
                return reader.fail(`record.attested[${index}].sessionId`, 'names another session');
              }
              return attestation;
            }),
        );
  const started = readStarted(reader, data.started, 'record.started');
  const closed =
    data.closed === undefined ? undefined : readClosed(reader, data.closed, 'record.closed');
  if (closed !== undefined && closed.environmentRef !== started.environmentRef) {
    return reader.fail('record.closed.environmentRef', 'differs from the started phase');
  }
  return Object.freeze({
    version: SESSION_RECORD_VERSION,
    key,
    started,
    ...(closed === undefined ? {} : { closed }),
    ...(attested === undefined ? {} : { attested }),
  });
}

/** Whether two parsed phases hold the same content, which is what makes a repeated write harmless. */
export function sameContent(first: unknown, second: unknown): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

/**
 * Whether a restart must read this record as a quarantine (PER-7): the session has no final record
 * (the host crashed), or its cleanup did not complete, and no attestation has cleared it. Retention
 * never evicts such a record, because evicting it would silently lift the quarantine. Only an
 * attestation with a `null` generation clears it for a restart: a restored quarantine holds no
 * generation, so `SessionSlot.clear` accepts only `null` for it, and an attestation naming a number
 * is a clearance of a live session in a process that has since ended. Reading it as a clearance
 * would let an attestation the slot refused lift the quarantine durably.
 */
export function holdsQuarantine(record: SessionRecord): boolean {
  if (record.attested?.some((entry) => entry.attachmentGeneration === null) === true) return false;
  return record.closed === undefined || record.closed.cleanup !== 'complete';
}

/**
 * Compute what became of a session from its record (PER-5). The rows are read in this order and the
 * first that matches decides, so cleanup that is not `complete` outranks an exit the record also
 * holds: the process may still run, and the record says so rather than claiming it ended.
 *
 * 1. No record: `not-found`.
 * 2. A `started` record and no `closed` one: `unknown`, `no-final-record`.
 * 3. Cleanup `incomplete` or `unknown`: `unknown`, `cleanup-not-complete`.
 * 4. Cause `process-exit` with an exited process: `exited`.
 * 5. A process that failed, including one closed before it started: `failed-to-start`.
 * 6. Any other cause: `killed-by-cleanup`. The cause decides, not the `process` field: a close
 *    that ended the child before its exit was reported finalizes with a `running` process.
 */
export function deriveSessionFate(record: SessionRecord | undefined): SessionFate {
  if (record === undefined) return { state: 'not-found' };
  const { closed } = record;
  if (closed === undefined) return { state: 'unknown', reason: 'no-final-record' };
  if (closed.cleanup !== 'complete') {
    return {
      state: 'unknown',
      reason: 'cleanup-not-complete',
      cleanup: closed.cleanup,
      quarantined: true,
    };
  }
  if (closed.cause === 'process-exit' && closed.process.kind === 'exited') {
    return { state: 'exited', exitCode: closed.process.exitCode, signal: closed.process.signal };
  }
  if (closed.process.kind === 'failed') {
    return {
      state: 'failed-to-start',
      reason: closed.process.reason,
      ...(closed.startFailureCode === undefined ? {} : { code: closed.startFailureCode }),
    };
  }
  return { state: 'killed-by-cleanup', cause: closed.cause };
}
