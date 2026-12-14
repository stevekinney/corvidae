import type { HostedProcess, ProcessProfile } from '../bun/process-types.ts';
import type { RequestedMode } from '../protocol/messages.ts';
import type { CheckpointDescriptor } from '../session/checkpoint-descriptor.ts';
import type { CleanupStep } from '../session/cleanup-steps.ts';
import type { MountDeclaration } from '../session/mount-declaration.ts';
import type { ResourceLimits } from '../session/resource-limits.ts';
import type { SessionClock } from '../session/session-clock.ts';
import type { SessionRecordStore } from '../session/session-record-store.ts';
import type { ExecutionKey } from '../session/session-record.ts';
import type { SessionSlot } from '../session/session-slot.ts';
import type {
  AttachmentGrant,
  SessionBudgets,
  TerminalDimensions,
} from '../session/session-types.ts';

/**
 * Why the host refused. The reason is typed so a host cannot invent a status, and it is the only
 * thing a refusal carries to the peer: no message, no detail about which check failed.
 *
 * - `unauthenticated`: no credential, or one the host does not accept.
 * - `expired`: the credential was valid once and its lifetime has ended.
 * - `forbidden`: the principal is known and may not do this.
 * - `unavailable`: the host could not decide, so nothing is admitted.
 */
export type DenialReason = 'unauthenticated' | 'expired' | 'forbidden' | 'unavailable';

/**
 * The host's answer to "who is this upgrade request from". The host reads its own HttpOnly session
 * cookie from the request; the package never sees a credential it can log. `expiresInMilliseconds`
 * is the principal's remaining lifetime, relative so that nothing here reads a wall clock: when it
 * elapses the attachment's authority is revoked.
 */
export type Authentication =
  | {
      readonly ok: true;
      /** A stable identifier of the trusted principal. Never taken from the client. */
      readonly subject: string;
      readonly expiresInMilliseconds: number;
    }
  | { readonly ok: false; readonly denial: DenialReason };

/** What the host decides a principal may run: server-owned, immutable once decided. */
export type LaunchSnapshot = {
  readonly mode: 'pty' | 'pipe';
  readonly profile: ProcessProfile;
  readonly dimensions: TerminalDimensions;
  /** Pipe mode only: whether stdin is opened. Absent means the process has no input channel. */
  readonly acceptsInput?: boolean;
  /**
   * The mounts the process is given (MNT-4), validated, copied and frozen with the rest of the
   * launch. A backend that does not state `supportsMounts` never starts: the client is told
   * `unsupported-runtime`.
   */
  readonly mounts?: readonly MountDeclaration[];
  /**
   * The resource limits (RES-3), validated, copied and frozen. The session core enforces the
   * wall-clock and output-byte limits; a limit the backend does not list in `enforcedLimits` fails
   * startup as `unsupported-runtime`. Never a place for a secret.
   */
  readonly limits?: ResourceLimits;
  /**
   * Host-owned cleanup steps run when the session closes (CLN-8), each bounded by the cleanup
   * deadline. They are where a host captures artifacts and releases what it attached.
   */
  readonly cleanupSteps?: readonly CleanupStep[];
  /**
   * The pinned environment this launch runs in (OC-10): an opaque string the host defined, such as
   * an image digest, validated and copied with the rest of the launch and recorded on the session's
   * `started` and `closed` records. The package never interprets it. A launch that declares one
   * needs the server's `verifyEnvironment`, which accepts it before anything starts; without that
   * option the launch is refused, so a record never claims an environment nobody checked.
   */
  readonly environmentRef?: string;
  /**
   * The application checkpoint this session restores (OC-10): a descriptor the host read and parsed
   * with `parseCheckpointDescriptor`. It is validated again before anything starts, and the
   * launch's `environmentRef` must be present and equal the descriptor's, or the restore is refused
   * and nothing starts. The session is a new one: it never resumes the producing session, and the
   * package opens none of the descriptor's artifact references, which stay the host's to resolve.
   */
  readonly restoreFrom?: CheckpointDescriptor;
};

export type AuthorizationRequest = {
  /** The subject `authenticate` returned for this upgrade. */
  readonly subject: string;
  /** The profile identifier the client named in the upgrade URL: untrusted, the host maps it. */
  readonly profileId: string;
  /** The session identity the client asked to attach to: untrusted, a fresh identity is required. */
  readonly sessionId: string;
  readonly requestedMode: RequestedMode;
  /** The only operation an attachment performs; input, resize and stop follow from the grant. */
  readonly operation: 'attach';
  /**
   * The `token` field of the client's `hello`. It is the host's own opaque attachment value, never
   * the session cookie, and the package neither logs nor echoes it.
   */
  readonly ticket: string;
};

/**
 * The host's authorization. Allowed, it carries the whole immutable launch decision: the package
 * copies and freezes it before anything starts, so the host mutating its objects later changes
 * nothing. Denied, it carries only a typed reason.
 */
export type Authorization =
  | {
      readonly allowed: true;
      readonly grant: AttachmentGrant;
      readonly launch: LaunchSnapshot;
    }
  | { readonly allowed: false; readonly denial: DenialReason };

/** The callbacks a host must supply. Neither has a default: an unauthenticated server cannot be built. */
export type TerminalHostCallbacks = {
  authenticate(request: Request): Promise<Authentication> | Authentication;
  authorize(request: AuthorizationRequest): Promise<Authorization> | Authorization;
};

/** Turns an authorized launch into the process a session hosts. Nothing starts until the session does. */
export type CreateProcess = (launch: LaunchSnapshot) => HostedProcess;

/** What the upgrade stores on the socket: the trusted subject and lifetime, and the validated profile name. */
export type SocketData = {
  readonly subject: string;
  readonly expiresInMilliseconds: number;
  readonly profileId: string;
};

export type TerminalWebSocketServerOptions = {
  readonly host: TerminalHostCallbacks;
  readonly createProcess: CreateProcess;
  /** The origins allowed to open a terminal. Required and non-empty; a request with none is denied. */
  readonly allowedOrigins: readonly string[];
  /**
   * Admit plain `http:` upgrades for local development. It works only when the listener is bound
   * to loopback and the peer is loopback, and origin and authentication still apply.
   */
  readonly allowInsecureLoopback?: boolean;
  /**
   * The hostname the host passed to `Bun.serve`. Required, and must be a loopback address or
   * `localhost`, when `allowInsecureLoopback` is set. The server's own `hostname` is never trusted
   * for this: `Bun.serve({ port })` listens on every interface yet reports `localhost`.
   */
  readonly boundHostname?: string;
  /**
   * Which `SessionSlot` holds a subject's session. Required, with no default: how many sessions a
   * principal may have, how long a slot is kept, and when a quarantined one is cleared are the
   * host's decisions, and a package default would grow without bound.
   */
  readonly slotFor: (subject: string) => SessionSlot;
  /**
   * Exact IP addresses of reverse proxies that terminate TLS. Only a request whose peer address is
   * listed has its `X-Forwarded-Proto` honored (the last value, and only `https`). Default: none,
   * so the scheme comes from the URL alone. Ranges are not supported; list each address.
   */
  readonly trustedProxies?: readonly string[];
  /**
   * Whether the host accepts a pinned environment (OC-10). It is called with the launch's
   * `environmentRef` after `authorize` and before the process is made, the slot taken or any record
   * written, and only that exact value is recorded. Only `true` accepts. Any other answer refuses
   * and closes 1008, and a throw or a rejected promise means the host could not decide and closes
   * 1013, as `authorize` does; either way nothing starts. A launch that declares a ref while this is absent is refused (1011).
   * The package cannot check what a ref names: pinning and enforcing it are the host's (SEM-109).
   */
  readonly verifyEnvironment?: (environmentRef: string) => Promise<boolean> | boolean;
  readonly clock?: SessionClock;
  readonly budgets?: Partial<SessionBudgets>;
  readonly limits?: WebSocketLimits;
  /**
   * The durable store of each session's final state. With `workspaceIdFor`, the server writes a
   * `started` record after the slot admits a session and before the backend starts, and the `closed`
   * record once the session has closed, so a returning client can be told the prior process's fate.
   * Both options are set or neither is.
   */
  readonly records?: SessionRecordStore;
  /**
   * Maps an authenticated subject to the host's workspace identity (IDN-4). It runs before
   * `authorize`, keeps the mapping outside the client's control, and keys every record. Required with
   * `records`. A throw, or an answer that is not a short string, closes the socket with 1013.
   */
  readonly workspaceIdFor?: (subject: string) => string;
  /**
   * Called when a final record could not be written. The session's outcome stands, the fate reads
   * `unknown`, and the slot stays quarantined until `retryRecordWrites` succeeds. A throw is ignored.
   */
  readonly onRecordError?: (report: RecordErrorReport) => void;
  /** An opaque identifier of this host process start, stored on each `started` record. */
  readonly hostIncarnation?: string;
  /** The wall clock the records' timestamps read. Defaults to the system clock. */
  readonly recordedAt?: () => Date;
};

/** A final record that could not be written. */
export type RecordErrorReport = {
  /** The record's key. */
  readonly key: ExecutionKey;
  /** The store's rejection, or a `SessionRecordError` with code `write-refused` when it refused the write. */
  readonly error: unknown;
};

/** Bounds on the transport, each with its own permitted range. */
export type WebSocketLimits = {
  /** The payload budget advertised to the client. Defaults to 64 KiB. */
  readonly maxFrameBytes?: number;
  /** The operation FIFO depth advertised to the client. Defaults to the session's. */
  readonly maxQueuedOperations?: number;
  /** Bytes the socket may hold unsent before the connection is failed. Defaults to 1 MiB. */
  readonly maximumBufferedBytes?: number;
  /** How long a socket may stay open without a valid `hello`. Defaults to 10 s. */
  readonly handshakeDeadlineMilliseconds?: number;
  /** How often the host pings an attached client. Defaults to 10 s, a third of the liveness deadline. */
  readonly pingIntervalMilliseconds?: number;
  /** How long the host's `authenticate` may take before the upgrade is refused as unavailable. Defaults to 5 s. */
  readonly authenticateDeadlineMilliseconds?: number;
  /** Sockets that may be open or upgrading at once. Defaults to 64. */
  readonly maximumConnections?: number;
};
