import type {
  WorkerPairingCommand,
  WorkerPairingStatus,
} from '@lostgradient/backchannel/worker-contracts';
import type { Storage } from '@lostgradient/storage';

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
      /** `confirmed` only when the controller accepted or reported the revocation. */
      remoteRevocation: 'confirmed' | 'unconfirmed' | 'not_applicable';
      secrets: 'removed' | 'retained';
    }>;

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
      /** How many discarded secrets still await deletion. */
      pendingSecretDeletions: number;
    }>;

/**
 * The answer of a generation-bound authority check. It has the shape of the `currentAuthority`
 * callback an engine adapter receives (COR-3228), and uses only that contract's outcomes and
 * reasons: an expired or removed grant is `grant_revoked`, a superseded session is
 * `generation_changed`, and a controller not heard from in time is `heartbeat_stale`.
 */
export type WorkerHostAuthority =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      outcome: 'revoked' | 'changed' | 'offline';
      reason:
        'grant_revoked' | 'grant_principal_mismatch' | 'generation_changed' | 'heartbeat_stale';
    }>;

/** One admitted session. It is bound to a generation and can only close. */
export type WorkerHostSession = Readonly<{
  generation: number;
  /** Answers at once from the last revalidation, the clock and local supersession. */
  currentAuthority(): WorkerHostAuthority;
  /** Reads storage and the controller again, then answers. */
  revalidate(): Promise<WorkerHostAuthority>;
}>;
