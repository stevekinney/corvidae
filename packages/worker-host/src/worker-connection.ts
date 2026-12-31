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
 * - **One record per operation, one call per step.** A `sending` record and its step's marker are on
 *   disk before `send`, so neither a later run of the operation nor a workflow retry, which is a new
 *   operation of the same step, asks the provider again, in this process or another.
 * - **An older copy of this home sends nothing it has forgotten,** where the controller can tell: each
 *   record is written with the home's next position, and nothing is sent until the controller has
 *   accepted that position (`worker-position.ts` says what this misses).
 *
 * @module worker-connection
 */
import type { SemanticEventV2 } from '@lostgradient/backchannel/semantic-events-v2';
import type {
  WorkerAdapterContext,
  WorkerConnectionReference,
} from '@lostgradient/backchannel/worker-contracts';
import type { HostEligibility } from '@lostgradient/host-eligibility/port';
import {
  classifyProviderFailure,
  ProviderFailure,
  type AdmissionReason,
  type AdmissionRequest,
  type ConnectionBilling,
  type ConnectionPurpose,
  type ModelConnection,
  type ProviderAdmission,
} from '@lostgradient/model-connections';
import type { RegisteredConnection } from '@lostgradient/model-connections/sign-in-store';
import type { Storage } from '@lostgradient/storage';
import { z } from 'zod';

import {
  acceptedReport,
  decodeModelCallRecord,
  encodeModelCallRecord,
  MODEL_CALL_KEY_PREFIX,
  modelCallEvent,
  modelCallKey,
  type ModelCallRecord,
  type ModelCallUsage,
} from './model-call-record.ts';
import { encodeModelStep, modelStepKey } from './operation-step.ts';
import { samePairing, type WorkerPairingIdentity } from './pairing-identity.ts';
import type { WorkerCallRecorder, WorkerCallRecording } from './types.ts';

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
  /** The engine's operation, which is one model call however often it is delivered. */
  operationId: string;
  /** The installation the controller addressed. */
  installationId: string;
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
  /**
   * The admission and the request this call was admitted by, for a provider client that dispatches
   * through an admission of its own. The approval and authority are asked again when it does.
   */
  admission: Pick<ProviderAdmission, 'admit' | 'dispatch'>;
  request: AdmissionRequest;
  model: string;
  tools: readonly string[];
  /** The Activity's arguments, copied when `run` was called. */
  input: unknown;
  signal: AbortSignal;
  /**
   * Records the token counts the provider reported and its request reference. A later report
   * replaces an earlier one, and what the event schema refuses is left out.
   */
  report(report: Readonly<{ usage?: ModelCallUsage; reference?: string }>): void;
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
   * Makes one provider request, so an SDK client needs `maxRetries: 0`, and starts it at once: an
   * approval or authority withdrawn while `send` waits before the request is not seen. It throws a
   * `ProviderFailure` for an answer it can classify. Anything else it throws is an uncertain
   * completion.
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
  /** Where each model call is recorded and accounted for. */
  calls: Readonly<{
    /** The binding's adapter: it survives process death and has `conditionalBatch`. */
    storage: Storage;
    /**
     * The binding's `recordCall`, over the same storage: it writes a call's record with the home's
     * next position, and answers `ok` only once the controller has accepted that position.
     */
    record: WorkerCallRecorder;
    /** Which Run or execution an operation belongs to, which a Weft task does not say. */
    identity(
      operationId: string,
    ): ModelCallRecord['identity'] | Promise<ModelCallRecord['identity']>;
    /** The sink of the one event of each call. A republish repeats the same event. */
    publish(event: SemanticEventV2): void | Promise<void>;
  }>;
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
  operationId: z.string().min(1).max(2048),
  installationId: name,
});

/** How many completed outputs stay in memory, for a redelivery the server has not acknowledged. */
const HELD_OUTPUTS = 64;

type Refused = 'denied' | 'disconnected';

/** One `run` that has begun to write its record and not yet settled. */
type Live = Readonly<{
  principal: string;
  scope: string;
  result: Promise<WorkerConnectionResult>;
}>;

/** What one `run` has done so far. */
type Progress = {
  /** Set once this run has been the live one of its operation, to answer those that joined it. */
  end?: (result: WorkerConnectionResult) => void;
  /** Whether it is the live one still. */
  owns: boolean;
  /** The record as written before the send, and its bytes. */
  sending?: Readonly<{ record: ModelCallRecord; bytes: Uint8Array }>;
  sent: boolean;
  /** The provider answered, whatever this machine makes of the answer. */
  answered: boolean;
  report: Readonly<{ usage?: ModelCallUsage; reference?: string }>;
};

/** The shared admission's answer just before a send. */
type Admitted = Awaited<
  ReturnType<
    Extract<Awaited<ReturnType<HostEligibility['bind']>>, { ok: true }>['admission']['admit']
  >
>;

/** Either the call to make, or why there is none. */
type Ready =
  | Readonly<{ result: WorkerConnectionResult }>
  | Readonly<{ activity: WorkerModelActivity; credential: string | undefined }>;

function sameOwner(
  one: Readonly<{ principal: string; scope: string }>,
  other: Readonly<{ principal: string; scope: string }>,
): boolean {
  return one.principal === other.principal && one.scope === other.scope;
}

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
  const { enrollment, grants, connections, eligibility, calls } = ports;
  const { storage } = calls;
  if (!storage.conditionalBatch) {
    throw new Error('Model-call records need a Storage adapter with conditionalBatch.');
  }
  const live = new Map<string, Live>();
  /** Operations whose record this instance writes, so that the sweep never publishes them. */
  const ours = new Set<string>();
  /** Operations whose `send` this instance called. */
  const sends = new Set<string>();
  /** The newest completed outputs, as JSON text. None is ever stored. */
  const outputs = new Map<string, string>();
  let swept: Promise<void> | undefined;
  /** Everything that may still write a record or publish an event. None of it rejects. */
  const underWay = new Set<Promise<unknown>>();
  function follow<Work extends Promise<unknown>>(work: Work): Work {
    underWay.add(work);
    void work.then(() => underWay.delete(work));
    return work;
  }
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

  /** The last authority and approval check, and the credential of an admitted call. */
  function lastCheck(
    request: WorkerConnectionRequest,
    context: WorkerAdapterContext,
    connection: ModelConnection,
    admitted: Admitted,
  ): Ready {
    const last = recheck(request, context, connection);
    if ('refused' in last) return { result: refusedAs(last.refused) };
    if (!admitted.ok) return { result: refusedBy(admitted.record.reason) };
    // Only the connection's own mode says it needs no credential, never a missing secret.
    const keyless = admitted.handle.mode === 'none';
    const credential = keyless ? undefined : admitted.handle.reveal();
    if (!keyless && (credential === undefined || credential.trim() === '')) {
      return { result: { status: 'reauthentication', dispatched: false } };
    }
    return { activity: last.activity, credential };
  }

  /** Replaces `expected` with `value`, only if nothing else changed it. */
  function write(key: string, expected: Uint8Array, value: Uint8Array) {
    return storage.conditionalBatch!(
      [{ key, expectedValue: expected }],
      [{ type: 'put', key, value }],
    );
  }

  /**
   * Replaces the `sending` record a run wrote. A process that started since may have published it,
   * which changes that one field. Returns the bytes written only when they are still to publish.
   */
  async function replaceSending(
    sending: NonNullable<Progress['sending']>,
    next: (published: boolean) => Uint8Array,
  ): Promise<Uint8Array | undefined> {
    const key = modelCallKey(sending.record.operationId);
    const unpublished = next(false);
    if (await write(key, sending.bytes, unpublished)) return unpublished;
    await write(key, encodeModelCallRecord({ ...sending.record, published: true }), next(true));
    return undefined;
  }

  /** Publishes a record's event and marks it published. A failure leaves it for a later process. */
  async function publish(key: string, bytes: Uint8Array): Promise<void> {
    const record = decodeModelCallRecord(bytes);
    if (!record || record.published) return;
    const event = modelCallEvent(record);
    if (!event) return;
    try {
      await calls.publish(event);
      await write(key, bytes, encodeModelCallRecord({ ...record, published: true }));
    } catch {
      // A thrown message can carry anything, so none is read.
    }
  }

  /** What a run is told of a call that has a record. It never calls. */
  async function repeat(
    request: WorkerConnectionRequest,
    bytes: Uint8Array,
  ): Promise<WorkerConnectionResult> {
    const record = decodeModelCallRecord(bytes);
    const { operationId, owner } = request;
    if (!record || record.operationId !== operationId || !sameOwner(record, owner)) {
      return ambiguous;
    }
    const running = live.get(operationId);
    if (running) return sameOwner(running, owner) ? running.result : ambiguous;
    if (record.state === 'sending') return ambiguous;
    if (record.status === 'reauthentication' || record.status === 'quota') {
      return { status: record.status, dispatched: true };
    }
    const output = record.status === 'completed' ? outputs.get(operationId) : undefined;
    if (output === undefined || record.activity !== request.activity) return ambiguous;
    return { status: 'completed', dispatched: true, output: JSON.parse(output) as unknown };
  }

  /**
   * The recorded outcome of the request's operation, `ambiguous` when another operation holds its
   * step, or `undefined` when neither has a record.
   */
  async function lookup(
    request: WorkerConnectionRequest,
  ): Promise<WorkerConnectionResult | undefined> {
    const key = modelCallKey(request.operationId);
    try {
      const bytes = await storage.get(key);
      if (bytes !== null) return await repeat(request, bytes);
      if ((await storage.get(modelStepKey(request.operationId))) === null) return undefined;
      // Both are written at once, so a record of this operation's own may be there by now.
      const own = await storage.get(key);
      return own === null ? ambiguous : await repeat(request, own);
    } catch {
      return ambiguous;
    }
  }

  /** The record this call would write, or the refusal of a call that cannot be accounted for. */
  async function describe(
    request: WorkerConnectionRequest,
    connectionId: string,
    purpose: ConnectionPurpose,
  ): Promise<ModelCallRecord | Refused> {
    let identity: ModelCallRecord['identity'];
    try {
      identity = await calls.identity(request.operationId);
    } catch {
      return 'disconnected';
    }
    let provider = 'unknown';
    try {
      const registered = await connections();
      provider = registered.find(({ id }) => id === connectionId)?.provider ?? provider;
    } catch {
      // A registry that cannot be read lists nothing.
    }
    const record: ModelCallRecord = {
      version: 1,
      operationId: request.operationId,
      activity: request.activity,
      principal: request.owner.principal,
      scope: request.owner.scope,
      installationId: request.installationId,
      connection: request.connection,
      provider,
      model: request.model,
      billing: request.billing,
      purpose,
      identity,
      sentAt: new Date().toISOString(),
      published: false,
      state: 'sending',
    };
    try {
      encodeModelCallRecord(record);
    } catch {
      return 'denied';
    }
    return modelCallEvent(record) ? record : 'denied';
  }

  /**
   * Makes this run the live one of its operation and writes its record and its step's marker, both
   * or neither, with the home's next position, which the controller must then accept. Answers
   * instead with what an earlier or concurrent run has, `ambiguous` when another operation holds the
   * step, `disconnected` when the write failed or the controller could not be asked, or `denied` when
   * this home is refused.
   */
  async function claimOperation(
    request: WorkerConnectionRequest,
    sending: ModelCallRecord,
    progress: Progress,
  ): Promise<WorkerConnectionResult | undefined> {
    const { operationId, owner } = request;
    const running = live.get(operationId);
    if (running) return sameOwner(running, owner) ? running.result : ambiguous;
    const { promise, resolve } = Promise.withResolvers<WorkerConnectionResult>();
    live.set(operationId, { ...owner, result: promise });
    progress.end = resolve;
    progress.owns = true;
    ours.add(operationId);
    const bytes = encodeModelCallRecord(sending);
    const key = modelCallKey(operationId);
    const stepKey = modelStepKey(operationId);
    let recorded: WorkerCallRecording;
    try {
      recorded = await calls.record(
        [
          { key, expectedValue: null },
          { key: stepKey, expectedValue: null },
        ],
        [
          { type: 'put', key, value: bytes },
          { type: 'put', key: stepKey, value: encodeModelStep(operationId) },
        ],
      );
    } catch {
      return disconnected;
    }
    if (recorded.ok) {
      progress.sending = { record: sending, bytes };
      return undefined;
    }
    // Whether anything was written is unknown, so what is there stays and reads as ambiguous.
    if (recorded.code === 'storage_unavailable') return disconnected;
    if (recorded.code !== 'conflict') {
      progress.sending = { record: sending, bytes };
      await forget(progress);
      const unasked =
        recorded.code === 'controller_unavailable' || recorded.code === 'secret_unavailable';
      return unasked ? disconnected : denied;
    }
    // Another process or attempt wrote first, so this run is not the live one and has no record.
    ours.delete(operationId);
    live.delete(operationId);
    progress.owns = false;
    return (await lookup(request)) ?? ambiguous;
  }

  /**
   * Removes the record of a call that was not sent and its step's marker, both or neither. Those
   * that stay read as ambiguous.
   */
  async function forget(progress: Progress): Promise<void> {
    // A record another process has published stays: a later call under its `eventId` could not
    // publish what it did.
    const { record, bytes } = progress.sending!;
    const key = modelCallKey(record.operationId);
    const stepKey = modelStepKey(record.operationId);
    try {
      await storage.conditionalBatch!(
        [
          { key, expectedValue: bytes },
          { key: stepKey, expectedValue: encodeModelStep(record.operationId) },
        ],
        [
          { type: 'delete', key },
          { type: 'delete', key: stepKey },
        ],
      );
    } catch {
      // The next delivery finds `sending` and calls nothing.
    }
  }

  /** Records how a sent call ended and publishes its event. */
  async function settle(
    request: WorkerConnectionRequest,
    result: WorkerConnectionResult,
    progress: Progress,
  ): Promise<void> {
    const { operationId } = request;
    if (result.status === 'completed') {
      outputs.set(operationId, JSON.stringify(result.output));
      if (outputs.size > HELD_OUTPUTS) outputs.delete(outputs.keys().next().value!);
    }
    // `denied` and `disconnected` are never the end of a sent call.
    const status = progress.answered
      ? 'completed'
      : result.status === 'reauthentication' || result.status === 'quota'
        ? result.status
        : 'ambiguous';
    try {
      const { record: sending } = progress.sending!;
      const endedAt = new Date().toISOString();
      // A record another process published stays marked so: its event cannot change.
      const answered = await replaceSending(progress.sending!, (published) =>
        encodeModelCallRecord({
          ...sending,
          published,
          state: 'answered',
          status,
          endedAt,
          ...progress.report,
        }),
      );
      if (answered) void follow(publish(modelCallKey(operationId), answered));
    } catch {
      // The record stays `sending`, and a later process publishes it as that.
    }
  }

  /** Whether the operation has a record. One that cannot be read counts as one. */
  async function hasRecord(operationId: string): Promise<boolean> {
    try {
      return (await storage.get(modelCallKey(operationId))) !== null;
    } catch {
      return true;
    }
  }

  async function authorizeAndSend(
    request: WorkerConnectionRequest,
    input: unknown,
    context: WorkerAdapterContext,
    progress: Progress,
  ): Promise<WorkerConnectionResult> {
    const first = judge(request, context);
    if ('refused' in first) return refusedAs(first.refused);
    const { connectionId } = first.grant;
    const described = await describe(request, connectionId, first.activity.purpose);
    if (typeof described === 'string') return refusedAs(described);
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
        const instead = await claimOperation(request, described, progress);
        if (instead) return instead;
        let ready: Ready;
        try {
          // Admitted again for this send: a revision or selection changed since is refused here.
          const admitted = await admission.admit(connection, bound.request);
          // Nothing may await from here to `send`.
          ready = lastCheck(request, context, connection, admitted);
        } catch (error) {
          await forget(progress);
          throw error;
        }
        if ('result' in ready) {
          await forget(progress);
          return ready.result;
        }
        const { activity, credential } = ready;
        progress.sent = true;
        sends.add(request.operationId);
        let answer: unknown;
        try {
          answer = await activity.send({
            ...(credential === undefined ? {} : { credential }),
            connection,
            admission,
            request: bound.request,
            model: request.model,
            tools: request.tools,
            input,
            signal: context.signal,
            report: ({ usage, reference }) => {
              const leaks =
                credential !== undefined &&
                typeof reference === 'string' &&
                carries(reference, credential);
              progress.report = {
                ...progress.report,
                ...acceptedReport(described, usage && { ...usage }, leaks ? undefined : reference),
              };
            },
          });
        } catch (error) {
          // The attempt's own abort is not the provider's failure, so no selection is spent.
          if (context.signal.aborted) return ambiguous;
          // Only the code goes on: a message or a cause can carry the credential.
          throw new ProviderFailure(classifyProviderFailure(error));
        }
        progress.answered = true;
        return filtered(activity, answer, credential);
      },
    );
    if (dispatched.ok) return dispatched.value;
    if (!progress.sent) {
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

  async function run(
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
    const found = await lookup(request);
    if (found) return found;
    const progress: Progress = { owns: false, sent: false, answered: false, report: {} };
    let result: WorkerConnectionResult;
    try {
      result = await authorizeAndSend(request, input, context, progress);
    } catch {
      result = progress.sent ? ambiguous : disconnected;
    }
    const { operationId, owner } = request;
    if (progress.sent) await settle(request, result, progress);
    if (progress.owns) live.delete(operationId);
    if (progress.end) {
      // A run that lost its write is no longer the live one, but may have been joined.
      progress.end(result);
      return result;
    }
    // Refused while another run of the operation is under way: that run speaks for it.
    const running = live.get(operationId);
    if (!running) return result;
    return sameOwner(running, owner) ? running.result : ambiguous;
  }

  return {
    /** The Activity names this installation hosts, fixed when it was made. */
    activities: Object.freeze([...activities.keys()]),

    /** Makes at most one provider request. It never throws and never retries. */
    run: (
      requested: WorkerConnectionRequest,
      argument: unknown,
      context: WorkerAdapterContext,
    ): Promise<WorkerConnectionResult> => follow(run(requested, argument, context)),

    /**
     * Resolves once every run has ended and every event has been published and marked so, as far as
     * it can be. A process waits for this before it closes the storage: an event published and not
     * marked is published again by the next process. It has no deadline of its own, so abort a call
     * that must not be waited for first.
     */
    async settled(): Promise<void> {
      while (underWay.size > 0) await Promise.all(underWay);
    },

    /**
     * What a delivery this machine would refuse is told instead, for a call that has a record.
     * `undefined` when there is none. It never calls.
     */
    async recorded(
      requested: WorkerConnectionRequest,
    ): Promise<WorkerConnectionResult | undefined> {
      const request = requestSchema.safeParse(requested);
      return request.success ? lookup(request.data) : undefined;
    },

    hasRecord,

    /**
     * Whether `send` may have been called for the operation: this instance called it, or another
     * process wrote a record, which this one cannot tell from a call that was sent.
     */
    async mayHaveSent(operationId: string): Promise<boolean> {
      return sends.has(operationId) || (!ours.has(operationId) && (await hasRecord(operationId)));
    },

    /**
     * Publishes, once in this process, the event of every record an earlier process left
     * unpublished, as the record reads now.
     */
    publishUnpublished(): Promise<void> {
      swept ??= follow(
        (async () => {
          try {
            const left: (readonly [string, Uint8Array])[] = [];
            for await (const entry of storage.scan(MODEL_CALL_KEY_PREFIX)) left.push(entry);
            for (const [key, bytes] of left) {
              const record = decodeModelCallRecord(bytes);
              if (!record || modelCallKey(record.operationId) !== key) continue;
              if (!ours.has(record.operationId)) await publish(key, bytes);
            }
          } catch {
            // Storage that cannot be listed leaves every record for a later process.
          }
        })(),
      );
      return swept;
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
