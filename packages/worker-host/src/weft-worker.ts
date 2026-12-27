/**
 * The adapter between one Worker host and Weft's two task clients, `RemoteWorker` (WebSocket) and
 * `LongPollWorker` (long-polling). It adds no dispatch protocol, ledger or stored state.
 *
 * - **A queue never authorizes.** Every task carries an untrusted claim header, which the host and
 *   the connection Activities check against this machine before anything runs.
 * - **Hold, don't decline.** Weft has no "not me" answer, so a task this host must not take but a
 *   later one may is left unsettled: the client renews it until it closes, and the server then
 *   requeues the same operation. An invoked task is never held.
 * - **Fixed failures.** A thrown message reaches the server as text, so every one is a literal.
 * - **A model call is never repeated.** The connection Activities keep its record, so one that may
 *   have been sent ends completed as `ambiguous`, never as a failure a retry could run again.
 *
 * Make one adapter per host. `attach` the host before it starts.
 *
 * @module worker-host/weft
 */
import type {
  WorkerActivityRequest,
  WorkerAdapterContext,
  WorkerEngineAdapter,
  WorkerRefusalReason,
  WorkerRegistrationRequest,
  WorkerRegistrationResponse,
} from '@lostgradient/backchannel/worker-contracts';
import {
  parseWorkerRegistrationRequest,
  parseWorkerRegistrationResponse,
} from '@lostgradient/backchannel/worker-contracts';
import type { RuntimeTimers } from '@lostgradient/lifecycle';
import type { ConnectionBilling } from '@lostgradient/model-connections';
import {
  isRemoteWorkerJsonValue,
  REMOTE_WORKER_PROTOCOL_VERSION,
  VERSION,
  type ActivityInterceptor,
} from '@lostgradient/weft';
import {
  LongPollWorker,
  RemoteWorker,
  type LongPollWorkerOptions,
  type RemoteWorkerOptions,
} from '@lostgradient/weft/worker';
import { z } from 'zod';

import { samePairing } from './pairing-identity.ts';
import type { WorkerControlLink, WorkerHostConfiguration } from './types.ts';
import type {
  LocalConnectionGrant,
  WorkerConnectionActivities,
  WorkerConnectionEnrollment,
  WorkerConnectionRequest,
} from './worker-connection.ts';
import type { WorkerHost } from './worker-host.ts';

/** The task header that carries the claim. Its shape is a wire format kept in Weft's ledger. */
export const WEFT_CLAIM_HEADER = 'x-corvidae-worker-request';
/** Weft records no longer header value (`MAX_TASK_HEADER_VALUE_BYTES`, which it does not export). */
const MAXIMUM_CLAIM_BYTES = 4096;
/** How often a drain looks again for results the server has not acknowledged. */
const DRAIN_CHECK_MILLISECONDS = 25;
/** The longest a drain goes between tries to reconnect, in checks: about a second. */
const MAXIMUM_RECONNECT_CHECKS = 40;

/**
 * Every refusal reason a task can fail with. `heartbeat_stale` and `no_capacity` make the task
 * wait, and `worker_draining` and `worker_not_active` hold it, so none of those is ever a result.
 */
const REFUSAL_FAILURES = {
  unsafe_request: true,
  unknown_feature: true,
  grant_revoked: true,
  grant_principal_mismatch: true,
  grant_scope_mismatch: true,
  grant_activity_missing: true,
  grant_capability_missing: true,
  grant_connection_missing: true,
  grant_billing_missing: true,
  connection_unknown: true,
  connection_revoked: true,
  connection_revision_changed: true,
  connection_offline: true,
  connection_exhausted: true,
  scope_changed: true,
  installation_changed: true,
  generation_changed: true,
  registration_missing: true,
  local_permission_disabled: true,
  activity_not_accepted: true,
  runtime_unsupported: true,
  capability_unavailable: true,
  connection_not_verified: true,
  no_candidates: true,
} satisfies Record<
  Exclude<
    WorkerRefusalReason,
    'heartbeat_stale' | 'no_capacity' | 'worker_draining' | 'worker_not_active'
  >,
  true
>;

/** The failures the adapter itself reports, beside the host's refusal reasons. */
export const WEFT_WORKER_FAILURES = Object.freeze({
  /** The claim header is missing or malformed, or does not fit the Activity. */
  invalidClaim: 'invalid_claim',
  /** A connection Activity's input is not `{ model, tools, input }`. */
  invalidInput: 'invalid_input',
  /** The host's check threw before the Activity was invoked. */
  admissionFailed: 'admission_failed',
  /** The Activity threw. Its own message stays on this machine. */
  activityFailed: 'activity_failed',
  /** The Activity finished with a result Weft cannot carry, such as `undefined` or a `Date`. */
  invalidResult: 'invalid_result',
  /** The Activity was invoked and then abandoned, so it may or may not have taken effect. */
  unknownOutcome: 'unknown_outcome',
  /**
   * Weft's own text, which it does not export, for a task its client aborted without a server
   * cancel, as at a server shutdown. The Activity may or may not have taken effect.
   */
  taskCancelled: 'Task cancelled',
});

/**
 * Every message a task the adapter took can fail with. A workflow that lists them in a retry policy's
 * `nonRetryableErrors` is never dispatched again for one of them.
 */
export const WEFT_WORKER_FAILURE_MESSAGES: readonly string[] = Object.freeze([
  ...Object.values(WEFT_WORKER_FAILURES),
  ...Object.keys(REFUSAL_FAILURES),
]);

/** One Activity this installation hosts. `context` carries the host's abort signal and authority. */
export type WeftWorkerActivity = (
  input: unknown,
  context: WorkerAdapterContext,
) => Promise<unknown>;

type ClientSettings<Options> = Omit<Options, 'workflows' | 'concurrency' | 'interceptors'>;

/** Which of Weft's clients to use, with its own settings: server, queue, headers and deployment. */
export type WeftWorkerTransport =
  | Readonly<{
      transport: 'websocket';
      client: Omit<ClientSettings<RemoteWorkerOptions>, 'workerId'>;
    }>
  | Readonly<{ transport: 'long-poll'; client: ClientSettings<LongPollWorkerOptions> }>;

export type WeftWorkerOptions = WeftWorkerTransport &
  Readonly<{
    /** The same configuration the host is made with: its slots and its local allowlist. */
    host: Pick<WorkerHostConfiguration, 'slots' | 'activities'>;
    /** The installed Activities, by qualified `workflowType.activityName`. */
    activities: Readonly<Record<string, WeftWorkerActivity>>;
    /** The installed model Activities and the user's approvals, read when they are needed. */
    connections?: Readonly<{
      activities: WorkerConnectionActivities;
      grants(): readonly LocalConnectionGrant[];
    }>;
    /** What this machine is enrolled as now: it supplies the registration's scope and generation. */
    enrollment(): WorkerConnectionEnrollment | undefined;
    registration: Readonly<{ installationId: string; bindingId: string; workerId: string }>;
    /** Told why the server refused or dropped a registration. The host then retries. */
    onRegistrationFailed?(message: string): void;
    timers: RuntimeTimers;
  }>;

/** The host operations the adapter calls. */
export type WeftWorkerHost = Pick<WorkerHost, 'deliver' | 'cancel' | 'status'>;

const name = z.string().min(1).max(256);
const claimSchema = z.strictObject({
  version: z.literal(1),
  principal: name,
  scope: name,
  installationId: name,
  expectedGeneration: z.int(),
  connection: z
    .strictObject({
      reference: z.strictObject({ scope: name, id: name }),
      revision: z.int(),
    })
    .optional(),
  billingIntent: name.optional(),
});
const billingSchema = z.enum(['api-key', 'plan', 'platform', 'none']) satisfies z.ZodType<
  ConnectionBilling,
  ConnectionBilling
>;
const connectionInputSchema = z.strictObject({
  model: name,
  tools: z.array(name).max(128),
  input: z.unknown(),
});
/** Weft's name grammar, for both halves of a qualified name. */
const WEFT_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

type Ending =
  | Readonly<{ kind: 'value'; value: unknown }>
  | Readonly<{ kind: 'failed'; message: string }>
  /** No result for this task: only a server cancellation settles it. */
  | Readonly<{ kind: 'held' }>;

const held: Ending = { kind: 'held' };

/** A model call that may have been sent ends completed, so that no automatic retry pays again. */
const ambiguous: Ending = { kind: 'value', value: { status: 'ambiguous', dispatched: true } };

function failed(message: string): Ending {
  return { kind: 'failed', message };
}

/** What one delivery asks of the host and then of the Activity. */
type Delivery = Readonly<{
  request: WorkerActivityRequest;
  input: unknown;
  connection?: WorkerConnectionRequest;
}>;

/** One operation this process is delivering, shared by every redelivery of it. */
type Run = Delivery & {
  readonly ending: Promise<Ending>;
  readonly end: (ending: Ending) => void;
  /** Set once the client gave up on it, after which it is never delivered again. */
  abandoned: boolean;
  invoked: boolean;
  /** The highest attempt delivered to this process, which a waiting run is judged by. */
  attempt: number;
  value?: unknown;
};

function readClaim(header: string | undefined) {
  if (header === undefined || Buffer.byteLength(header, 'utf8') > MAXIMUM_CLAIM_BYTES) return;
  try {
    return claimSchema.parse(JSON.parse(header));
  } catch {
    return;
  }
}

/** Builds the host's request from the task and its claim, or says why it cannot. */
function readDelivery(
  operationId: string,
  activity: string,
  header: string | undefined,
  input: unknown,
  isConnectionActivity: boolean,
): Delivery | string {
  const claim = readClaim(header);
  if (!claim) return WEFT_WORKER_FAILURES.invalidClaim;
  const request: WorkerActivityRequest = {
    operationId,
    activity,
    principal: claim.principal,
    scope: claim.scope,
    installationId: claim.installationId,
    expectedGeneration: claim.expectedGeneration,
    requiredCapabilities: [],
    ...(claim.connection ? { connection: claim.connection } : {}),
    ...(claim.billingIntent === undefined ? {} : { billingIntent: claim.billingIntent }),
  };
  if (!isConnectionActivity) return { request, input };
  const billing = billingSchema.safeParse(claim.billingIntent);
  if (!claim.connection || !billing.success) return WEFT_WORKER_FAILURES.invalidClaim;
  const parsed = connectionInputSchema.safeParse(input);
  if (!parsed.success || !Object.hasOwn(parsed.data, 'input')) {
    return WEFT_WORKER_FAILURES.invalidInput;
  }
  return {
    request,
    input: parsed.data.input,
    connection: {
      version: 1,
      activity,
      owner: { principal: claim.principal, scope: claim.scope },
      enrollmentGeneration: claim.expectedGeneration,
      connection: claim.connection.reference,
      billing: billing.data,
      model: parsed.data.model,
      tools: parsed.data.tools,
      operationId,
      installationId: claim.installationId,
    },
  };
}

/** Resolves only for a server cancellation, which alone carries a string reason. */
function cancellationOf(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      if (typeof signal?.reason === 'string') resolve();
    };
    if (signal?.aborted) return settle();
    signal?.addEventListener('abort', settle, { once: true });
  });
}

/** The Activity names this process hosts and may advertise. Throws for a name no one would take. */
function advertisedNames(options: WeftWorkerOptions): string[] {
  const installed = [
    ...Object.keys(options.activities),
    ...(options.connections?.activities.activities ?? []),
  ];
  for (const each of installed) {
    const parts = each.split('.');
    if (parts.length !== 2 || !parts.every((part) => WEFT_NAME.test(part))) {
      throw new Error('An installed Activity name is not a qualified Weft name.');
    }
  }
  if (new Set(installed).size !== installed.length) {
    throw new Error('An Activity name is installed twice.');
  }
  const permitted = new Set(options.host.activities);
  return installed.filter((each) => permitted.has(each));
}

/** Weft's `workflows` map of the advertised names. Its functions are never the way in. */
function workflowsOf(names: readonly string[]): RemoteWorkerOptions['workflows'] {
  const workflows = new Map<string, string[]>();
  for (const each of names) {
    const [workflow = '', activity = ''] = each.split('.');
    workflows.set(workflow, [...(workflows.get(workflow) ?? []), activity]);
  }
  const unreachable = async (): Promise<never> => {
    throw new Error(WEFT_WORKER_FAILURES.admissionFailed);
  };
  return Object.fromEntries(
    [...workflows].map(([workflow, activities]) => [
      workflow,
      {
        name: workflow,
        activities: Object.fromEntries(activities.map((each) => [each, unreachable])),
      },
    ]),
  );
}

/** The part of the two clients the adapter needs. */
type Client = Readonly<{
  connect(): Promise<void>;
  /** Whether the server holds this Worker's registration. */
  registered(): boolean;
  unacknowledged(): number;
  close(): Promise<unknown>;
}>;

function clientOf(
  options: WeftWorkerOptions,
  workflows: RemoteWorkerOptions['workflows'],
  interceptor: ActivityInterceptor,
): Client {
  const shared = { workflows, concurrency: options.host.slots, interceptors: [interceptor] };
  if (options.transport === 'websocket') {
    const { workerId } = options.registration;
    const worker = new RemoteWorker({ ...options.client, ...shared, workerId });
    return {
      connect: () => worker.connect(),
      registered: () => worker.ready,
      unacknowledged: () => worker.unacknowledgedResultCount,
      // Not `disconnect`, which waits for held tasks that only the server can end. The server
      // requeues them once the connection closes.
      close: async () => worker[Symbol.dispose](),
    };
  }
  const worker = new LongPollWorker({ ...options.client, ...shared });
  return {
    connect: () => worker.connect(),
    registered: () => worker.ready,
    unacknowledged: () => worker.unacknowledgedResultCount,
    close: () => worker.stop(),
  };
}

/** The host's `adapter` and `link` over one Weft client. */
export function createWeftWorker(options: WeftWorkerOptions) {
  const { activities, connections, enrollment, registration, timers } = options;
  const advertised = advertisedNames(options);
  const modelActivities = new Set(connections?.activities.activities ?? []);
  const claim: WorkerRegistrationRequest = {
    version: 1,
    kind: 'worker-registration-request',
    ...registration,
    // A diagnostic claim only.
    engine: { kind: 'weft', protocolVersion: REMOTE_WORKER_PROTOCOL_VERSION },
    runtime: {
      name: options.client.runtimeName ?? 'unknown',
      version: options.client.runtimeVersion ?? '',
    },
    sdkVersion: VERSION,
    deployment: { name: options.client.deploymentName, buildId: options.client.buildId },
    activities: advertised,
    concurrency: options.host.slots,
    capabilities: [],
    connections: [],
  };
  // The host would refuse the same claim on every connect, so refuse it once, here.
  if (!parseWorkerRegistrationRequest(claim).ok) {
    throw new Error('The Worker registration claim is not one the Worker contract accepts.');
  }

  const runs = new Map<string, Run>();
  /** Operations this process invoked and its client abandoned. */
  const givenUp = new Set<string>();
  const changes = new Set<() => void>();
  let revision = 0;
  let invoked = 0;
  let draining = false;
  let attached: WeftWorkerHost | undefined;
  /** The installation this process runs as: the host's own, once it has registered. */
  let installationId = registration.installationId;

  /** Something a waiting delivery may depend on moved: readiness, a slot, a drain or an abort. */
  function changed(): void {
    revision += 1;
    for (const wake of changes) wake();
    changes.clear();
  }

  function changeAfter(seen: number): Promise<void> {
    if (revision !== seen) return Promise.resolve();
    return new Promise((resolve) => changes.add(resolve));
  }

  /** How one host answer ends the operation, or `undefined` to wait and deliver it again. */
  async function offer(run: Run): Promise<Ending | undefined> {
    const host = attached!;
    const result = await host.deliver(run.request, {
      engineActivityId: run.request.operationId,
      attemptNumber: run.attempt,
    });
    switch (result.outcome) {
      case 'completed':
        // Weft would refuse it with its own text, which no retry policy could have listed.
        return isRemoteWorkerJsonValue(run.value)
          ? { kind: 'value', value: run.value }
          : failed(WEFT_WORKER_FAILURES.invalidResult);
      case 'failed':
        return failed(WEFT_WORKER_FAILURES.activityFailed);
      case 'unknown':
        // A drain deadline or revocation stops the host; a cancellation leaves it running.
        return run.connection &&
          host.status().state === 'stopped' &&
          (await connections!.activities.mayHaveSent(run.request.operationId))
          ? ambiguous
          : failed(WEFT_WORKER_FAILURES.unknownOutcome);
      case 'cancelled':
        return held;
      case 'refused': {
        const { state } = host.status();
        if (state === 'draining' || state === 'stopped') return held;
        const { reason } = result.refusal;
        // Delivered before, and addressed to an installation this one is not: it may have been sent
        // there. Compared here, because the host names the person and the scope first, and a host
        // that is not yet heard names neither.
        if (run.connection && run.attempt > 1 && run.connection.installationId !== installationId) {
          return ambiguous;
        }
        if (reason === 'heartbeat_stale' || reason === 'no_capacity') return undefined;
        if (reason === 'worker_draining') return held;
        if (run.connection) {
          // A call with a record is never reported as refused: it may have been sent.
          const recorded = await connections!.activities.recorded(run.connection);
          if (recorded) return { kind: 'value', value: recorded };
        }
        // A host that is still running answers this only when its own check threw.
        if (reason === 'worker_not_active') return failed(WEFT_WORKER_FAILURES.admissionFailed);
        return failed(reason);
      }
    }
  }

  async function deliver(run: Run): Promise<Ending> {
    for (;;) {
      if (run.abandoned || draining) return held;
      const seen = revision;
      const ending = await offer(run);
      if (ending) return ending;
      await changeAfter(seen);
    }
  }

  function finish(run: Run, ending: Ending): void {
    runs.delete(run.request.operationId);
    if (run.invoked) invoked -= 1;
    run.end(ending);
    changed();
  }

  function begin(delivery: Delivery, attempt: number): Run {
    const { promise, resolve } = Promise.withResolvers<Ending>();
    const run: Run = {
      ...delivery,
      attempt,
      ending: promise,
      end: resolve,
      abandoned: false,
      invoked: false,
    };
    runs.set(delivery.request.operationId, run);
    // Started a turn later, so the caller has watched the task's signal first.
    queueMicrotask(
      () =>
        void deliver(run).then(
          (ending) => finish(run, ending),
          () => finish(run, failed(WEFT_WORKER_FAILURES.admissionFailed)),
        ),
    );
    return run;
  }

  /**
   * Any abort of the task reaches the host, so nothing pending goes on to run. Only the reason
   * decides, in {@link cancellationOf}, whether a result is sent.
   */
  function watch(run: Run, signal: AbortSignal | undefined): void {
    const abort = () => {
      if (runs.get(run.request.operationId) !== run) return;
      // The client, not the server, gave up on a call that may have happened.
      if (run.invoked && typeof signal?.reason !== 'string') givenUp.add(run.request.operationId);
      run.abandoned = true;
      attached?.cancel(run.request.operationId);
      changed();
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
  }

  const interceptor: ActivityInterceptor = {
    async execute(interception) {
      const { operationId, activityName, signal, attempt } = interception;
      // A remote task always has one, and without it nothing could be held or cancelled.
      if (operationId === undefined) throw new Error(WEFT_WORKER_FAILURES.admissionFailed);
      const delivery = supersede(operationId, attempt);
      let run = runs.get(operationId);
      let ending: Ending | undefined;
      if (run && attempt > run.attempt) {
        run.attempt = attempt;
        changed();
      }
      // Called once and given up on: never call it again, whatever this process is doing now.
      if (givenUp.has(operationId)) {
        run = undefined;
        ending =
          modelActivities.has(activityName) &&
          (await connections!.activities.hasRecord(operationId))
            ? ambiguous
            : failed(WEFT_WORKER_FAILURES.unknownOutcome);
      } else if (!run && (draining || !attached)) ending = held;
      if (!run && !ending) {
        const read = readDelivery(
          operationId,
          activityName,
          interception.headers.get(WEFT_CLAIM_HEADER),
          interception.input,
          modelActivities.has(activityName),
        );
        if (typeof read === 'string') ending = failed(read);
        else run = begin(read, attempt);
      }
      try {
        if (run) {
          watch(run, signal);
          ending = await Promise.race([run.ending, delivery.superseded]);
        }
        if (ending?.kind === 'value') return ending.value;
        // A client that gave up reports this as `taskCancelled`, which settles the task: holding
        // it back would let another process call the provider again.
        if (ending?.kind === 'failed') throw new Error(ending.message);
        // What a superseded delivery reports, the server refuses as stale.
        await Promise.race([cancellationOf(signal), delivery.superseded]);
        throw new Error(WEFT_WORKER_FAILURES.unknownOutcome);
      } finally {
        delivery.done();
      }
    },
  };

  /** The latest delivery of each operation; a later attempt releases the one before it. */
  const latest = new Map<string, Readonly<{ attempt: number; release(): void }>>();

  function supersede(operationId: string, attempt: number) {
    const { promise: superseded, resolve } = Promise.withResolvers<Ending>();
    const own = { attempt, release: () => resolve(held) };
    const previous = latest.get(operationId);
    if (previous && previous.attempt < attempt) previous.release();
    latest.set(operationId, own);
    return {
      superseded,
      done() {
        if (latest.get(operationId) === own) latest.delete(operationId);
      },
    };
  }

  const client = clientOf(options, workflowsOf(advertised), interceptor);

  /** Runs the Activity the host admitted, under the host's signal and authority. */
  async function invoke(run: Run, context: WorkerAdapterContext): Promise<unknown> {
    const { activity } = run.request;
    if (run.connection) {
      const result = await connections!.activities.run(run.connection, run.input, context);
      // A stop that cut the call short is never a completed result: only a real answer is.
      if (context.signal.aborted && (!result.dispatched || result.status === 'ambiguous')) {
        throw new Error(WEFT_WORKER_FAILURES.unknownOutcome);
      }
      return result;
    }
    const installed = Object.hasOwn(activities, activity) ? activities[activity] : undefined;
    if (!installed) throw new Error(WEFT_WORKER_FAILURES.admissionFailed);
    return installed(run.input, context);
  }

  let closing: Promise<void> | undefined;

  const pause = () =>
    new Promise<void>((resolve) => void timers.setTimeout(resolve, DRAIN_CHECK_MILLISECONDS));

  /**
   * Waits for running results and their acknowledgements, then closes the client. A draining host
   * does not reconnect, so this does, with the same client, which keeps what it has not sent. Once
   * the host has stopped, nothing waits for the server: a connection that went silent looks the same
   * as a good one. A result it did not get is lost, and the operation is delivered again.
   */
  async function close(context: WorkerAdapterContext): Promise<void> {
    const { signal } = context;
    const busy = () => invoked > 0 || (client.unacknowledged() > 0 && !signal.aborted);
    let reconnecting = false;
    // Checks to let pass before the next try, doubled by each refusal.
    let skipped = 0;
    let wait = 1;
    function reconnect(): void {
      if (reconnecting || signal.aborted || client.registered()) return;
      if (skipped > 0) {
        skipped -= 1;
        return;
      }
      reconnecting = true;
      // Not awaited: the clients bound no registration, and the drain deadline must still hold.
      void client
        .connect()
        .then(
          () => (wait = 1),
          () => {
            skipped = wait;
            wait = Math.min(wait * 2, MAXIMUM_RECONNECT_CHECKS);
          },
        )
        .finally(() => (reconnecting = false));
    }
    // Idle twice running: the client buffers and sends a result a few turns after the delivery
    // returns it.
    for (let idle = 0; idle < 2; idle = busy() ? 0 : idle + 1) {
      if (busy()) reconnect();
      await pause();
    }
    const closed = client.close();
    if (signal.aborted) return;
    const stopped = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => stopped.resolve(), { once: true });
    await Promise.race([closed, stopped.promise]);
  }

  const adapter: WorkerEngineAdapter = {
    async start(request, _attempt, context) {
      const run = runs.get(request.operationId);
      if (!run) throw new Error(WEFT_WORKER_FAILURES.admissionFailed);
      run.invoked = true;
      invoked += 1;
      run.value = await invoke(run, context);
    },
    advertise: async () => claim,
    admit: async () => ({ admitted: true }),
    heartbeat: async (registrationId, generation) => ({
      version: 1,
      kind: 'worker-heartbeat',
      registrationId,
      generation,
      sequence: 1,
      state: 'ready',
      inFlight: invoked,
    }),
    // The host aborts the signal it gave `start`, which is the whole cancellation.
    cancel: async () => {},
    drain(context) {
      draining = true;
      changed();
      closing ??= close(context);
      return closing;
    },
  };

  function verifiedConnections(enrolled: WorkerConnectionEnrollment) {
    const references = (connections?.grants() ?? [])
      .filter((grant) => samePairing(grant, enrolled))
      .map(({ reference }) => ({ scope: reference.scope, id: reference.id }));
    return [...new Map(references.map((each) => [JSON.stringify(each), each])).values()];
  }

  /** The control plane's answer, composed here once Weft has acknowledged the registration. */
  async function register(request: WorkerRegistrationRequest): Promise<WorkerRegistrationResponse> {
    try {
      await client.connect();
    } catch (error) {
      options.onRegistrationFailed?.(error instanceof Error ? error.message : String(error));
      throw new Error('The Weft server did not accept the registration.', { cause: error });
    }
    const enrolled = enrollment();
    if (!enrolled) throw new Error('This machine is not enrolled.');
    ({ installationId } = request);
    const answer = parseWorkerRegistrationResponse({
      version: 1,
      kind: 'worker-registration-response',
      outcome: 'accepted',
      registrationId: crypto.randomUUID(),
      scope: enrolled.scope,
      generation: enrolled.generation,
      acceptedActivities: request.activities,
      concurrency: request.concurrency,
      verifiedConnections: verifiedConnections(enrolled),
      capabilityGrants: [],
      heartbeat: { intervalMilliseconds: 10_000, freshnessMilliseconds: 30_000 },
      registeredAt: Date.now(),
    });
    // More than 32 approvals, or an enrollment with no generation: say so instead of retrying mutely.
    if (!answer.ok) {
      const message = 'The enrollment or approvals do not fit the Worker contract.';
      options.onRegistrationFailed?.(message);
      throw new Error(message);
    }
    // Not awaited: a slow sink must not hold up the registration. It runs once.
    void connections?.activities.publishUnpublished();
    return answer.value;
  }

  const link: WorkerControlLink = {
    connect: async (events) => ({
      register,
      async heartbeat(report) {
        if (!client.registered()) {
          events.disconnected();
          throw new Error('The Weft connection is gone.');
        }
        // The host applies this answer before the next timer turn, when waiting tasks look again.
        timers.setTimeout(changed, 0);
        return {
          version: 1,
          kind: 'worker-heartbeat-response',
          outcome: 'accepted',
          sequence: report.sequence,
          lastSeenAt: Date.now(),
        };
      },
      // A reconnect reuses the client, which keeps the results it has not delivered. Only the
      // adapter's drain closes it.
      close() {},
    }),
  };

  return {
    adapter,
    link,
    /** Gives the adapter the host it delivers to. Call it before `host.start()`. */
    attach(host: WeftWorkerHost): void {
      attached = host;
    },
  };
}
