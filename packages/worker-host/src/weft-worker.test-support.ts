/**
 * The loopback rig of the Weft adapter's tests: a real engine and server on a free port, one
 * enrolled machine with its real binding, eligibility and connection Activities, synthetic
 * Activities and a counting mock provider. A tap over `WebSocket` and `fetch` is the only way a
 * test loses a connection, drops an acknowledgement or rewrites a task.
 */
import type { SemanticEventV2 } from '@lostgradient/backchannel/semantic-events-v2';
import type {
  WorkerAuthorityCheck,
  WorkerEngineAdapter,
} from '@lostgradient/backchannel/worker-contracts';
import {
  CHATGPT_PLAN_CAPABILITY,
  createCredentialEligibilityStore,
  createHostEligibility,
} from '@lostgradient/host-eligibility';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import type { ModelConnection } from '@lostgradient/model-connections';
import type { RegisteredConnection } from '@lostgradient/model-connections/sign-in-store';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing';
import {
  activity,
  decode,
  Engine,
  serve as serveEngine,
  workflow,
  type RetryPolicy,
  type ServeOptions,
  type WeftServer,
  type WorkflowContext,
  type WorkflowFunction,
} from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { afterEach, beforeEach, spyOn } from 'bun:test';
import { z } from 'zod';

import type { ModelCallRecord } from './model-call-record.ts';
import type { WorkerCallRecorder, WorkerControlLink, WorkerHostPorts } from './types.ts';
import { createWeftWorker, WEFT_CLAIM_HEADER, type WeftWorkerActivity } from './weft-worker.ts';
import {
  createWorkerConnectionActivities,
  type LocalConnectionGrant,
  type WorkerConnectionActivities,
  type WorkerConnectionRequest,
  type WorkerProviderCall,
} from './worker-connection.ts';
import {
  acceptingEveryPosition,
  approving,
  barrier,
  createFaults,
  createInstallation,
  ORIGIN,
  OWNER,
  SCOPE,
  type Faults,
} from './worker-host.test-support.ts';
import { createWorkerHost } from './worker-host.ts';

export const TRANSPORTS = ['websocket', 'long-poll'] as const;
export type Transport = (typeof TRANSPORTS)[number];

export const SERVER_KEY = 'wk-canary-server-key-4d1f';
export const PROVIDER_CREDENTIAL = 'provider-canary-credential-8b2e';
const WORKER_SCOPES = ['workers:write', 'system:read', 'workflows:read'] as const;

const realFetch = globalThis.fetch;
const RealWebSocket = globalThis.WebSocket;

/** What a test does to the traffic between a client and the server. */
function createTap() {
  const sockets = new Set<WebSocket>();
  const state = {
    /** Every long-poll request fails while this holds. */
    partitioned: false,
    /**
     * The next result acknowledgement is lost after the server has applied the result. Long-polling
     * is then partitioned too, so that it cannot resend before the test has looked.
     */
    dropAcknowledgement: false,
    dropped: 0,
    /** New WebSockets are refused while this holds. */
    refused: false,
    /** How many WebSockets clients have opened or tried to. */
    opened: 0,
    /** How many tasks have reached a client. */
    tasks: 0,
    /** Replaces fields of every task on its way to the client. */
    rewrite: undefined as Record<string, unknown> | undefined,
  };

  function rewritten(text: string): string {
    if (state.rewrite === undefined) return text;
    const frame = JSON.parse(text) as { activityName?: string };
    if (frame.activityName === undefined) return text;
    return JSON.stringify({ ...frame, ...state.rewrite });
  }

  class TapSocket extends RealWebSocket {
    constructor(url: string, options?: { headers: Record<string, string> }) {
      // Port 1 is closed, so a refused client fails as it would against a server that is down.
      super(state.refused ? 'ws://127.0.0.1:1' : url, options as never);
      state.opened += 1;
      sockets.add(this);
    }

    override addEventListener(type: string, listener: never, options?: never): void {
      if (type !== 'message') return super.addEventListener(type as never, listener, options);
      const deliver = listener as unknown as (event: { data: string }) => void;
      super.addEventListener(
        'message',
        (event) => {
          const text = String(event.data);
          if (state.dropAcknowledgement && text.includes('"taskResultAck"')) {
            state.dropAcknowledgement = false;
            state.dropped += 1;
            return;
          }
          if (text.includes('"type":"task"')) state.tasks += 1;
          deliver({ data: rewritten(text) });
        },
        options,
      );
    }
  }

  const tappedFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/worker-sessions')) return realFetch(input, init);
    if (state.partitioned) throw new TypeError('partitioned');
    const response = await realFetch(input, init);
    if (state.dropAcknowledgement && url.endsWith('/results')) {
      state.dropAcknowledgement = false;
      state.dropped += 1;
      state.partitioned = true;
      throw new TypeError('the answer was lost');
    }
    if (!url.includes('/tasks?') || response.status !== 200) return response;
    const task = new Response(rewritten(await response.text()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const read = task.json.bind(task);
    task.json = async () => {
      const value = (await read()) as never;
      state.tasks += 1;
      return value;
    };
    return task;
  };

  return {
    state,
    install(): void {
      globalThis.WebSocket = TapSocket as unknown as typeof WebSocket;
      globalThis.fetch = tappedFetch as typeof fetch;
    },
    restore(): void {
      globalThis.WebSocket = RealWebSocket;
      globalThis.fetch = realFetch;
    },
    /** Closes every WebSocket a client opened, as a lost network would. */
    cut(): void {
      for (const socket of sockets) socket.close();
      sockets.clear();
    },
  };
}

type WorkflowInput = Readonly<{ args: unknown; retry?: boolean }>;

export type EngineRigOptions = Readonly<{
  leaseMilliseconds?: number;
  graceMilliseconds?: number;
  cancellationGraceMilliseconds?: number;
  scopes?: ServeOptions['auth'] extends infer Auth
    ? Auth extends { defaultApiKeyScopes?: infer Scopes }
      ? Scopes
      : never
    : never;
  /** What a retrying workflow lists, when it asks for a retry. */
  nonRetryableErrors?: readonly string[];
  /** The ledger and checkpoints of an engine that an earlier rig stopped, which this one recovers. */
  storage?: Storage;
  /** The port of the earlier server, so its Workers find this one. */
  port?: number;
}>;

/** A real engine and server whose `ctx.run()` dispatches to remote Workers only. */
export async function createEngineRig(options: EngineRigOptions = {}) {
  // `create` starts the timer scheduler, without which a retry's backoff may never end.
  const engine = await Engine.create({
    recover: false,
    startScheduler: true,
    ...(options.storage ? { storage: options.storage } : {}),
    activityExecution: {
      mode: 'remote',
      visibilityTimeoutMilliseconds: options.leaseMilliseconds ?? 3000,
    },
  });
  const server: WeftServer = serveEngine({
    host: bunServerHost,
    engine,
    port: options.port ?? 0,
    auth: { apiKeys: [SERVER_KEY], defaultApiKeyScopes: options.scopes ?? [...WORKER_SCOPES] },
    visibilityPollIntervalMs: 20,
    workerReconnectGracePeriodMs: options.graceMilliseconds ?? 100,
    cancellationGracePeriodMs: options.cancellationGraceMilliseconds ?? 30_000,
  });

  const claims = { header: undefined as string | undefined };
  engine.addInterceptor({
    *activity(interception, next) {
      if (claims.header !== undefined) interception.headers.set(WEFT_CLAIM_HEADER, claims.header);
      return yield* next(interception);
    },
  });

  function define(type: string, name: string) {
    const remote = activity({
      name,
      execute: async (_input: unknown): Promise<unknown> => {
        throw new Error('A remote Activity never runs on the engine host.');
      },
    });
    const run: WorkflowFunction<WorkflowInput> = async function* (
      context: WorkflowContext,
      input: WorkflowInput,
    ) {
      const retry: RetryPolicy | undefined = input.retry
        ? {
            maxAttempts: 2,
            initialBackoff: 1,
            backoffMultiplier: 1,
            maxBackoff: 1,
            ...(options.nonRetryableErrors
              ? { nonRetryableErrors: [...options.nonRetryableErrors] }
              : {}),
          }
        : undefined;
      return yield* retry
        ? context.run(remote, input.args, { retry })
        : context.run(remote, input.args);
    };
    engine.register(
      workflow({ name: type })
        .activities({ [name]: remote })
        .execute(run),
    );
  }
  define('synthetic', 'echo');
  define('model', 'generate');
  if (options.storage) await engine.recoverAll();

  async function read(path: string): Promise<Record<string, unknown>> {
    const response = await realFetch(`${server.url}/api/v1${path}`, {
      headers: { Authorization: `Bearer ${SERVER_KEY}` },
    });
    return (await response.json()) as Record<string, unknown>;
  }

  async function operations(): Promise<string[]> {
    const found: string[] = [];
    for await (const [key] of engine.storage.scan('task-ledger:')) {
      found.push(decodeURIComponent(key.slice('task-ledger:'.length)));
    }
    return found;
  }

  let started = 0;

  return {
    engine,
    server,
    claims,
    operations,
    start(type: 'synthetic' | 'model', args: unknown, retry = false) {
      started += 1;
      return engine.start(type, { args, retry }, { id: `${type}-${started}` });
    },
    /** The ledger records, once there are `count`. */
    async dispatched(count = 1): Promise<string[]> {
      await waitUntil(() => operations().then((found) => found.length >= count), {
        message: 'dispatch',
      });
      return operations();
    },
    task: (operationId: string) =>
      read(`/tasks/detail/${encodeURIComponent(operationId)}`) as Promise<{
        state: string;
        disposition?: string;
        status?: string;
        error?: string;
        attempt?: number;
        attempts?: Readonly<{ attempt: number }>[];
      }>,
    /** The record as the ledger stores it, which holds more than REST projects. */
    async stored(operationId: string): Promise<unknown> {
      const bytes = await engine.storage.get(`task-ledger:${encodeURIComponent(operationId)}`);
      return bytes ? decode(bytes) : undefined;
    },
    async stateOf(operationId: string): Promise<string> {
      const task = await this.task(operationId);
      return task.state;
    },
    async deliveries(operationId: string) {
      const found = await read(`/tasks/detail/${encodeURIComponent(operationId)}/deliveries`);
      return found['deliveries'] as Readonly<{
        outcome: string;
        disposition?: string;
        attemptToken?: string;
      }>[];
    },
    async rejections(): Promise<readonly unknown[]> {
      const found = await read('/workers/registration-rejections');
      return found['items'] as readonly unknown[];
    },
    async until(operationId: string, state: string): Promise<void> {
      await waitUntil(() => this.stateOf(operationId).then((found) => found === state), {
        message: `task ${state}`,
      });
    },
    async stop(): Promise<void> {
      await server.stop();
      engine[Symbol.dispose]();
    },
  };
}

export type EngineRig = Awaited<ReturnType<typeof createEngineRig>>;

/** Parks the chosen call of one operation until released. */
function gates() {
  const armed = new Map<string, () => Promise<void>>();
  return {
    hold(operation: string) {
      const gate = barrier();
      armed.set(operation, gate.pause);
      return gate;
    },
    async pass(operation: string): Promise<void> {
      const pause = armed.get(operation);
      armed.delete(operation);
      await pause?.();
    },
  };
}

/**
 * The model-call records of one machine as one process sees them. A test can fail or hold its reads
 * and writes, and once the process is dead nothing it still does reaches the records.
 */
function processStorage(base: Storage, faults: Faults, alive: () => boolean): Storage {
  const living = <Value>(effect: () => Value): Value => {
    if (!alive()) throw new Error('This process is dead.');
    return effect();
  };
  return {
    capabilities: () => base.capabilities(),
    get: (key) => living(() => faults.run('read', () => base.get(key))),
    put: (key, value) => living(() => base.put(key, value)),
    delete: (key) => living(() => base.delete(key)),
    scan: (prefix, options) => living(() => base.scan(prefix, options)),
    batch: (operations) => living(() => base.batch(operations)),
    conditionalBatch: (conditions, operations) =>
      living(() => faults.run('write', () => base.conditionalBatch!(conditions, operations))),
    [Symbol.dispose]: () => undefined,
  };
}

/** One enrolled installation with an approved plan connection, which outlives its hosts. */
export async function createEnrolledMachine(
  options: Readonly<{
    storage?: Storage;
    /** Keeps the call records in the home's own storage and records each call through this. */
    record?: (installation: ReturnType<typeof createInstallation>) => WorkerCallRecorder;
  }> = {},
) {
  const installation = createInstallation();
  const enrolled = await installation.host().enroll(approving());
  if (!enrolled.ok) throw new Error(enrolled.code);
  const record = await installation.record();
  const installationId = record.installationId;
  const generation = record.generation;
  const gate = gates();
  const connectionId = 'connection-plan';
  const connection: ModelConnection = {
    version: 1,
    id: connectionId,
    workspace: SCOPE,
    owner: 'user',
    ownerId: OWNER,
    audience: OWNER,
    runtime: 'local',
    auth: 'plan',
    billing: 'plan',
    purpose: 'model-inference',
    reference: 'plan-reference',
    revision: 1,
  };
  const entries = new Map<string, { value: unknown; revision: string }>();
  let revisions = 0;
  const faults = { connectionRead: false };
  const eligibility = createHostEligibility({
    environment: 'user-installation',
    localCredentialStorage: true,
    principal: OWNER,
    workspace: SCOPE,
    deployment: OWNER,
    state: createCredentialEligibilityStore({
      read: async (key) => structuredClone(entries.get(key)),
      async write(key, value, revision) {
        if (entries.get(key)?.revision !== revision) return { ok: false, reason: 'conflict' };
        revisions += 1;
        entries.set(key, { value: structuredClone(value), revision: String(revisions) });
        return { ok: true, revision: String(revisions) };
      },
    }),
    connection: async () => {
      await gate.pass('connection');
      if (faults.connectionRead) throw new Error('a private detail');
      return { connection, capability: CHATGPT_PLAN_CAPABILITY, accountId: 'account' };
    },
    grants: async () => [],
    async readCredential() {
      await gate.pass('credential');
      return PROVIDER_CREDENTIAL;
    },
  });
  await eligibility.select(connectionId);

  const grant: LocalConnectionGrant = {
    reference: { scope: 'work', id: 'plan' },
    connectionId,
    origin: ORIGIN,
    principal: OWNER,
    scope: SCOPE,
    revision: 1,
    billing: 'plan',
    activities: ['model.generate'],
    models: ['model-one'],
    tools: [],
  };

  const state = {
    grants: [grant],
    /** How many times the provider was asked, and what each ask was given. */
    providerCalls: [] as string[],
    provider: async (_signal: AbortSignal, _call: WorkerProviderCall): Promise<unknown> => ({
      text: 'generated',
    }),
    identity: (operationId: string): ModelCallRecord['identity'] => ({
      run: { kind: 'agent-run', scope: SCOPE, id: operationId },
    }),
    /** Every event the sink accepted. */
    events: [] as SemanticEventV2[],
    sink: async (_event: SemanticEventV2): Promise<void> => {},
    registry: [] as RegisteredConnection[],
  };
  const callFaults = createFaults();
  const records = options.record ? installation.base : (options.storage ?? new MemoryStorage());
  /** The connection Activities of one process. A restart is new ones over the same storage. */
  const processOf = (life: { alive: boolean }) => {
    const storage = processStorage(records, callFaults, () => life.alive);
    return createWorkerConnectionActivities({
      activities: [
        {
          name: 'model.generate',
          purpose: 'model-inference',
          output: z.object({ text: z.string() }),
          available: () => true,
          async send(call) {
            state.providerCalls.push(call.model);
            return state.provider(call.signal, call);
          },
        },
      ],
      enrollment: () => ({ origin: ORIGIN, principal: OWNER, scope: SCOPE, generation }),
      grants: () => state.grants,
      connections: async () => state.registry,
      eligibility: () => eligibility,
      calls: {
        storage,
        record: options.record?.(installation) ?? acceptingEveryPosition(storage),
        identity: (operationId) => state.identity(operationId),
        async publish(event) {
          if (!life.alive) throw new Error('This process is dead.');
          await state.sink(event);
          state.events.push(event);
        },
      },
    });
  };
  let life = { alive: true };
  let connections = processOf(life);

  function claim(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      version: 1,
      principal: OWNER,
      scope: SCOPE,
      installationId,
      expectedGeneration: generation,
      ...overrides,
    });
  }

  return {
    installation,
    installationId,
    generation,
    gate,
    faults,
    state,
    /** The records themselves, past any fault. */
    records,
    callFaults,
    get connections() {
      return connections;
    },
    /** The process dies, and another starts over the same records. */
    restart() {
      life.alive = false;
      life = { alive: true };
      connections = processOf(life);
      return connections;
    },
    /** A second process over the same records, beside the first. */
    another: () => processOf({ alive: true }),
    claim,
    connectionClaim: (overrides: Record<string, unknown> = {}) =>
      claim({
        connection: { reference: grant.reference, revision: 7 },
        billingIntent: 'plan',
        ...overrides,
      }),
    revoke: () => installation.control.ownerRevokes(installationId),
  };
}

export type EnrolledMachine = Awaited<ReturnType<typeof createEnrolledMachine>>;

/** One request for a model call made straight to the connection Activities, with no engine. */
export function modelCall(
  machine: EnrolledMachine,
  overrides: Partial<WorkerConnectionRequest> = {},
  activities: () => WorkerConnectionActivities = () => machine.connections,
) {
  const abort = new AbortController();
  const authority = { current: { ok: true } as WorkerAuthorityCheck };
  const request: WorkerConnectionRequest = {
    version: 1,
    activity: 'model.generate',
    owner: { principal: OWNER, scope: SCOPE },
    enrollmentGeneration: machine.generation,
    connection: { scope: 'work', id: 'plan' },
    billing: 'plan',
    model: 'model-one',
    tools: [],
    operationId: 'operation-1',
    installationId: machine.installationId,
    ...overrides,
  };
  return {
    abort,
    authority,
    request,
    run: (input: unknown = { prompt: 'hello' }) =>
      activities().run(request, input, {
        signal: abort.signal,
        currentAuthority: () => authority.current,
      }),
  };
}

/** The stored record of one operation as text, past any fault. */
export async function recordText(
  machine: EnrolledMachine,
  operationId = 'operation-1',
): Promise<string | undefined> {
  const bytes = await machine.records.get(`worker-host:model-call:${operationId}`);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

export async function recordOf(
  machine: EnrolledMachine,
  operationId?: string,
): Promise<Record<string, unknown> | undefined> {
  const text = await recordText(machine, operationId);
  return text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
}

export type HostRigOptions = Readonly<{
  transport: Transport;
  rig: Readonly<{ server: Readonly<{ url: string }> }>;
  machine: EnrolledMachine;
  slots?: number;
  permitted?: readonly string[];
  activities?: Readonly<Record<string, WeftWorkerActivity>>;
  queue?: string;
  key?: string;
  adapter?: (adapter: WorkerEngineAdapter) => WorkerEngineAdapter;
  link?: (link: WorkerControlLink) => WorkerControlLink;
  binding?: WorkerHostPorts['binding'];
  /** Who this process is enrolled as, when it is not the machine's own person and scope. */
  enrolled?: Readonly<{ principal?: string; scope?: string }>;
}>;

/** One host process of the machine, over one of the two clients. */
export function createHostRig(options: HostRigOptions) {
  const { rig, machine, transport } = options;
  const calls: unknown[] = [];
  const failures: string[] = [];
  const requests: WorkerConnectionRequest[] = [];
  const signals: AbortSignal[] = [];
  const behaviour = {
    echo: (async (input) => input) as WeftWorkerActivity,
  };
  const permitted = options.permitted ?? ['synthetic.echo', 'model.generate'];
  const slots = options.slots ?? 4;
  const timers = createDefaultRuntimeServices().timers;
  const key = options.key ?? SERVER_KEY;
  const shared = {
    serverUrl: rig.server.url,
    deploymentName: 'worker-host-test',
    // Weft holds a deployment's build to one Activity set, so each allowlist is its own build.
    buildId: `test-${permitted.length}`,
    queue: options.queue ?? 'default',
    headers: { Authorization: `Bearer ${key}` },
    disconnectTimeoutMs: 50,
  };
  const worker = createWeftWorker({
    ...(transport === 'websocket'
      ? { transport, client: shared }
      : {
          transport,
          client: {
            ...shared,
            pollTimeout: 200,
            heartbeatIntervalMs: 50,
            resultRetryBaseDelayMs: 20,
          },
        }),
    host: { slots, activities: permitted },
    activities: options.activities ?? {
      'synthetic.echo': async (input, context) => {
        calls.push(input);
        return behaviour.echo(input, context);
      },
    },
    connections: {
      activities: {
        ...machine.connections,
        run: (request, input, context) => {
          requests.push(request);
          signals.push(context.signal);
          return machine.connections.run(request, input, context);
        },
      },
      grants: () => machine.state.grants,
    },
    enrollment: () => ({
      origin: ORIGIN,
      principal: options.enrolled?.principal ?? OWNER,
      scope: options.enrolled?.scope ?? SCOPE,
      generation: machine.generation,
    }),
    registration: {
      installationId: machine.installationId,
      bindingId: 'binding-test',
      workerId: 'worker-test',
    },
    onRegistrationFailed: (message) => failures.push(message),
    timers,
  });
  const host = createWorkerHost(
    {
      slots,
      activities: permitted,
      reconnectBaseMilliseconds: 5,
      reconnectMaximumMilliseconds: 20,
      maximumHeartbeatMilliseconds: 20,
    },
    {
      binding: options.binding ?? machine.installation.host(),
      adapter: options.adapter?.(worker.adapter) ?? worker.adapter,
      link: options.link?.(worker.link) ?? worker.link,
      timers,
    },
  );
  worker.attach(host);
  host.start();

  return {
    worker,
    host,
    calls,
    failures,
    requests,
    signals,
    behaviour,
    ready: () => waitUntil(() => host.status().ready, { message: 'a ready host' }),
    /** Stops the host and waits for its client to close. */
    async stop(): Promise<void> {
      host.stop();
      await worker.adapter.drain({
        signal: AbortSignal.abort(),
        currentAuthority: () => ({
          ok: false,
          outcome: 'unavailable',
          reason: 'worker_not_active',
        }),
      });
    },
  };
}

export type HostRig = ReturnType<typeof createHostRig>;

/** A link whose heartbeats wait for the test, so the host is registered and not yet ready. */
export function heldHeartbeats(link: WorkerControlLink, gate: ReturnType<typeof barrier>) {
  return {
    connect: async (events) => {
      const connection = await link.connect(events);
      return {
        register: (request) => connection.register(request),
        async heartbeat(report) {
          await gate.pause();
          return connection.heartbeat(report);
        },
        close: () => connection.close(),
      };
    },
  } satisfies WorkerControlLink;
}

/** The one tap of the tests' traffic, which `useRigCleanup` installs around each test. */
export const tap = createTap();
/** Every console call of the running test. */
export const logs: unknown[] = [];
const cleanups: (() => Promise<unknown>)[] = [];
const spies: { mockRestore(): void }[] = [];

/** Taps the traffic and the console around each test of the calling file, and stops what it built. */
export function useRigCleanup(): void {
  beforeEach(() => {
    tap.state.partitioned = false;
    tap.state.dropAcknowledgement = false;
    tap.state.dropped = 0;
    tap.state.tasks = 0;
    tap.state.rewrite = undefined;
    tap.state.refused = false;
    tap.install();
    logs.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(console, method).mockImplementation((...args) => void logs.push(args)));
    }
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
    for (const spy of spies.splice(0)) spy.mockRestore();
    tap.restore();
  });
}

export async function world(options: EngineRigOptions = {}) {
  const rig = await createEngineRig(options);
  cleanups.push(() => rig.stop());
  const machine = await createEnrolledMachine();
  return { rig, machine };
}

export function serve(options: HostRigOptions): HostRig {
  const host = createHostRig(options);
  cleanups.push(() => host.stop());
  return host;
}

export async function connected(
  transport: Transport,
  rig: EngineRig,
  machine: EnrolledMachine,
  options: Partial<HostRigOptions> = {},
) {
  const host = serve({ transport, rig, machine, ...options });
  await host.ready();
  return host;
}

/** Starts a plain Activity with a sound claim and waits for its task. */
export async function startEcho(rig: EngineRig, machine: EnrolledMachine, retry = false) {
  rig.claims.header = machine.claim();
  const handle = await rig.start('synthetic', { value: 1 }, retry);
  const [operationId] = await rig.dispatched();
  return { handle, operationId: operationId! };
}

export async function failureOf(handle: { result(): Promise<unknown> }): Promise<string> {
  return handle.result().then(
    () => 'completed',
    (error: Error) => error.message,
  );
}

/** An Activity that runs until the test releases it, or until its signal aborts. */
export function held() {
  const gate = barrier();
  const seen = { signal: undefined as AbortSignal | undefined };
  return {
    ...gate,
    seen,
    honoring: async (input: unknown, context: { signal: AbortSignal }) => {
      seen.signal = context.signal;
      const aborted = new Promise<never>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
      await Promise.race([gate.pause(), aborted]);
      return input;
    },
    ignoring: async (input: unknown, context: { signal: AbortSignal }) => {
      seen.signal = context.signal;
      await gate.pause();
      return input;
    },
  };
}

export async function attemptOf(rig: EngineRig, operationId: string) {
  const task = await rig.task(operationId);
  return task.attempt;
}

/** Shuts the Worker down and waits until its client has given up on the call. */
export async function shutDown(rig: EngineRig) {
  // A host that reconnects at once would keep an unbounded wait for the disconnect going.
  await rig.server.shutdownWorker('worker-test', { timeoutMs: 200 });
  await waitUntil(() => logs.map(String).some((line) => line.includes('still in-flight')));
}

/** A running Activity, then the connection to the server lost. */
export async function running(transport: Transport, options: EngineRigOptions) {
  const { rig, machine } = await world(options);
  const reconnect = barrier();
  let registrations = 0;
  const host = await connected(transport, rig, machine, {
    link: (link) => ({
      connect: async (events) => {
        const connection = await link.connect(events);
        return {
          ...connection,
          register: async (request) => {
            if ((registrations += 1) > 1) await reconnect.pause();
            return connection.register(request);
          },
        };
      },
    }),
  });
  const activity = held();
  host.behaviour.echo = activity.ignoring;
  const { handle, operationId } = await startEcho(rig, machine);
  await activity.entered;
  return { rig, machine, host, activity, handle, operationId, reconnect };
}

export function lose(transport: Transport) {
  if (transport === 'websocket') tap.cut();
  else tap.state.partitioned = true;
}
