import {
  planWorkerRegistration,
  type WorkerActivityAttempt,
  type WorkerActivityRequest,
  type WorkerAdapterContext,
  type WorkerAdmission,
  type WorkerEngineAdapter,
  type WorkerHeartbeat,
  type WorkerHeartbeatResponse,
  type WorkerRegistrationRequest,
  type WorkerRegistrationResponse,
} from '@lostgradient/backchannel/worker-contracts';
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { waitUntil } from '@lostgradient/testing';

import type {
  WorkerControlEvents,
  WorkerControlLink,
  WorkerDeliveryResult,
  WorkerHostConfiguration,
  WorkerHostPorts,
  WorkerHostState,
} from './types.ts';
import {
  approving,
  barrier,
  createInstallation,
  installationIdOf,
  OWNER,
  START,
} from './worker-host.test-support.ts';
import { createWorkerHost } from './worker-host.ts';

export const WORKSPACE = 'scope-main';
export const INTERVAL = 10_000;
export const FRESHNESS = 30_000;

/** Runs every queued microtask. All the fakes here settle through microtasks only. */
// load-proof: the fakes, memory storage and manual clock leave only microtasks pending, which all run before the next macrotask on any host.
export function flush(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

type Accepted = Extract<WorkerRegistrationResponse, { outcome: 'accepted' }>;

export function acceptedRegistration(
  request: WorkerRegistrationRequest,
  generation: number,
  overrides: Partial<Accepted> = {},
): Accepted {
  return {
    version: 1,
    kind: 'worker-registration-response',
    outcome: 'accepted',
    registrationId: `registration-${generation}`,
    scope: WORKSPACE,
    generation,
    acceptedActivities: request.activities,
    concurrency: request.concurrency,
    verifiedConnections: [{ scope: WORKSPACE, id: 'model-1' }],
    capabilityGrants: [
      { capability: 'model-access', decision: 'granted' },
      { capability: 'harness-access', decision: 'denied' },
      { capability: 'graceful-drain', decision: 'granted' },
    ],
    heartbeat: { intervalMilliseconds: INTERVAL, freshnessMilliseconds: FRESHNESS },
    registeredAt: START,
    ...overrides,
  };
}

export function accepted(report: WorkerHeartbeat): WorkerHeartbeatResponse {
  return {
    version: 1,
    kind: 'worker-heartbeat-response',
    outcome: 'accepted',
    sequence: report.sequence,
    lastSeenAt: START,
  };
}

export function rejected(
  code: Extract<WorkerHeartbeatResponse, { outcome: 'rejected' }>['code'],
): WorkerHeartbeatResponse {
  return { version: 1, kind: 'worker-heartbeat-response', outcome: 'rejected', code };
}

/** The control plane's side of one connection, with everything the host sent on it. */
export type FakeConnection = {
  readonly events: WorkerControlEvents;
  readonly registrations: WorkerRegistrationRequest[];
  readonly heartbeats: WorkerHeartbeat[];
  closed: number;
};

function createLink() {
  const connections: FakeConnection[] = [];
  let highWaterGeneration = 0;
  const behaviour = {
    connect: async (): Promise<void> => undefined,
    register: async (request: WorkerRegistrationRequest): Promise<unknown> => {
      const plan = planWorkerRegistration({
        request,
        ...(highWaterGeneration
          ? {
              current: {
                workerId: request.workerId,
                generation: highWaterGeneration,
                lifecycle: 'active' as const,
              },
            }
          : {}),
        highWaterGeneration,
      });
      highWaterGeneration = plan.generation;
      return acceptedRegistration(request, plan.generation);
    },
    heartbeat: async (report: WorkerHeartbeat): Promise<unknown> => accepted(report),
    close: (): void => undefined,
  };
  const link: WorkerControlLink = {
    async connect(events) {
      const connection: FakeConnection = { events, registrations: [], heartbeats: [], closed: 0 };
      connections.push(connection);
      await behaviour.connect();
      return {
        register: (request) => {
          connection.registrations.push(request);
          return behaviour.register(request);
        },
        heartbeat: (report) => {
          connection.heartbeats.push(report);
          return behaviour.heartbeat(report);
        },
        close: () => {
          connection.closed += 1;
          behaviour.close();
        },
      };
    },
  };
  return { link, connections, behaviour };
}

export const claim = {
  version: 1,
  kind: 'worker-registration-request',
  installationId: 'adapter-guess',
  bindingId: 'binding-1',
  workerId: 'worker-1',
  engine: { kind: 'weft', protocolVersion: 8 },
  runtime: { name: 'bun', version: '1.3.14' },
  sdkVersion: '0.18.0',
  deployment: { name: 'personal', buildId: 'build-1' },
  activities: ['sendEmail', 'chargeCard', 'deleteAll'],
  concurrency: 10,
  capabilities: ['model-access', 'cancellation', 'harness-access'],
  connections: [
    {
      kind: 'model',
      reference: { scope: WORKSPACE, id: 'model-1' },
      summary: { label: 'Model', availability: 'available' },
    },
  ],
} as const satisfies WorkerRegistrationRequest;

export type Started = Readonly<{
  request: WorkerActivityRequest;
  attempt: WorkerActivityAttempt;
  context: WorkerAdapterContext;
  done: PromiseWithResolvers<void>;
}>;

function createAdapter() {
  const calls = { advertise: 0, admit: 0, start: 0, heartbeat: 0, cancel: 0, drain: 0 };
  const started: Started[] = [];
  const contexts: WorkerAdapterContext[] = [];
  const behaviour = {
    advertise: async (): Promise<WorkerRegistrationRequest> => ({
      ...claim,
      activities: [...claim.activities],
      capabilities: [...claim.capabilities],
      connections: [...claim.connections],
    }),
    admit: async (): Promise<WorkerAdmission> => ({ admitted: true }),
    heartbeat: async (): Promise<void> => undefined,
    cancel: async (): Promise<void> => undefined,
    drain: async (): Promise<void> => undefined,
  };
  const adapter = {
    async advertise(context) {
      calls.advertise += 1;
      contexts.push(context);
      return behaviour.advertise();
    },
    async admit(_request, context) {
      calls.admit += 1;
      contexts.push(context);
      return behaviour.admit();
    },
    start(request, attempt, context) {
      calls.start += 1;
      const done = Promise.withResolvers<void>();
      started.push({ request, attempt, context, done });
      return done.promise;
    },
    async heartbeat(registrationId, generation, context) {
      calls.heartbeat += 1;
      contexts.push(context);
      await behaviour.heartbeat();
      return {
        version: 1,
        kind: 'worker-heartbeat',
        registrationId,
        generation,
        sequence: 999,
        state: 'ready',
        inFlight: 999,
      };
    },
    async cancel() {
      calls.cancel += 1;
      await behaviour.cancel();
    },
    async drain(context) {
      calls.drain += 1;
      contexts.push(context);
      await behaviour.drain();
    },
  } satisfies WorkerEngineAdapter;
  return { adapter, calls, started, contexts, behaviour };
}

export type RigOptions = Readonly<{
  configuration?: Partial<WorkerHostConfiguration>;
  binding?: (real: WorkerHostPorts['binding']) => WorkerHostPorts['binding'];
}>;

export type Installed = Awaited<ReturnType<typeof createEnrolled>>;

/** One enrolled installation and the single clock everything over it reads. */
export async function createEnrolled() {
  const runtime = createManualRuntimeServices({ origin: new Date(START).toISOString() });
  const installation = createInstallation(undefined, {
    get now() {
      return runtime.clock.now();
    },
  });
  const enrolled = await installation.host().enroll(approving());
  if (!enrolled.ok) throw new Error(enrolled.code);
  const installationId = await installationIdOf(installation);
  return { runtime, installation, installationId };
}

export async function createRig(options: RigOptions = {}, installed?: Installed) {
  const base = installed ?? (await createEnrolled());
  const { runtime, installation, installationId } = base;
  const link = createLink();
  const engine = createAdapter();
  const real = installation.host();
  const binding = options.binding ? options.binding(real) : real;
  const host = createWorkerHost(
    { slots: 2, activities: ['sendEmail', 'chargeCard', 'absent'], ...options.configuration },
    { binding, adapter: engine.adapter, link: link.link, timers: runtime.timers },
  );

  function request(overrides: Partial<WorkerActivityRequest> = {}): WorkerActivityRequest {
    return {
      operationId: 'operation-1',
      principal: OWNER,
      scope: WORKSPACE,
      installationId,
      expectedGeneration: 1,
      activity: 'sendEmail',
      requiredCapabilities: ['model-access'],
      ...overrides,
    };
  }

  function deliver(
    overrides: Partial<WorkerActivityRequest> = {},
    attemptNumber = 1,
  ): Promise<WorkerDeliveryResult> {
    return host.deliver(request(overrides), { engineActivityId: 'engine-1', attemptNumber });
  }

  function reaches(state: WorkerHostState): Promise<void> {
    return waitUntil(() => host.status().state === state, { message: `the host to be ${state}` });
  }

  async function launch(): Promise<void> {
    host.start();
    await reaches('admitting');
    await flush();
  }

  async function advance(milliseconds: number): Promise<void> {
    await runtime.advance(milliseconds);
    await flush();
  }

  /** Delivers and waits until the adapter has been asked to start it. */
  async function running(operationId = 'operation-1') {
    const before = engine.calls.start;
    const result = deliver({ operationId });
    await waitUntil(() => engine.calls.start > before, { message: 'the Activity to start' });
    return { result, ...engine.started.at(-1)! };
  }

  /** Holds the adapter's admission answer until released. */
  function holdAdmission() {
    const gate = barrier();
    engine.behaviour.admit = async () => {
      await gate.pause();
      return { admitted: true };
    };
    return gate;
  }

  return {
    ...base,
    host,
    link,
    engine,
    request,
    deliver,
    reaches,
    launch,
    advance,
    running,
    holdAdmission,
    timers: () => runtime.pendingTimers().length,
    connection: (index: number) => link.connections[index]!,
  };
}

export type Rig = Awaited<ReturnType<typeof createRig>>;
