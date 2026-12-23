/**
 * The local authorization of a Worker's model Activities. The controller names an opaque
 * connection, an exact Activity and what it wants to spend; this machine decides, from its own
 * enrollment and its own user's approvals, whether to make one provider request.
 *
 * - **Activities are code.** The list is taken once, from the objects the host passes. No name,
 *   path or module text arriving later can add one.
 * - **Trust is local.** Origin, scope, principal and generation come from the enrollment; the connection,
 *   models, tools and billing source from the user's approval. A request only claims them.
 * - **The credential stays here.** It is read by the shared admission, handed to the Activity's
 *   `send` and put in no result. Nothing is logged and no thrown message is read.
 * - **The last check awaits nothing.** After the last admission, approval, enrollment and Worker
 *   authority are read synchronously and the credential is handed over in the same turn.
 * - **A sent request is never `denied`.** It is `completed`, a failure the provider stated
 *   (`reauthentication`, `quota`) or `ambiguous`. Nothing is retried and nothing falls back.
 *
 * @module worker-connection
 */
import type {
  WorkerAdapterContext,
  WorkerConnectionReference,
} from '@lostgradient/backchannel/worker-contracts';
import type { HostEligibility } from '@lostgradient/host-eligibility';
import {
  classifyProviderFailure,
  ProviderFailure,
  type AdmissionReason,
  type ConnectionBilling,
  type ConnectionPurpose,
  type ModelConnection,
} from '@lostgradient/model-connections';
import type { RegisteredConnection } from '@lostgradient/model-connections/sign-in-store';
import { z } from 'zod';

import { samePairing, type WorkerPairingIdentity } from './pairing-identity.ts';

/** One request of the controller, version 1. Every field is a claim this machine checks. */
export type WorkerConnectionRequest = Readonly<{
  version: 1;
  /** The exact Activity name. */
  activity: string;
  /** The principal and deployment scope the work runs for. */
  owner: Readonly<{ principal: string; scope: string }>;
  /**
   * The enrollment's pairing generation the controller authorized against. It is not the
   * registration `generation` of the Worker contracts, which the Worker host checks itself.
   */
  enrollmentGeneration: number;
  /** The opaque reference of an approved connection. It carries no address or credential. */
  connection: WorkerConnectionReference;
  /** Who the controller expects to pay. */
  billing: ConnectionBilling;
  /** The model the call uses. */
  model: string;
  /** The tools the call offers the model; empty for none. */
  tools: readonly string[];
}>;

/**
 * What this machine's enrollment says now: the binding's `origin`, `scopeId` as `scope` and
 * `principalId` as `principal`, with the session's pairing generation.
 */
export type WorkerConnectionEnrollment = WorkerPairingIdentity & Readonly<{ generation: number }>;

/**
 * What this machine's user approved for one reference. It belongs to the pairing identity it was
 * made under and admits nothing under any other. It counts again after pairing back with the same
 * control plane, workspace and person, so a host that wants unpairing to end approvals removes them.
 */
export type LocalConnectionGrant = WorkerPairingIdentity &
  Readonly<{
    reference: WorkerConnectionReference;
    /** The connection's identifier in this machine's registry. */
    connectionId: string;
    /**
     * The connection revision the user approved. Pin only a revision the host keeps across restarts:
     * a counter that restarts would later name a different credential with an approved number.
     */
    revision: number;
    billing: ConnectionBilling;
    activities: readonly string[];
    models: readonly string[];
    tools: readonly string[];
  }>;

/** What an Activity's `send` receives. `credential` must not leave the provider request. */
export type WorkerProviderCall = Readonly<{
  /** Absent only for a connection that needs none. */
  credential?: string;
  connection: ModelConnection;
  model: string;
  tools: readonly string[];
  /** The Activity's arguments, copied when `run` was called. */
  input: unknown;
  signal: AbortSignal;
}>;

/** One Activity this installation hosts, as code. */
export type WorkerModelActivity = Readonly<{
  name: string;
  /** The kind of connection it may use: a model call or a harness. */
  purpose: ConnectionPurpose;
  /** The only shape returned to the controller; undeclared object fields are dropped. */
  output: z.ZodType;
  /** Whether its provider or harness can be reached now. Answers at once. */
  available(): boolean;
  /**
   * Makes one provider request, and starts it at once: an approval or authority withdrawn while
   * `send` waits before the request is not seen. It throws a `ProviderFailure` for an answer it can classify.
   * Anything else it throws is an uncertain completion.
   */
  send(call: WorkerProviderCall): Promise<unknown>;
}>;

export type WorkerConnectionPorts = Readonly<{
  activities: readonly WorkerModelActivity[];
  /** Answers at once; `undefined` when this machine is not enrolled. */
  enrollment(): WorkerConnectionEnrollment | undefined;
  /**
   * Answers at once with every approval the user has not withdrawn. Unpairing withdraws none:
   * an approval counts again after pairing back with the same control plane, workspace and person,
   * so a host that wants unpairing to end approvals removes them.
   */
  grants(): readonly LocalConnectionGrant[];
  /** The shared registry of this machine's connections. */
  connections(): Promise<readonly RegisteredConnection[]>;
  /** The shared eligibility of one of this machine's connections. */
  eligibility(connectionId: string): Pick<HostEligibility, 'bind' | 'decide'>;
}>;

/**
 * How one request ended. `dispatched` says whether the provider may have it. Only `ambiguous`
 * leaves the outcome unknown.
 */
export type WorkerConnectionResult =
  | Readonly<{ status: 'completed'; dispatched: true; output: unknown }>
  | Readonly<{ status: 'denied' | 'disconnected'; dispatched: false }>
  | Readonly<{ status: 'reauthentication'; dispatched: boolean }>
  | Readonly<{ status: 'quota' | 'ambiguous'; dispatched: true }>;

/** A connection the user approved and this machine would call now. */
export type WorkerConnectionSummary = Readonly<{
  reference: WorkerConnectionReference;
  provider: string;
  billing: ConnectionBilling;
  activities: readonly string[];
  models: readonly string[];
  tools: readonly string[];
}>;

/** A Worker Activity is work nobody at this machine started. */
const WORKLOAD = 'delegated';

const name = z.string().min(1).max(256);
const requestSchema = z.strictObject({
  version: z.literal(1),
  activity: name,
  owner: z.strictObject({ principal: name, scope: name }),
  enrollmentGeneration: z.int().min(0),
  connection: z.strictObject({ scope: name, id: name }),
  billing: z.enum(['api-key', 'plan', 'platform', 'none']),
  model: name,
  tools: z.array(name).max(128),
});

type Refused = 'denied' | 'disconnected';

type Judged =
  | Readonly<{ refused: Refused }>
  | Readonly<{ grant: LocalConnectionGrant; activity: WorkerModelActivity }>;

const denied = { status: 'denied', dispatched: false } as const;
const disconnected = { status: 'disconnected', dispatched: false } as const;
const ambiguous = { status: 'ambiguous', dispatched: true } as const;

function refusedAs(refused: Refused): WorkerConnectionResult {
  return refused === 'denied' ? denied : disconnected;
}

/** An admission that refused before anything was sent. */
function refusedBy(reason: AdmissionReason | 'admitted' | 'provider-failure') {
  switch (reason) {
    case 'credential-unavailable':
    case 'missing-reference':
    case 'account-changed':
      return { status: 'reauthentication', dispatched: false } as const;
    case 'authority-unavailable':
      return disconnected;
    default:
      return denied;
  }
}

function matches(reference: WorkerConnectionReference, other: WorkerConnectionReference) {
  return reference.scope === other.scope && reference.id === other.id;
}

/** The one approval of `reference`, made under the enrolled pairing. */
function approvalOf(
  approvals: readonly LocalConnectionGrant[],
  reference: WorkerConnectionReference,
  enrolled: WorkerConnectionEnrollment,
): LocalConnectionGrant | undefined {
  const found = approvals.filter((grant) => matches(grant.reference, reference));
  const [grant] = found;
  return found.length === 1 && grant && samePairing(grant, enrolled) ? grant : undefined;
}

/**
 * The base64 characters that only these bytes decide, at each of the three alignments, so they are
 * found inside a longer value such as `user:key` or `Bearer key`.
 */
function base64Fragments(bytes: Buffer): readonly string[] {
  return [0, 1, 2].flatMap((offset) => {
    const fragment = Buffer.concat([Buffer.alloc(offset), bytes])
      .toString('base64')
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
    return fragment === '' ? [] : [fragment, fragment.replaceAll('+', '-').replaceAll('/', '_')];
  });
}

/** Whether `text` holds the whole credential, as it is or as the usual encodings write it. */
function carries(text: string, credential: string): boolean {
  const bytes = Buffer.from(credential, 'utf8');
  // A percent escape may be written in either case.
  const upper = text.replaceAll(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
  return [
    credential,
    JSON.stringify(credential).slice(1, -1),
    encodeURIComponent(credential),
    ...base64Fragments(bytes),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
  ].some((encoding) => text.includes(encoding) || upper.includes(encoding));
}

/** The provider's answer in the Activity's declared shape, unless it carries the credential. */
function filtered(
  activity: WorkerModelActivity,
  answer: unknown,
  credential: string | undefined,
): WorkerConnectionResult {
  const parsed = activity.output.safeParse(answer);
  if (!parsed.success) return ambiguous;
  // A copy through JSON: what is searched is exactly what is returned.
  const text = JSON.stringify(parsed.data) ?? 'null';
  if (credential !== undefined && carries(text, credential)) return ambiguous;
  return { status: 'completed', dispatched: true, output: JSON.parse(text) as unknown };
}

export function createWorkerConnectionActivities(ports: WorkerConnectionPorts) {
  const { enrollment, grants, connections, eligibility } = ports;
  const activities = new Map<string, WorkerModelActivity>(
    ports.activities.map((activity) => [
      activity.name,
      Object.freeze({
        name: activity.name,
        purpose: activity.purpose,
        output: activity.output,
        available: activity.available.bind(activity),
        send: activity.send.bind(activity),
      }),
    ]),
  );

  /** Everything this machine can answer at once: authority, enrollment, approval, provider. */
  function judge(request: WorkerConnectionRequest, context: WorkerAdapterContext): Judged {
    const authority = context.currentAuthority();
    if (!authority.ok) {
      return { refused: authority.outcome === 'offline' ? 'disconnected' : 'denied' };
    }
    if (context.signal.aborted) return { refused: 'disconnected' };
    const enrolled = enrollment();
    if (
      !enrolled ||
      request.owner.principal !== enrolled.principal ||
      request.owner.scope !== enrolled.scope ||
      request.enrollmentGeneration !== enrolled.generation
    ) {
      return { refused: 'denied' };
    }
    const activity = activities.get(request.activity);
    const grant = approvalOf(grants(), request.connection, enrolled);
    if (
      !activity ||
      !grant ||
      grant.billing !== request.billing ||
      !grant.activities.includes(activity.name) ||
      !grant.models.includes(request.model) ||
      !request.tools.every((tool) => grant.tools.includes(tool))
    ) {
      return { refused: 'denied' };
    }
    if (!activity.available()) return { refused: 'disconnected' };
    return { grant, activity };
  }

  /** {@link judge}, and that the approval still names exactly the connection that was bound. */
  function recheck(
    request: WorkerConnectionRequest,
    context: WorkerAdapterContext,
    connection: ModelConnection,
  ): Judged {
    const judged = judge(request, context);
    if ('refused' in judged) return judged;
    return judged.grant.connectionId === connection.id &&
      judged.grant.revision === connection.revision &&
      connection.billing === request.billing &&
      connection.purpose === judged.activity.purpose
      ? judged
      : { refused: 'denied' };
  }

  async function authorizeAndSend(
    request: WorkerConnectionRequest,
    input: unknown,
    context: WorkerAdapterContext,
    sent: { value: boolean },
  ): Promise<WorkerConnectionResult> {
    const first = judge(request, context);
    if ('refused' in first) return refusedAs(first.refused);
    const { connectionId } = first.grant;
    // The shared admission asks this before it reads the credential, so a withdrawn approval
    // reads nothing.
    const bound = await eligibility(connectionId).bind(connectionId, WORKLOAD, async () => {
      const current = judge(request, context);
      return !('refused' in current) && current.grant.connectionId === connectionId;
    });
    if (!bound.ok) return denied;
    const { admission, connection } = bound;
    const judged = recheck(request, context, connection);
    if ('refused' in judged) return refusedAs(judged.refused);

    const dispatched = await admission.dispatch(
      connection,
      bound.request,
      async (): Promise<WorkerConnectionResult> => {
        // Admitted again for this send: a revision or selection changed since is refused here.
        const admitted = await admission.admit(connection, bound.request);
        // Nothing may await from here to `send`.
        const last = recheck(request, context, connection);
        if ('refused' in last) return refusedAs(last.refused);
        if (!admitted.ok) return refusedBy(admitted.record.reason);
        // Only the connection's own mode says it needs no credential, never a missing secret.
        const keyless = admitted.handle.mode === 'none';
        const credential = keyless ? undefined : admitted.handle.reveal();
        if (!keyless && (credential === undefined || credential.trim() === '')) {
          return { status: 'reauthentication', dispatched: false };
        }
        sent.value = true;
        let answer: unknown;
        try {
          answer = await last.activity.send({
            ...(credential === undefined ? {} : { credential }),
            connection,
            model: request.model,
            tools: request.tools,
            input,
            signal: context.signal,
          });
        } catch (error) {
          // The attempt's own abort is not the provider's failure, so no selection is spent.
          if (context.signal.aborted) return ambiguous;
          // Only the code goes on: a message or a cause can carry the credential.
          throw new ProviderFailure(classifyProviderFailure(error));
        }
        return filtered(last.activity, answer, credential);
      },
    );
    if (dispatched.ok) return dispatched.value;
    if (!sent.value) {
      // The member check refuses without saying why; this machine's own reading does.
      const now = judge(request, context);
      return 'refused' in now ? refusedAs(now.refused) : refusedBy(dispatched.record.reason);
    }
    switch (dispatched.record.failure) {
      case 'reauthorize':
      case 'account-changed':
        return { status: 'reauthentication', dispatched: true };
      case 'quota-exhausted':
        return { status: 'quota', dispatched: true };
      default:
        return ambiguous;
    }
  }

  return {
    /** The Activity names this installation hosts, fixed when it was made. */
    activities: Object.freeze([...activities.keys()]),

    /** Makes at most one provider request. It never throws and never retries. */
    async run(
      requested: WorkerConnectionRequest,
      argument: unknown,
      context: WorkerAdapterContext,
    ): Promise<WorkerConnectionResult> {
      let request: WorkerConnectionRequest;
      let input: unknown;
      try {
        // Copied before the first await: the caller may change either while this runs.
        request = requestSchema.parse(structuredClone(requested));
        input = structuredClone(argument);
      } catch {
        return denied;
      }
      const sent = { value: false };
      try {
        return await authorizeAndSend(request, input, context, sent);
      } catch {
        return sent.value ? ambiguous : disconnected;
      }
    },

    /** The approved connections this machine would call now. It reads no credential. */
    async summaries(): Promise<readonly WorkerConnectionSummary[]> {
      try {
        const registered = await connections();
        const eligible = new Map<string, ModelConnection>();
        await Promise.all(
          [...new Set(grants().map((grant) => grant.connectionId))].map(async (id) => {
            if (!registered.some((entry) => entry.id === id)) return;
            const policy = eligibility(id);
            const decision = await policy.decide(id, WORKLOAD);
            const bound = await policy.bind(id, WORKLOAD);
            if (decision.eligible && bound.ok) eligible.set(id, bound.connection);
          }),
        );
        // Nothing awaits from here: enrollment, approvals and providers are read as they are now.
        const enrolled = enrollment();
        if (!enrolled) return [];
        const approvals = grants();
        return approvals.flatMap((grant) => {
          const connection = eligible.get(grant.connectionId);
          const entry = registered.find(({ id }) => id === grant.connectionId);
          if (
            !entry ||
            !connection ||
            approvalOf(approvals, grant.reference, enrolled) !== grant ||
            connection.revision !== grant.revision ||
            connection.billing !== grant.billing ||
            grant.models.length === 0
          ) {
            return [];
          }
          const callable = grant.activities.filter((each) => {
            const activity = activities.get(each);
            return activity?.purpose === connection.purpose && activity.available();
          });
          if (callable.length === 0) return [];
          return [
            {
              reference: { scope: grant.reference.scope, id: grant.reference.id },
              provider: entry.provider,
              billing: grant.billing,
              activities: callable,
              models: [...grant.models],
              tools: [...grant.tools],
            },
          ];
        });
      } catch {
        return [];
      }
    },
  };
}

export type WorkerConnectionActivities = ReturnType<typeof createWorkerConnectionActivities>;
