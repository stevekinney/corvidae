/**
 * The lifecycle of one enrolled Worker: it registers the installed and permitted Activities, keeps
 * the registration alive, admits at most a fixed number of deliveries through the shared engine
 * adapter, and drains. It keeps no task ledger and persists nothing: engine polling, transport
 * acknowledgements and retries belong to the adapter and the link.
 *
 * Every connection attempt has an epoch. A callback or answer from an earlier one is ignored, even
 * when the control plane resumed the same registration generation.
 *
 * @module worker-lifecycle
 */
import {
  isWorkerCapabilityGranted,
  parseWorkerHeartbeatResponse,
  parseWorkerRegistrationRequest,
  parseWorkerRegistrationResponse,
  readOwnActivityRequest,
  type WorkerActivityAttempt,
  type WorkerActivityRequest,
  type WorkerAdapterContext,
  type WorkerAuthorityCheck,
  type WorkerRefusal,
  type WorkerRefusalOutcome,
  type WorkerRefusalReason,
  type WorkerRegistrationRequest,
  type WorkerRegistrationResponse,
} from '@lostgradient/backchannel/worker-contracts';
import { z } from 'zod';

import type {
  WorkerControlConnection,
  WorkerDeliveryResult,
  WorkerDrainResult,
  WorkerHostConfiguration,
  WorkerHostPorts,
  WorkerHostSession,
  WorkerHostState,
  WorkerHostStatus,
} from './types.ts';

const delay = z.int().min(1).max(86_400_000);
const configurationSchema = z.strictObject({
  slots: z.int().min(1).max(1000),
  activities: z.array(z.string()),
  reconnectBaseMilliseconds: delay.default(1000),
  reconnectMaximumMilliseconds: delay.default(30_000),
  acknowledgementTimeoutMilliseconds: delay.default(30_000),
  maximumHeartbeatMilliseconds: delay.default(30_000),
});

/** The binding codes a later attempt can clear. Every other one stops the host. */
const RETRYABLE_OPEN: ReadonlySet<string> = new Set([
  'conflict',
  'controller_unavailable',
  'secret_unavailable',
  'storage_unavailable',
]);

type Accepted = Extract<WorkerRegistrationResponse, { outcome: 'accepted' }>;
type Registration = Readonly<{
  accepted: Accepted;
  activities: ReadonlySet<string>;
  capabilities: ReadonlySet<string>;
  runtime: string;
}>;
type Identity = Readonly<{ installationId: string; principalId: string }>;
type Timer = 'reconnect' | 'deadline' | 'tick' | 'drain';

/** One delivery that holds a slot. */
type Attempt = {
  readonly operationId: string;
  readonly engine: WorkerActivityAttempt;
  readonly controller: AbortController;
  readonly result: Promise<WorkerDeliveryResult>;
  readonly resolve: (result: WorkerDeliveryResult) => void;
  invoked: boolean;
};

function refusal(outcome: WorkerRefusalOutcome, reason: WorkerRefusalReason): WorkerRefusal {
  return { outcome, reason };
}

const stoppedRefusal = refusal('unavailable', 'worker_not_active');
const notHeardRefusal = refusal('offline', 'heartbeat_stale');

function refused(why: WorkerRefusal): WorkerDeliveryResult {
  return { outcome: 'refused', refusal: { outcome: why.outcome, reason: why.reason } };
}

/** Revoked, replaced or another principal's: no later answer of this session is `ok`. */
function isFinal(authority: WorkerAuthorityCheck): boolean {
  return !authority.ok && authority.outcome !== 'offline';
}

/**
 * The host of one enrolled Worker. `start` connects, `deliver` runs one Activity, and `drain` or
 * `stop` ends the host for good: a restart is a new host, which asks the binding for new authority.
 */
export function createWorkerHost(configuration: WorkerHostConfiguration, ports: WorkerHostPorts) {
  const config = configurationSchema.parse(configuration);
  const permitted = new Set(config.activities);
  const { binding, adapter, link, timers } = ports;

  let state: WorkerHostState = 'stopped';
  let started = false;
  let ended = false;
  let epoch = 0;
  let failures = 0;
  let healthy = true;
  let adapterReleased = false;
  let adapterDrain: WorkerDrainResult['adapter'] = 'unfinished';
  /** The one `binding.open()` in flight: a second would fence whichever the host adopted. */
  let opening: Promise<WorkerAuthorityCheck> | undefined;
  let session: WorkerHostSession | undefined;
  let identity: Identity | undefined;
  let connection: WorkerControlConnection | undefined;
  let registration: Registration | undefined;
  /** The last acknowledged generation, which a reconnect asks to resume, and its last sequence. */
  let generation: number | undefined;
  let sequence = 0;
  const attempts = new Map<string, Attempt>();
  const armed = new Map<Timer, unknown>();
  const shutdown = new AbortController();
  const drained = Promise.withResolvers<WorkerDrainResult>();

  function disarm(timer: Timer): void {
    const handle = armed.get(timer);
    if (handle === undefined) return;
    armed.delete(timer);
    timers.clearTimeout(handle);
  }

  function arm(timer: Timer, milliseconds: number, expire: () => void): void {
    disarm(timer);
    armed.set(timer, timers.setTimeout(expire, milliseconds));
  }

  /** The context of the callbacks that are about the Worker and not one Activity. */
  const hostContext: WorkerAdapterContext = {
    signal: shutdown.signal,
    currentAuthority: () =>
      ended || !session ? { ok: false, ...stoppedRefusal } : session.currentAuthority(),
  };

  /** A registration or heartbeat callback. An answer from an ended epoch says nothing of health. */
  async function observed<Value>(call: () => Promise<Value>): Promise<Value> {
    const mine = epoch;
    let succeeded = false;
    try {
      const value = await call();
      succeeded = true;
      return value;
    } finally {
      if (mine === epoch) healthy = succeeded;
    }
  }

  /**
   * A drain ends once no attempt holds a slot and the adapter's own drain has settled. The adapter
   * is drained only by a drain or a stop, so an outcome means the host is one of the two.
   */
  function settleDrain(): void {
    if (attempts.size === 0 && adapterDrain !== 'unfinished') halt();
  }

  /** `drain` is the adapter's one stop operation, so it is called once for the host's life. */
  function releaseAdapter(): void {
    if (adapterReleased) return;
    adapterReleased = true;
    void (async () => adapter.drain(hostContext))().then(
      () => {
        adapterDrain = 'drained';
        return settleDrain();
      },
      () => {
        adapterDrain = 'failed';
        return settleDrain();
      },
    );
  }

  /** Ends the current epoch: its link closes and nothing it still answers is applied. */
  function dropConnection(): void {
    epoch += 1;
    disarm('deadline');
    disarm('tick');
    registration = undefined;
    const open = connection;
    connection = undefined;
    try {
      open?.close();
    } catch {
      // A link that fails to close is already unusable, and its epoch is over.
    }
  }

  function finish(attempt: Attempt, result: WorkerDeliveryResult): void {
    if (attempts.get(attempt.operationId) !== attempt) return;
    attempts.delete(attempt.operationId);
    attempt.resolve(result);
    settleDrain();
  }

  /** Aborts an attempt and frees its slot without waiting for the adapter to answer. */
  function abandon(attempt: Attempt, why: WorkerRefusal): void {
    attempt.controller.abort();
    finish(attempt, attempt.invoked ? { outcome: 'unknown' } : refused(why));
  }

  /**
   * Stops for good: a shutdown, a revocation, a replacement or the end of a drain. A repeat finds
   * no link, timer or attempt left to release.
   */
  function halt(): void {
    ended = true;
    state = 'stopped';
    dropConnection();
    disarm('reconnect');
    disarm('drain');
    for (const attempt of attempts.values()) abandon(attempt, stoppedRefusal);
    releaseAdapter();
    shutdown.abort();
    drained.resolve({ adapter: adapterDrain });
  }

  /** Drops the link and, unless draining, tries again after a bounded delay. */
  function reconnect(): void {
    dropConnection();
    if (state === 'draining') return;
    state = 'connecting';
    const wait = Math.min(
      config.reconnectMaximumMilliseconds,
      config.reconnectBaseMilliseconds * 2 ** failures,
    );
    failures += 1;
    arm('reconnect', wait, () => void connect());
  }

  /** Opens the one session on the first attempt, and revalidates it on every later one. */
  function freshAuthority(): Promise<WorkerAuthorityCheck> {
    if (session) return session.revalidate();
    // An attempt that timed out left its open running, so the next one waits for that same answer.
    opening ??= openSession().finally(() => {
      opening = undefined;
    });
    return opening;
  }

  async function openSession(): Promise<WorkerAuthorityCheck> {
    const opened = await binding.open();
    if (!opened.ok) {
      if (RETRYABLE_OPEN.has(opened.code)) return { ok: false, ...notHeardRefusal };
      return { ok: false, ...refusal('revoked', 'grant_revoked') };
    }
    const bound = await binding.status();
    if (!bound.ok || !bound.installationId || !bound.principalId) {
      return { ok: false, ...notHeardRefusal };
    }
    identity = { installationId: bound.installationId, principalId: bound.principalId };
    session = opened.session;
    return session.currentAuthority();
  }

  /** The adapter's claim, cut down to what is installed, permitted and configured. */
  async function claim(): Promise<WorkerRegistrationRequest> {
    const advertised = await observed(async () => adapter.advertise(hostContext));
    const { resumeGeneration: _resumeGeneration, ...own } = advertised;
    const parsed = parseWorkerRegistrationRequest({
      ...own,
      installationId: identity!.installationId,
      activities: advertised.activities.filter((name) => permitted.has(name)),
      concurrency: Math.min(config.slots, advertised.concurrency),
      ...(generation === undefined ? {} : { resumeGeneration: generation }),
    });
    if (!parsed.ok) throw new Error('The adapter claim is not a registration.');
    return parsed.value;
  }

  async function connect(): Promise<void> {
    epoch += 1;
    const mine = epoch;
    arm('deadline', config.acknowledgementTimeoutMilliseconds, reconnect);
    try {
      const authority = await freshAuthority();
      if (mine !== epoch) return;
      if (isFinal(authority)) return halt();
      if (!authority.ok) return reconnect();
      const opened = await link.connect({
        disconnected: () => {
          if (mine === epoch) reconnect();
        },
      });
      if (mine !== epoch) return opened.close();
      connection = opened;
      const request = await claim();
      if (mine !== epoch) return;
      const answer = await opened.register(request);
      if (mine !== epoch) return;
      register(request, answer);
    } catch {
      if (mine === epoch) reconnect();
    }
  }

  function register(request: WorkerRegistrationRequest, answer: unknown): void {
    const parsed = parseWorkerRegistrationResponse(answer);
    if (!parsed.ok) return reconnect();
    const response = parsed.value;
    if (response.outcome === 'rejected') {
      if (response.code !== 'generation_conflict') return halt();
      generation = undefined;
      return reconnect();
    }
    const accepted = new Set(response.acceptedActivities);
    registration = {
      accepted: response,
      activities: new Set(request.activities.filter((name) => accepted.has(name))),
      capabilities: new Set(
        request.capabilities.filter((name) =>
          isWorkerCapabilityGranted(response.capabilityGrants, name),
        ),
      ),
      runtime: request.runtime.name,
    };
    if (response.generation !== generation) sequence = 0;
    generation = response.generation;
    state = 'registered';
    expectHeartbeat(response);
    void beat(response);
  }

  /** No accepted heartbeat within the freshness window means the registration is lost. */
  function expectHeartbeat(accepted: Accepted): void {
    arm('deadline', accepted.heartbeat.freshnessMilliseconds, reconnect);
  }

  /** One heartbeat: fresh authority first, then the adapter's report under the host's numbers. */
  async function beat(accepted: Accepted): Promise<void> {
    const mine = epoch;
    const open = connection!;
    const { intervalMilliseconds, freshnessMilliseconds } = accepted.heartbeat;
    try {
      const authority = await session!.revalidate();
      if (mine !== epoch) return;
      if (isFinal(authority)) return halt();
      if (!authority.ok) {
        if (state === 'admitting') state = 'registered';
      } else {
        const { registrationId } = accepted;
        const report = await observed(async () =>
          adapter.heartbeat(registrationId, accepted.generation, hostContext),
        );
        if (mine !== epoch) return;
        sequence += 1;
        const sent = sequence;
        const answer = parseWorkerHeartbeatResponse(
          await open.heartbeat({
            ...report,
            registrationId,
            generation: accepted.generation,
            sequence: sent,
            state: state === 'draining' ? 'draining' : attempts.size > 0 ? 'busy' : 'ready',
            inFlight: attempts.size,
          }),
        );
        if (mine !== epoch) return;
        if (answer.ok) acknowledge(accepted, sent, answer.value);
      }
    } catch {
      // A lost heartbeat is tried again; the freshness deadline decides when it has been too long.
    }
    if (mine !== epoch) return;
    // Each tick also revalidates the session, which refuses once its own window has passed.
    const wait = Math.min(
      intervalMilliseconds,
      Math.floor(freshnessMilliseconds / 2),
      config.maximumHeartbeatMilliseconds,
    );
    arm('tick', wait, () => void beat(accepted));
  }

  function acknowledge(
    accepted: Accepted,
    sent: number,
    answer: Extract<ReturnType<typeof parseWorkerHeartbeatResponse>, { ok: true }>['value'],
  ): void {
    if (answer.outcome === 'accepted') {
      if (answer.sequence !== sent) return;
      // Registration alone proves too little: a control plane may then reject every heartbeat.
      failures = 0;
      if (state === 'registered') state = 'admitting';
      expectHeartbeat(accepted);
      return;
    }
    if (answer.code === 'stale_sequence') return;
    // A newer registration replaced this one; registering again would only fence it. `not_active`
    // also covers a removed record, which the contract does not tell apart.
    if (answer.code === 'stale_generation' || answer.code === 'not_active') return halt();
    reconnect();
  }

  function slots(): number {
    return Math.min(config.slots, registration?.accepted.concurrency ?? config.slots);
  }

  /** Why the host would not invoke this request now, apart from whether a slot is free. */
  function refusalOf(request: WorkerActivityRequest): WorkerRefusal | undefined {
    if (ended) return stoppedRefusal;
    if (state === 'draining') return refusal('unavailable', 'worker_draining');
    if (state !== 'admitting') return notHeardRefusal;
    const authority = session!.currentAuthority();
    if (!authority.ok) return authority;
    const { accepted, activities, capabilities, runtime } = registration!;
    if (request.principal !== identity!.principalId) {
      return refusal('revoked', 'grant_principal_mismatch');
    }
    if (request.scope !== accepted.scope) return refusal('changed', 'scope_changed');
    if (request.installationId !== identity!.installationId) {
      return refusal('changed', 'installation_changed');
    }
    if (request.expectedGeneration !== accepted.generation) {
      return refusal('changed', 'generation_changed');
    }
    if (!activities.has(request.activity)) {
      return refusal('unavailable', 'activity_not_accepted');
    }
    if (request.runtimes && !request.runtimes.includes(runtime)) {
      return refusal('unavailable', 'runtime_unsupported');
    }
    if (!request.requiredCapabilities.every((name) => capabilities.has(name))) {
      return refusal('unavailable', 'capability_unavailable');
    }
    const wanted = request.connection?.reference;
    if (
      wanted &&
      !accepted.verifiedConnections.some(
        ({ scope, id }) => scope === wanted.scope && id === wanted.id,
      )
    ) {
      return refusal('unavailable', 'connection_not_verified');
    }
    return undefined;
  }

  /** What a running or pending attempt's adapter is told. A drain lets it go on. */
  function attemptAuthority(attempt: Attempt, expected: number): WorkerAuthorityCheck {
    if (attempts.get(attempt.operationId) !== attempt) return { ok: false, ...stoppedRefusal };
    const authority = session!.currentAuthority();
    if (!authority.ok) return authority;
    if (!registration) return { ok: false, ...notHeardRefusal };
    if (registration.accepted.generation !== expected) {
      return { ok: false, ...refusal('changed', 'generation_changed') };
    }
    return { ok: true };
  }

  async function run(attempt: Attempt, request: WorkerActivityRequest): Promise<void> {
    const context: WorkerAdapterContext = {
      signal: attempt.controller.signal,
      currentAuthority: () => attemptAuthority(attempt, request.expectedGeneration),
    };
    try {
      const admission = await adapter.admit(request, context);
      // Already cancelled, drained or stopped: ask storage and the controller nothing more.
      if (attempts.get(attempt.operationId) !== attempt) return;
      if (!admission.admitted) return finish(attempt, refused(admission));
      const authority = await session!.revalidate();
      // Cancelled, drained or stopped while either was asked: the slot is already free.
      if (attempts.get(attempt.operationId) !== attempt) return;
      // Nothing may await between these checks and the invocation.
      const why = refusalOf(request);
      if (why) finish(attempt, refused(why));
      if (isFinal(authority)) return halt();
      if (why) return;
      attempt.invoked = true;
      await adapter.start(request, attempt.engine, context);
      finish(attempt, { outcome: 'completed' });
    } catch {
      if (!attempt.invoked) return finish(attempt, refused(stoppedRefusal));
      finish(attempt, { outcome: attempt.controller.signal.aborted ? 'unknown' : 'failed' });
    }
  }

  /**
   * Runs one delivered Activity and resolves with how it ended. A repeat delivery of a live
   * attempt shares its result and takes no second slot.
   */
  function deliver(
    input: WorkerActivityRequest,
    delivered: WorkerActivityAttempt,
  ): Promise<WorkerDeliveryResult> {
    const request = readOwnActivityRequest(input);
    if (!request) return Promise.resolve(refused(refusal('unavailable', 'unsafe_request')));
    const engine = {
      engineActivityId: delivered.engineActivityId,
      attemptNumber: delivered.attemptNumber,
    };
    const live = attempts.get(request.operationId);
    if (
      live &&
      live.engine.engineActivityId === engine.engineActivityId &&
      live.engine.attemptNumber === engine.attemptNumber
    ) {
      return live.result;
    }
    const why =
      refusalOf(request) ??
      (live || attempts.size >= slots() ? refusal('capacity-limited', 'no_capacity') : undefined);
    if (why) return Promise.resolve(refused(why));
    const { promise, resolve } = Promise.withResolvers<WorkerDeliveryResult>();
    const attempt: Attempt = {
      operationId: request.operationId,
      engine,
      controller: new AbortController(),
      result: promise,
      resolve,
      invoked: false,
    };
    attempts.set(attempt.operationId, attempt);
    void run(attempt, request);
    return promise;
  }

  /** Cancels one operation: before invocation it never runs, after it the signal aborts. */
  function cancel(operationId: string): void {
    const attempt = attempts.get(operationId);
    if (!attempt || attempt.controller.signal.aborted) return;
    attempt.controller.abort();
    if (!attempt.invoked) return finish(attempt, { outcome: 'cancelled' });
    // The signal already carries the cancellation, so a failed call changes nothing here.
    void (async () => adapter.cancel(operationId, hostContext))().catch(() => undefined);
  }

  function start(): void {
    if (started || ended) return;
    started = true;
    state = 'connecting';
    void connect();
  }

  /**
   * Refuses new and pending work, lets invoked Activities and the adapter's drain finish, and after
   * the deadline aborts the rest as `unknown`. Resolves once the host is stopped.
   */
  function drain(deadlineMilliseconds: number): Promise<WorkerDrainResult> {
    if (ended || state === 'draining') return drained.promise;
    const deadline = delay.parse(deadlineMilliseconds);
    // A connection that never registered has nothing to report while draining.
    if (!registration) dropConnection();
    state = 'draining';
    disarm('reconnect');
    releaseAdapter();
    arm('drain', deadline, halt);
    for (const attempt of attempts.values()) {
      if (!attempt.invoked) abandon(attempt, refusal('unavailable', 'worker_draining'));
    }
    return drained.promise;
  }

  function status(): WorkerHostStatus {
    return {
      state,
      healthy: healthy && !ended,
      ready: state === 'admitting' && session!.currentAuthority().ok,
      activities: [...(registration?.activities ?? [])],
      capabilities: [...(registration?.capabilities ?? [])],
      inFlight: attempts.size,
      slots: slots(),
    };
  }

  return { start, deliver, cancel, drain, stop: () => halt(), status };
}

export type WorkerHost = ReturnType<typeof createWorkerHost>;
