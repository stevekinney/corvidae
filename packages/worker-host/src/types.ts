import type {
  WorkerAuthorityCheck,
  WorkerEngineAdapter,
  WorkerHeartbeat,
  WorkerPairingCommand,
  WorkerPairingStatus,
  WorkerPositionRequest,
  WorkerRefusal,
  WorkerRegistrationRequest,
} from '@lostgradient/backchannel/worker-contracts';
import type { RuntimeTimers } from '@lostgradient/lifecycle';
import type { BatchOperation, ConditionalBatchCondition, Storage } from '@lostgradient/storage';

/** A machine credential. `keyId` is a public handle; `secret` never leaves the two ports below. */
export type WorkerCredential = Readonly<{ keyId: string; secret: string }>;

/** Where secrets live. A reference is opaque and safe to store in public configuration. */
export type WorkerSecretStore = Readonly<{
  put(reference: string, secret: string): Promise<void>;
  get(reference: string): Promise<string | undefined>;
  /** Removes the entry. Removing a missing entry succeeds. */
  delete(reference: string): Promise<void>;
}>;

export type WorkerDestination = Readonly<{
  origin: string;
  scopeId: string;
  installationId: string;
}>;

/** The controller's authenticated answer about one attempt. It is read strictly. */
export type WorkerControllerView = Readonly<{
  status: WorkerPairingStatus;
  /** The owner the controller bound, once the owner has confirmed. Opaque and public. */
  principalId?: string;
  /** When the grant stops, in epoch milliseconds. Required once the binding is active. */
  grantExpiresAt?: number;
}>;

/**
 * The host's adapter to one control plane. It owns transport, proof of possession and owner
 * authentication for revocation. Every answer is untrusted and every thrown error is discarded.
 */
export type WorkerController = Readonly<{
  /** The controller's pairing generation for this installation, or 0 if it has none. */
  readGeneration(destination: WorkerDestination): Promise<number>;
  /** An authenticated status read for this credential's attempt, or `undefined`. */
  observe(
    query: WorkerDestination & Readonly<{ attemptId: string }>,
    credential: WorkerCredential,
  ): Promise<WorkerControllerView | undefined>;
  /**
   * Sends one pairing command. Only an own `ok: true` counts as accepted. The contract lets only
   * the owner revoke, so the adapter authenticates a `revoke` as the owner or answers not ok, and
   * the host then reports the revocation as unconfirmed.
   */
  send(
    command: WorkerPairingCommand,
    proof: Readonly<{ credential?: WorkerCredential; replacement?: WorkerCredential }>,
  ): Promise<Readonly<{ ok: boolean }>>;
  /**
   * Presents where this home stands, proved as `observe` is. `undefined` is a controller that has
   * no such question, or no active binding for this credential's attempt.
   */
  position(
    request: WorkerPositionRequest,
    credential: WorkerCredential,
  ): Promise<Readonly<{ accepted: boolean }> | undefined>;
}>;

export type WorkerBindingConfiguration = Readonly<{
  /** The one control plane, as an exact origin. */
  origin: string;
  scopeId: string;
  /** How long one successful revalidation keeps a session admitted. Defaults to one minute. */
  revalidationWindowMilliseconds?: number;
}>;

export type WorkerBindingPorts = Readonly<{
  storage: Storage;
  secrets: WorkerSecretStore;
  controller: WorkerController;
  /** Makes a new machine credential. */
  createCredential(): Promise<WorkerCredential>;
  /** Epoch milliseconds. */
  now(): number;
  /** Defaults to `crypto.randomUUID`. */
  randomId?(): string;
}>;

/** What the operator is asked to approve before this host claims a binding. */
export type WorkerEnrollmentConfirmation = WorkerDestination &
  Readonly<{ principalId: string; attemptId: string; generation: number }>;

/** Closed codes. No result, error or status ever carries adapter text, a secret or a reference. */
export type WorkerBindingCode =
  | 'already_bound'
  | 'awaiting_confirmation'
  | 'bound_elsewhere'
  | 'confirmation_declined'
  | 'confirmation_unavailable'
  | 'conflict'
  | 'controller_refused'
  | 'controller_unavailable'
  | 'expired'
  | 'invalid_record'
  | 'not_bound'
  /** The controller has seen this home move on since: it is a copy from before that. */
  | 'old_copy'
  | 'principal_changed'
  | 'revoked'
  | 'secret_unavailable'
  | 'stale_generation'
  | 'storage_unavailable'
  | 'unpair_required'
  | 'unsupported_version';

export type WorkerBindingRefusal = Readonly<{ ok: false; code: WorkerBindingCode }>;

/** A successful operation. `retained` means a secret could not be deleted and will be retried. */
export type WorkerBindingSuccess = Readonly<{
  ok: true;
  generation: number;
  secrets: 'removed' | 'retained';
}>;

export type WorkerUnpairResult =
  | WorkerBindingRefusal
  | Readonly<{
      ok: true;
      local: 'removed' | 'not_bound';
      /**
       * `confirmed` only when the controller accepted or reported the revocation. With
       * `not_bound`, it is what the last completed unpair recorded, or `not_applicable` if none did.
       */
      remoteRevocation: 'confirmed' | 'unconfirmed' | 'not_applicable';
      secrets: 'removed' | 'retained';
    }>;

/**
 * What the controller says of an active binding, from one read that writes nothing. `current` still
 * holds; `expired` holds but its grant has passed; `revoked` is a revocation of this generation;
 * `replaced` is a newer generation; `owner_changed` is another principal; `not_recognized` is no
 * answer for this key and attempt; `old_copy` is a home the controller has seen move on since it was
 * made; `unreachable` is no usable response; and `inconclusive` is a response that decides nothing
 * about this binding.
 */
export type WorkerControllerCheck =
  | WorkerBindingRefusal
  | Readonly<{
      ok: true;
      controller:
        | 'current'
        | 'expired'
        | 'revoked'
        | 'replaced'
        | 'owner_changed'
        | 'not_recognized'
        | 'old_copy'
        | 'unreachable'
        | 'inconclusive';
    }>;

/**
 * Whether a paid call may be made. Only `ok` allows it: the call's record and the home's next
 * position are on disk, and the controller has accepted that position. `conflict` is a condition
 * that no longer held, with nothing written, and `storage_unavailable` a write whose outcome is
 * unknown. After any other code the record may be there, and the call must not be made.
 */
export type WorkerCallRecording = Readonly<{ ok: true }> | WorkerBindingRefusal;

/** Writes `operations` if every condition holds, with the home's next position, and presents it. */
export type WorkerCallRecorder = (
  conditions: readonly ConditionalBatchCondition[],
  operations: readonly BatchOperation[],
) => Promise<WorkerCallRecording>;

export type WorkerBindingStatus =
  | WorkerBindingRefusal
  | Readonly<{
      ok: true;
      state: 'unpaired' | 'pairing' | 'confirmed' | 'active' | 'revoked' | 'unpairing';
      installationId?: string;
      origin?: string;
      scopeId?: string;
      principalId?: string;
      generation: number;
      /** How many discarded secrets the secret store still holds, or cannot be asked about. */
      pendingSecretDeletions: number;
    }>;

/**
 * The answer of a generation-bound authority check: the engine adapter contract's own type, so a
 * session's `currentAuthority` is an adapter's `currentAuthority` callback. An expired or removed
 * grant is `grant_revoked`, another principal `grant_principal_mismatch`, a superseded session
 * `generation_changed`, and a controller not heard from in time `heartbeat_stale`.
 */
export type WorkerHostAuthority = WorkerAuthorityCheck;

/** One admitted session. It is bound to a generation and can only close. */
export type WorkerHostSession = Readonly<{
  generation: number;
  /** Answers at once from the last revalidation, the clock and local supersession. */
  currentAuthority(): WorkerHostAuthority;
  /** Reads storage and the controller again, then answers. */
  revalidate(): Promise<WorkerHostAuthority>;
}>;

/** What the control link tells the host between its answers. */
export type WorkerControlEvents = Readonly<{
  /** This connection is gone. A closed or replaced connection's report is ignored. */
  disconnected(): void;
}>;

/** One open connection to the control plane. Every answer is untrusted and parsed by the host. */
export type WorkerControlConnection = Readonly<{
  register(request: WorkerRegistrationRequest): Promise<unknown>;
  heartbeat(report: WorkerHeartbeat): Promise<unknown>;
  close(): void;
}>;

/** How registration and heartbeats travel. It carries no task: delivery is `host.deliver`. */
export type WorkerControlLink = Readonly<{
  connect(events: WorkerControlEvents): Promise<WorkerControlConnection>;
}>;

export type WorkerHostConfiguration = Readonly<{
  /** The most Activities that run at once. The control plane may assign fewer. */
  slots: number;
  /** The Activity names this installation permits. Only those the adapter also hosts register. */
  activities: readonly string[];
  /** The first reconnect delay; each failure doubles it. Defaults to one second. */
  reconnectBaseMilliseconds?: number;
  /** The longest reconnect delay. Defaults to 30 seconds. */
  reconnectMaximumMilliseconds?: number;
  /** How long one connect and registration may take. Defaults to 30 seconds. */
  acknowledgementTimeoutMilliseconds?: number;
  /**
   * The longest gap between heartbeats, whatever the control plane assigns. Keep it below the
   * binding's revalidation window. Defaults to 30 seconds.
   */
  maximumHeartbeatMilliseconds?: number;
}>;

export type WorkerHostPorts = Readonly<{
  /** The enrollment binding. The host opens one session for its whole life. */
  binding: Readonly<{
    open(): Promise<WorkerBindingRefusal | Readonly<{ ok: true; session: WorkerHostSession }>>;
    status(): Promise<WorkerBindingStatus>;
  }>;
  adapter: WorkerEngineAdapter;
  link: WorkerControlLink;
  timers: RuntimeTimers;
}>;

/**
 * `connecting` has no acknowledged registration, `registered` has one but no current heartbeat,
 * and only `admitting` takes work.
 */
export type WorkerHostState = 'connecting' | 'registered' | 'admitting' | 'draining' | 'stopped';

/**
 * How one delivery ended. `refused` and `cancelled` never invoked the Activity. `unknown` was
 * invoked and abandoned or aborted, so it may or may not have taken effect.
 */
export type WorkerDeliveryResult =
  | Readonly<{ outcome: 'refused'; refusal: WorkerRefusal }>
  | Readonly<{ outcome: 'cancelled' | 'completed' | 'failed' | 'unknown' }>;

/**
 * What the adapter's `drain` had done when the host stopped. `unfinished` means the host stopped
 * first: at the deadline, on `stop`, or because it lost its authority.
 */
export type WorkerDrainResult = Readonly<{ adapter: 'drained' | 'failed' | 'unfinished' }>;

export type WorkerHostStatus = Readonly<{
  state: WorkerHostState;
  /** Not stopped, and the adapter's last registration or heartbeat callback succeeded. */
  healthy: boolean;
  /** Would take new work now, if a slot is free. */
  ready: boolean;
  /** Installed, permitted and accepted by the control plane. */
  activities: readonly string[];
  /** Declared by the adapter and granted by the control plane. */
  capabilities: readonly string[];
  /** Slots held, by admissions in progress and running Activities. */
  inFlight: number;
  slots: number;
}>;
