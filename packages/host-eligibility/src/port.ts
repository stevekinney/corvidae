/**
 * What a host's eligibility answers, as types alone, so a package that only takes one as a port names
 * it without carrying the implementation or the sign-in library the implementation imports.
 *
 * @module host-eligibility/port
 */
import type {
  AdmissionReason,
  AdmissionRecord,
  AdmissionRequest,
  BillingSelection,
  ExecutionEnvironment,
  ModelConnection,
  ModelConnectionHandle,
  ProviderAdmission,
  WorkloadKind,
} from '@lostgradient/model-connections';

/** Who started the call, as the host's own run record says: never a request field. */
export type HostWorkload = 'direct' | 'harness' | 'delegated' | 'scheduled';

/** The class of cause a person or a browser may be told. It names no account, credential or message. */
export type SafeExplanation =
  | 'deployment'
  | 'selection'
  | 'permission'
  | 'workload'
  | 'billing'
  | 'unsupported'
  | 'unavailable';

/** A passing cause: something could not be read, or the credential changed under the call. */
export type Passing = 'unread' | 'changed';

/** What a caller says about itself. Admission denies a claim the host does not confirm. */
export type HostClaims = {
  readonly environment?: ExecutionEnvironment;
  readonly workload?: WorkloadKind;
  readonly mode?: ModelConnection['auth'];
  readonly billing?: ModelConnection['billing'];
};

export type HostDecision =
  | { readonly eligible: true; readonly record: AdmissionRecord }
  | {
      readonly eligible: false;
      readonly explanation: SafeExplanation;
      readonly reason: AdmissionReason | 'deployment';
      readonly record?: AdmissionRecord;
    };

/** A call refused before it ran. */
export type HostRefusal = {
  readonly ok: false;
  readonly explanation: SafeExplanation;
  readonly reason: AdmissionReason | 'deployment';
  /** The error the credential reader threw, when a denial was `credential-unavailable`. */
  readonly credentialError?: unknown;
};

/** The adapter. `createHostEligibility` makes one. */
export type HostEligibility = {
  /** Whether the host can offer a person the sign-in of `connectionId` here (no selection yet). */
  canConnect(connectionId: string): Promise<boolean>;
  /** The decision for status and catalog: the same judgement as {@link bind}'s, reading no credential. */
  decide(connectionId: string, workload: HostWorkload, claims?: HostClaims): Promise<HostDecision>;
  /** Judge, read the credential and hand back its handle. Records nothing on a later failure. */
  admit(
    connectionId: string,
    workload: HostWorkload,
    claims?: HostClaims,
  ): Promise<{ readonly ok: true; readonly handle: ModelConnectionHandle } | HostRefusal>;
  /**
   * The admission one call of the connection is dispatched through, with the descriptor and the
   * request it is judged under. It is for one call: the descriptor is the one the host holds now,
   * and every admission of it reads the host's state again. A provider entry that admits each of
   * its own requests (`operative-openai/connection`) takes these three.
   */
  bind(
    connectionId: string,
    workload: HostWorkload,
    /**
     * Whether the member this call runs for may use the connection (COR-3235). Read with the
     * host's authority before any credential and again after the last await before each send.
     * Absent where the home has one person.
     */
    permit?: () => Promise<boolean>,
  ): Promise<
    | {
        readonly ok: true;
        /** Whether a request was refused because the member may not use the connection. */
        readonly notPermitted: () => boolean;
        readonly admission: ProviderAdmission;
        readonly connection: ModelConnection;
        readonly request: AdmissionRequest;
        /** What the credential read threw during this call, for the caller's typed handling. */
        readonly credentialError: () => unknown;
        /** Why a request of this call was refused, unsent, for a cause that passes. */
        readonly passing: () => Passing | undefined;
      }
    | HostRefusal
  >;
  /** Records the person's explicit selection of the connection as it is now, numbered by the host. */
  select(connectionId: string): Promise<BillingSelection>;
};
