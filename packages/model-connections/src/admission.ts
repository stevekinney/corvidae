import type {
  BillingSelection,
  ExecutionEnvironment,
  ProviderCapability,
  ProviderRestriction,
  WorkloadKind,
} from './capability.ts';
import type { ConnectionAuth, ConnectionBilling, ModelConnection } from './descriptor.ts';
import { classifyProviderFailure, type ProviderFailureCode } from './provider-failure.ts';
import {
  createModelConnectionResolver,
  judge,
  type ConnectionAuthority,
  type CredentialReader,
  type ModelConnectionHandle,
  type RefusalReason,
  type ResolutionRequest,
} from './resolver.ts';

/**
 * What a caller asks admission for. Every field after `deployment` is a claim: the host confirms
 * each against its own records, and the connection's mode and billing come from the canonical
 * descriptor, never from here.
 */
export interface AdmissionRequest extends ResolutionRequest {
  readonly workload: WorkloadKind;
  /** The environment the caller says it runs in. The host's confirmed environment must equal it. */
  readonly environment: ExecutionEnvironment;
  readonly mode: ConnectionAuth;
  readonly billing: ConnectionBilling;
  /** The explicit selection this call relies on. */
  readonly selectionId: string;
}

/** The host's current view of one connection's eligibility for one request. */
export interface AdmissionSnapshot {
  /** What the connection's provider supports, or `null` when the host has no declaration. */
  readonly capability: ProviderCapability | null;
  /** The environment the host itself confirms for this deployment. */
  readonly environment: ExecutionEnvironment;
  /** The grants the principal holds on the installation now. */
  readonly grants: readonly string[];
  readonly principalRestriction: ProviderRestriction;
  readonly installationRestriction: ProviderRestriction;
  /** The principal's current explicit selection for this connection, or `null` for none. */
  readonly selection: BillingSelection | null;
  /** The account the connection is currently bound to. */
  readonly accountId: string;
  /** Whether a person is present for this call, as the host confirms it. */
  readonly workload: WorkloadKind;
  /**
   * The host's own ordering counter now: the generation of the newest selection it has recorded.
   * A selection's `generation` is assigned by the host when the person makes it.
   */
  readonly generation: number;
}

/** Read-only host policy. Returns `null` when the host holds nothing for the connection. */
export interface AdmissionAuthority {
  lookup(request: AdmissionRequest, connectionId: string): Promise<AdmissionSnapshot | null>;
}

export type AdmissionReason =
  | RefusalReason
  | 'missing-evidence'
  | 'missing-selection'
  | 'selection-mismatch'
  | 'selection-blocked'
  | 'claim-mismatch'
  | 'account-changed'
  | 'environment-mismatch'
  | 'workload-mismatch'
  | 'invalid-scope'
  | 'missing-grant'
  | 'restriction-widened'
  | 'deployment-not-supported'
  | 'workload-not-allowed'
  | 'billing-not-supported'
  | 'mode-not-supported'
  | 'restricted-by-principal'
  | 'restricted-by-installation';

/**
 * The auditable result of one admission. It names the connection and takes its mode and billing
 * from the canonical descriptor (`null` while the connection is unknown). It never carries a
 * credential or a provider's message.
 */
export interface AdmissionRecord {
  readonly outcome: 'admitted' | 'denied' | 'failed';
  readonly reason: AdmissionReason | 'admitted' | 'provider-failure';
  readonly connectionId: string;
  readonly mode: ConnectionAuth | null;
  readonly billing: ConnectionBilling | null;
  readonly workload: WorkloadKind;
  readonly environment: ExecutionEnvironment;
  readonly selectionId: string;
  readonly failure?: ProviderFailureCode;
}

export type AdmissionResult =
  | { readonly ok: true; readonly handle: ModelConnectionHandle; readonly record: AdmissionRecord }
  | { readonly ok: false; readonly record: AdmissionRecord };

export type DispatchResult<Value> =
  | { readonly ok: true; readonly value: Value; readonly record: AdmissionRecord }
  | { readonly ok: false; readonly record: AdmissionRecord };

export interface ProviderAdmission {
  /** Judge eligibility, read the credential and judge again. Never retries and never falls back. */
  admit(connection: ModelConnection, request: AdmissionRequest): Promise<AdmissionResult>;
  /**
   * Admit, run one call with the handle, and map a failure to a stable code. Any failure,
   * including an uncertain completion, blocks the selection it ran under: a retry or a
   * replacement needs a new explicit selection, and no other connection is ever tried.
   */
  dispatch<Value>(
    connection: ModelConnection,
    request: AdmissionRequest,
    run: (handle: ModelConnectionHandle) => Promise<Value>,
  ): Promise<DispatchResult<Value>>;
}

export interface ProviderAdmissionOptions {
  readonly authority: ConnectionAuthority;
  readonly admission: AdmissionAuthority;
  readonly readCredential: CredentialReader;
}

function wellFormedGrants(grants: readonly string[]): boolean {
  return grants.every(
    (grant) => typeof grant === 'string' && grant.length > 0 && !grant.includes('*'),
  );
}

/** A value of a restriction that the provider's own declaration does not offer. */
function widens(restriction: ProviderRestriction, capability: ProviderCapability): boolean {
  const outside = <Value>(
    asked: readonly Value[] | undefined,
    offered: readonly Value[],
  ): boolean => asked !== undefined && asked.some((value) => !offered.includes(value));
  return (
    outside(restriction.deployments, capability.deployments) ||
    outside(restriction.workloads, capability.workloads) ||
    outside(restriction.billing, capability.billing) ||
    outside(restriction.modes, capability.modes)
  );
}

type Dimension = 'deployments' | 'workloads' | 'billing' | 'modes';

function permitted(
  dimension: Dimension,
  value: string,
  capability: ProviderCapability,
  snapshot: AdmissionSnapshot,
  unsupported: AdmissionReason,
): AdmissionReason | null {
  if (!(capability[dimension] as readonly string[]).includes(value)) return unsupported;
  const principal = snapshot.principalRestriction[dimension] as readonly string[] | undefined;
  if (principal !== undefined && !principal.includes(value)) return 'restricted-by-principal';
  const installation = snapshot.installationRestriction[dimension] as readonly string[] | undefined;
  if (installation !== undefined && !installation.includes(value)) {
    return 'restricted-by-installation';
  }
  return null;
}

/**
 * Judge one request against the canonical descriptor and the host's snapshot. Returns the first
 * reason to deny, or `null`. It reads no credential and takes no claim at its word.
 */
function evaluate(
  canonical: ModelConnection,
  request: AdmissionRequest,
  snapshot: AdmissionSnapshot,
  spentThrough: number,
): AdmissionReason | null {
  const capability = snapshot.capability;
  if (capability === null || capability.provenance.length === 0) return 'missing-evidence';
  if (request.mode !== canonical.auth || request.billing !== canonical.billing) {
    return 'claim-mismatch';
  }
  const selection = snapshot.selection;
  if (selection === null) return 'missing-selection';
  if (
    selection.selectionId !== request.selectionId ||
    selection.connectionId !== canonical.id ||
    selection.mode !== canonical.auth ||
    selection.billing !== canonical.billing
  ) {
    return 'selection-mismatch';
  }
  // A selection numbered after the host's own generation contradicts the host.
  if (selection.generation > snapshot.generation) return 'selection-mismatch';
  if (selection.generation <= spentThrough) return 'selection-blocked';
  if (selection.accountId !== snapshot.accountId) return 'account-changed';
  if (request.environment !== snapshot.environment) return 'environment-mismatch';
  if (request.workload !== snapshot.workload) return 'workload-mismatch';
  if (!wellFormedGrants(snapshot.grants)) return 'invalid-scope';
  if (!capability.grants.every((grant) => snapshot.grants.includes(grant))) return 'missing-grant';
  if (
    widens(snapshot.principalRestriction, capability) ||
    widens(snapshot.installationRestriction, capability)
  ) {
    return 'restriction-widened';
  }
  return (
    permitted(
      'deployments',
      snapshot.environment,
      capability,
      snapshot,
      'deployment-not-supported',
    ) ??
    permitted('workloads', snapshot.workload, capability, snapshot, 'workload-not-allowed') ??
    permitted('billing', canonical.billing, capability, snapshot, 'billing-not-supported') ??
    permitted('modes', canonical.auth, capability, snapshot, 'mode-not-supported')
  );
}

/** The host-confirmed values an admission record reports instead of the caller's claims. */
interface Confirmed {
  readonly workload: WorkloadKind;
  readonly environment: ExecutionEnvironment;
}

type Verdict =
  | {
      readonly allowed: true;
      readonly canonical: ModelConnection;
      readonly confirmed: Confirmed;
    }
  | {
      readonly allowed: false;
      readonly reason: AdmissionReason;
      readonly canonical: ModelConnection | undefined;
      readonly confirmed: Confirmed | undefined;
    };

/**
 * Compose the connection resolver with eligibility and explicit billing selection. Eligibility
 * is judged before the credential reader runs, again immediately before it runs, and a last time
 * after the resolver returns; the last judgement follows no await before the handle is returned.
 */
export function createProviderAdmission(options: ProviderAdmissionOptions): ProviderAdmission {
  const { authority, admission, readCredential } = options;
  // Per admission scope: the host generation up to which every selection is spent. While a
  // failure's generation is being read the scope is closed to every selection.
  const spent = new Map<string, { settled: number; pending: number }>();
  const scopeOf = (request: ResolutionRequest): string =>
    JSON.stringify([request.principal, request.workspace]);
  const spentThrough = (scope: string): number => {
    const state = spent.get(scope);
    if (state === undefined) return -1;
    return state.pending > 0 ? Number.POSITIVE_INFINITY : state.settled;
  };

  /**
   * A failure spends every selection that existed in the scope: the scope closes at once, then
   * reopens for selections the host numbers after its current generation. If the host cannot
   * answer, the scope stays closed.
   */
  async function invalidate(request: AdmissionRequest, connectionId: string): Promise<void> {
    const scope = scopeOf(request);
    const state = spent.get(scope) ?? { settled: -1, pending: 0 };
    spent.set(scope, state);
    state.pending += 1;
    try {
      const snapshot = await admission.lookup(request, connectionId);
      if (snapshot !== null) state.settled = Math.max(state.settled, snapshot.generation);
      else state.settled = Number.POSITIVE_INFINITY;
    } catch {
      state.settled = Number.POSITIVE_INFINITY;
    }
    state.pending -= 1;
  }

  async function verdict(supplied: ModelConnection, request: AdmissionRequest): Promise<Verdict> {
    let lookups: [
      Awaited<ReturnType<ConnectionAuthority['lookup']>>,
      Awaited<ReturnType<AdmissionAuthority['lookup']>>,
    ];
    try {
      lookups = await Promise.all([
        authority.lookup(request, supplied.id),
        admission.lookup(request, supplied.id),
      ]);
    } catch {
      return {
        allowed: false,
        reason: 'authority-unavailable',
        canonical: undefined,
        confirmed: undefined,
      };
    }
    const [connectionSnapshot, snapshot] = lookups;
    const judged = judge(supplied, request, connectionSnapshot);
    if ('refusal' in judged) {
      return { allowed: false, reason: judged.refusal, canonical: undefined, confirmed: undefined };
    }
    const canonical = judged.canonical;
    if (snapshot === null) {
      return { allowed: false, reason: 'missing-evidence', canonical, confirmed: undefined };
    }
    const reason = evaluate(canonical, request, snapshot, spentThrough(scopeOf(request)));
    const confirmed = { workload: snapshot.workload, environment: snapshot.environment };
    return reason === null
      ? { allowed: true, canonical, confirmed }
      : { allowed: false, reason, canonical, confirmed };
  }

  function record(
    request: AdmissionRequest,
    canonical: ModelConnection | undefined,
    outcome: AdmissionRecord['outcome'],
    reason: AdmissionRecord['reason'],
    connectionId: string,
    confirmed: Confirmed | undefined,
  ): AdmissionRecord {
    return {
      outcome,
      reason,
      connectionId,
      mode: canonical?.auth ?? null,
      billing: canonical?.billing ?? null,
      workload: confirmed?.workload ?? request.workload,
      environment: confirmed?.environment ?? request.environment,
      selectionId: request.selectionId,
    };
  }

  async function admit(
    connectionInput: ModelConnection,
    requestInput: AdmissionRequest,
  ): Promise<AdmissionResult> {
    // Snapshot both inputs before the first await: the caller may mutate them mid-lookup.
    const supplied: ModelConnection = Object.freeze({ ...connectionInput });
    const request: AdmissionRequest = Object.freeze({ ...requestInput });
    const deny = (
      reason: AdmissionReason,
      canonical?: ModelConnection,
      confirmed?: Confirmed,
    ): AdmissionResult => ({
      ok: false,
      record: record(request, canonical, 'denied', reason, supplied.id, confirmed),
    });

    const first = await verdict(supplied, request);
    if (!first.allowed) return deny(first.reason, first.canonical, first.confirmed);

    let lateDenial: Extract<Verdict, { allowed: false }> | undefined;
    const resolver = createModelConnectionResolver({
      authority,
      readCredential: async (reference) => {
        const gate = await verdict(supplied, request);
        if (!gate.allowed) {
          lateDenial = gate;
          throw new Error('denied');
        }
        return readCredential(reference);
      },
    });
    const resolved = await resolver.resolve(supplied, request);
    if (lateDenial !== undefined) {
      return deny(lateDenial.reason, lateDenial.canonical, lateDenial.confirmed);
    }
    if (!resolved.ok) return deny(resolved.reason, first.canonical, first.confirmed);

    const last = await verdict(supplied, request);
    if (!last.allowed) return deny(last.reason, last.canonical, last.confirmed);
    return {
      ok: true,
      handle: resolved.handle,
      record: record(request, last.canonical, 'admitted', 'admitted', supplied.id, last.confirmed),
    };
  }

  return {
    admit,
    async dispatch(connection, requestInput, run) {
      const request: AdmissionRequest = Object.freeze({ ...requestInput });
      const admitted = await admit(connection, request);
      if (!admitted.ok) return { ok: false, record: admitted.record };
      try {
        return { ok: true, value: await run(admitted.handle), record: admitted.record };
      } catch (error) {
        const failure = classifyProviderFailure(error);
        await invalidate(request, connection.id);
        return {
          ok: false,
          record: { ...admitted.record, outcome: 'failed', reason: 'provider-failure', failure },
        };
      }
    },
  };
}
