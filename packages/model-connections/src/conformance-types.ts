import type { AdmissionReason, AdmissionRequest, ProviderAdmission } from './admission.ts';
import type { ConnectionBilling, ConnectionPurpose, ModelConnection } from './descriptor.ts';
import type { DiscoveryProviderRequest } from './discovery.ts';
import type { ProviderFailureCode } from './provider-failure.ts';

/** The ways a connection reaches a provider: a metered key, a subscription plan, or a local runtime. */
export type ConformanceMode = 'api' | 'subscription' | 'local';

/** Direct model inference, or an agent harness that runs a task on the provider's own loop. */
export type ConformanceLane = 'inference' | 'harness';

/**
 * What a provider integration says it can do. The suite runs only what is declared and reports
 * everything else as an explicit `unavailable` decision; a declared ability that does not work
 * fails.
 */
export interface ProviderAbilities {
  readonly modes: readonly ConformanceMode[];
  readonly purposes: readonly ConnectionPurpose[];
  /** Whether the provider can list the models of an account. */
  readonly discovery: boolean;
  /** Whether the provider reports a measured quota. Without it a quota is `unknown`. */
  readonly liveQuota: boolean;
  /** Whether a call stops when the caller aborts it. */
  readonly cancellation: boolean;
}

/** One request to a model, as a direct inference caller makes it. A provider call serves each segment. */
export interface InferenceInput {
  readonly prompt: string;
  readonly segments: number;
}

/** One task for an agent harness. A provider call serves each step. */
export interface HarnessInput {
  readonly task: string;
  readonly steps: number;
}

export type UnavailableReason = AdmissionReason | 'unsupported-mode' | 'unsupported-purpose';

/**
 * What an adapter emits while a call runs. Exactly one `terminal` event ends a call, and nothing
 * follows it. A terminal event carries a code and never a provider's message or a credential.
 */
export type AdapterEvent =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'terminal';
      readonly outcome: 'completed';
      /** The account and payer the provider reports having served. */
      readonly accountId: string;
      readonly billing: ConnectionBilling;
    }
  | { readonly type: 'terminal'; readonly outcome: 'failed'; readonly failure: ProviderFailureCode }
  | { readonly type: 'terminal'; readonly outcome: 'cancelled' }
  | {
      readonly type: 'terminal';
      readonly outcome: 'unavailable';
      readonly reason: UnavailableReason;
    };

/** What an adapter receives for one call. The host owns every field. */
export interface AdapterContext {
  /** The host's admission: every provider call goes through `dispatch` so the host judges it again. */
  readonly admission: ProviderAdmission;
  readonly connection: ModelConnection;
  readonly request: AdmissionRequest;
  readonly signal: AbortSignal;
}

/** The two methods the suite exercises separately. Direct inference and harness runs never share a fixture. */
export interface ProviderAdapter {
  readonly abilities: ProviderAbilities;
  /** The provider side of `createModelDiscovery`: the host's account comes in on the request. */
  discover?(request: DiscoveryProviderRequest): Promise<unknown>;
  infer?(context: AdapterContext, input: InferenceInput): AsyncIterable<AdapterEvent>;
  harness?(context: AdapterContext, input: HarnessInput): AsyncIterable<AdapterEvent>;
}

/** What the provider's own wire sends back for one call. */
export type WireEvent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'end'; readonly accountId: string; readonly billing: ConnectionBilling }
  | { readonly type: 'aborted' };

/** One call to the provider's wire. A call without a credential is a local runtime's. */
export interface WireCall {
  readonly credential: string | undefined;
  readonly billing: ConnectionBilling;
  readonly input: string;
  readonly signal: AbortSignal;
}

/** The provider an adapter talks to. The suite hands the adapter a fake one; a real adapter wraps its SDK. */
export interface ProviderWire {
  stream(call: WireCall): AsyncIterable<WireEvent>;
  discover(call: { readonly accountId: string }): Promise<unknown>;
}

/** Builds one adapter over a wire. The suite calls it once per case, so no state survives between cases. */
export type AdapterFactory = (wire: ProviderWire) => ProviderAdapter;

export type DecisionStatus = 'pass' | 'fail' | 'unavailable';

/**
 * The fixed vocabulary of reasons a decision can carry. A reason says which check failed or why a
 * case could not run; it never holds a request, a credential or a provider's message.
 */
export type ConformanceReason =
  | 'ok'
  | 'adapter-threw'
  | 'too-many-events'
  | 'secret-leak'
  | 'no-terminal'
  | 'double-terminal'
  | 'event-after-terminal'
  | 'not-completed'
  | 'output-ignores-input'
  | 'dispatch-count'
  | 'wrong-account'
  | 'wrong-payer'
  | 'failure-not-recorded'
  | 'wrong-failure'
  | 'dispatch-after-revocation'
  | 'wrong-unavailable-reason'
  | 'credential-read-after-refusal'
  | 'not-cancelled'
  | 'dispatch-after-cancel'
  | 'cancellation-recorded-as-failure'
  | 'retried-elsewhere'
  | 'wrong-catalog'
  | 'discovery-failed'
  | 'fabricated-quota'
  | 'wrong-quota'
  | 'ran-unsupported-mode'
  | 'ran-unsupported-purpose'
  | 'declared-entry-missing'
  | 'mode-not-supported'
  | 'purpose-not-supported'
  | 'discovery-unsupported'
  | 'live-quota-unsupported'
  | 'cancellation-unsupported'
  | 'no-credential';

/** One case's outcome. `caseId` is `<lane>/<mode>/<check>`; nothing here carries content. */
export interface CaseDecision {
  readonly caseId: string;
  readonly lane: ConformanceLane;
  readonly mode: ConformanceMode;
  readonly status: DecisionStatus;
  readonly reason: ConformanceReason;
  /** How many provider calls the case made. */
  readonly dispatches: number;
}

export interface ConformanceReport {
  readonly decisions: readonly CaseDecision[];
  /** The ids of the cases that failed. Empty means the adapter conforms. */
  readonly failed: readonly string[];
}
