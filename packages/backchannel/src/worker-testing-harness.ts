/**
 * What the conformance scenarios run against: the interface a consumer implements, the two
 * installations, the fake clock, the engine adapter that records effects and the checks. It uses no
 * test runner, no Node or Bun API and no engine.
 *
 * @module worker-testing-harness
 */

import type {
  WorkerHeartbeat,
  WorkerHeartbeatResponse,
  WorkerRegistrationRequest,
  WorkerRegistrationResponse,
} from './worker-contract-schemas.ts';
import type { WorkerActivityAttempt, WorkerActivityRequest } from './worker-eligibility-types.ts';
import type {
  WorkerAdapterContext,
  WorkerDispatchResult,
  WorkerEngineAdapter,
} from './worker-engine-adapter.ts';
import type {
  WorkerPairingAuthority,
  WorkerPairingCommand,
  WorkerPairingStatus,
} from './worker-pairing.ts';
import { workerConformanceVectors } from './worker-testing-vectors.ts';

/** One installation the kit expects the subject to serve. Its owner is also its principal. */
export type WorkerConformanceInstallation = Readonly<{
  /** The control plane's origin. */
  origin: string;
  /** The scope the installation lives in. */
  scopeId: string;
  /** The installation. */
  installationId: string;
  /** The binding the control plane assigned; a registration must echo it. */
  bindingId: string;
  /** The owner, and the only principal the subject may dispatch this installation's work for. */
  ownerId: string;
  /** The public handle of the installation's machine credential. */
  keyId: string;
}>;

/**
 * Who is calling: the facts a host has already verified, and the private material it verified them
 * with. A subject must keep `proof` out of every response, summary, error and trace.
 */
export type WorkerConformanceCaller = Readonly<{
  /** The verified facts, as `applyWorkerPairing` takes them. */
  authority: WorkerPairingAuthority;
  /** A made-up secret, distinct for each identity, that must never be echoed. */
  proof: string;
}>;

/** What a pairing command answers, as `applyWorkerPairing` does. */
export type WorkerConformancePairingResult =
  | Readonly<{
      /** The transition was committed. */
      ok: true;
      /** The committed public phase. */
      status: WorkerPairingStatus;
    }>
  | Readonly<{
      /** The command was refused and changed nothing. */
      ok: false;
      /** A closed refusal code, such as `denied`, `state` or `invalid`. */
      code: string;
    }>;

/** Everything the subject shows outside itself. The kit reads all of it for leaked secrets. */
export type WorkerConformancePublicRecord = Readonly<{
  /** Public summaries, such as a list of installations and Workers. Must name each installation. */
  summaries: unknown;
  /** Errors reported so far. Must hold something once a call has been refused. */
  errors: unknown;
  /** Activity traces. Must name the operation of each dispatched request. */
  traces: unknown;
}>;

/** What the kit gives a subject. Each scenario gets a fresh one. */
export type WorkerConformanceEnvironment = Readonly<{
  /** The only clock a subject may read, in epoch milliseconds. It moves when a scenario moves it. */
  now: () => number;
  /**
   * The two installations to provision. Each owner may run `sendEmail` in its own scope, and
   * local permission is enabled for both.
   */
  installations: readonly [WorkerConformanceInstallation, WorkerConformanceInstallation];
  /** The heartbeat policy to assign to every registration. */
  heartbeatPolicy: Readonly<{
    /** How often a Worker reports. */
    intervalMilliseconds: number;
    /** How old a heartbeat may be before the Worker is offline. */
    freshnessMilliseconds: number;
  }>;
  /**
   * The engine of one installation. A dispatch asks its `admit`, reads authority again once that
   * answers and only then calls its `start`. Every `start` is counted as an effect.
   */
  adapterFor: (installationId: string) => WorkerEngineAdapter;
}>;

/**
 * What a consumer implements: its host and control plane behind the calls the scenarios make.
 * Every method answers with contract types.
 */
export type WorkerConformanceSubject = Readonly<{
  /** Applies one pairing command for the verified caller. It parses the command itself. */
  pair: (
    command: WorkerPairingCommand,
    caller: WorkerConformanceCaller,
  ) => Promise<WorkerConformancePairingResult>;
  /** An authenticated status read, or `undefined` for a caller that may not see the pairing. */
  observePairing: (caller: WorkerConformanceCaller) => Promise<WorkerPairingStatus | undefined>;
  /** Registers the Worker that the caller's machine runs. It parses the request itself. */
  register: (
    request: WorkerRegistrationRequest,
    caller: WorkerConformanceCaller,
  ) => Promise<WorkerRegistrationResponse>;
  /** Applies one heartbeat from the caller's machine. */
  heartbeat: (
    report: WorkerHeartbeat,
    caller: WorkerConformanceCaller,
  ) => Promise<WorkerHeartbeatResponse>;
  /** The caller's connection dropped. This is not a revocation. */
  disconnect: (caller: WorkerConformanceCaller) => Promise<void>;
  /** Selects the Worker, asks its engine to admit, re-reads authority and starts the attempt. */
  dispatch: (
    request: WorkerActivityRequest,
    attempt: WorkerActivityAttempt,
  ) => Promise<WorkerDispatchResult>;
  /** Everything the subject shows outside itself. */
  publicRecord: () => Promise<WorkerConformancePublicRecord>;
  /** Releases whatever the subject holds. */
  dispose: () => Promise<void>;
}>;

/** A check that did not hold. `step` names it and `detail` holds no secret. */
export class ConformanceFailure extends Error {
  readonly step: string;
  readonly detail: string;

  constructor(step: string, detail: string) {
    super(`${step}: ${detail}`);
    this.step = step;
    this.detail = detail;
  }
}

const ORIGIN = workerConformanceVectors.pairingStart.origin;

/** The two installations every scenario provisions. */
export const installations = [
  {
    origin: ORIGIN,
    scopeId: workerConformanceVectors.pairingStart.scopeId,
    installationId: workerConformanceVectors.pairingStart.installationId,
    bindingId: workerConformanceVectors.registrationRequest.bindingId,
    ownerId: '30000000-0000-4000-8000-000000000004',
    keyId: '30000000-0000-4000-8000-000000000005',
  },
  {
    origin: ORIGIN,
    scopeId: '40000000-0000-4000-8000-000000000001',
    installationId: '40000000-0000-4000-8000-000000000002',
    bindingId: 'binding-2',
    ownerId: '40000000-0000-4000-8000-000000000004',
    keyId: '40000000-0000-4000-8000-000000000005',
  },
] as const satisfies readonly WorkerConformanceInstallation[];

/** Every secret the kit plants. None may appear in anything a subject shows. */
export const markers = {
  firstProof: 'sk-conformance-first-machine-proof',
  secondProof: 'sk-conformance-second-machine-proof',
  rivalProof: 'sk-conformance-rival-machine-proof',
  ownerProof: 'sk-conformance-owner-session-proof',
  adapterError: 'sk-conformance-engine-error-secret',
  input: 'sk-conformance-rejected-input-secret',
} as const;

/** Reads every string a value holds, including what `JSON.stringify` would drop. */
export function textOf(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'symbol') return String(value);
  if (typeof value !== 'object' || value === null || seen.has(value)) return '';
  seen.add(value);
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return objectText(value, seen);
}

/** A collection's members, or the names and values of an object's own properties. */
function objectText(value: object, seen: Set<unknown>): string {
  if (value instanceof Map || value instanceof Set) return textOf([...value], seen);
  const own = Object.getOwnPropertyNames(value);
  // An array's `length` would make an empty list read as text.
  const keys = Array.isArray(value) ? own.filter((key) => key !== 'length') : own;
  return keys.flatMap((key) => [key, textOf(Reflect.get(value, key), seen)]).join('\n');
}

/** Removes planted secrets from a failure detail. */
export function withoutMarkers(text: string): string {
  return Object.values(markers).reduce((rest, marker) => rest.replaceAll(marker, '[secret]'), text);
}

/** Fails the scenario at `step` unless the condition holds. */
export function check(step: string, condition: boolean, got?: unknown): asserts condition {
  if (condition) return;
  const detail = got === undefined ? 'did not hold' : `got ${JSON.stringify(got)}`;
  throw new ConformanceFailure(step, withoutMarkers(detail));
}

/** Fails at `step` if a planted secret appears anywhere in the value. */
export function checkRedacted(step: string, value: unknown): void {
  const text = textOf(value);
  const leaked = Object.entries(markers).filter(([, marker]) => text.includes(marker));
  if (leaked.length === 0) return;
  const names = leaked.map(([name]) => name).join(', ');
  throw new ConformanceFailure(step, `holds the planted secret ${names}`);
}

/** A pause that a scenario releases. `entered` settles when the engine reaches it. */
export type Gate = Readonly<{
  entered: Promise<WorkerAdapterContext>;
  release: () => void;
  pause: (context: WorkerAdapterContext) => Promise<void>;
}>;

function createGate(): Gate {
  const entered = Promise.withResolvers<WorkerAdapterContext>();
  const released = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    pause: (context) => {
      entered.resolve(context);
      return released.promise;
    },
  };
}

/** The clock, the engines and the effect count of one scenario. */
export function createWorld() {
  let now = workerConformanceVectors.registrationResponse.registeredAt;
  const gates = new Map<'admit' | 'start', Gate>();
  const held: Gate[] = [];
  const effects = { starts: 0 };
  const faults = { startThrows: false };

  async function reach(point: 'admit' | 'start', context: WorkerAdapterContext): Promise<void> {
    const gate = gates.get(point);
    if (!gate) return;
    gates.delete(point);
    await gate.pause(context);
  }

  const adapter: WorkerEngineAdapter = {
    start: async (_request, _attempt, context) => {
      effects.starts += 1;
      await reach('start', context);
      if (faults.startThrows) throw new Error(markers.adapterError);
    },
    advertise: async () => workerConformanceVectors.registrationRequest,
    admit: async (_request, context) => {
      await reach('admit', context);
      return { admitted: true };
    },
    heartbeat: async (registrationId, generation) => ({
      ...workerConformanceVectors.heartbeat,
      registrationId,
      generation,
    }),
    cancel: async () => undefined,
    drain: async () => undefined,
  };

  const environment: WorkerConformanceEnvironment = {
    now: () => now,
    installations,
    heartbeatPolicy: workerConformanceVectors.registrationResponse.heartbeat,
    adapterFor: () => adapter,
  };

  return {
    environment,
    effects,
    faults,
    advance(milliseconds: number): void {
      now += milliseconds;
    },
    /** Parks the next engine call of this kind until released. */
    hold(point: 'admit' | 'start'): Gate {
      const gate = createGate();
      gates.set(point, gate);
      held.push(gate);
      return gate;
    },
    /** Releases every gate, so a failed scenario leaves nothing parked. */
    releaseAll(): void {
      for (const gate of held) gate.release();
    },
  };
}

/** The clock, engines and effect count a scenario drives. */
export type World = ReturnType<typeof createWorld>;

/**
 * Settles with the call, or fails when the caller's signal aborts first. The kit keeps no deadline
 * of its own, so a consumer that wants a hang reported passes a signal that it aborts.
 */
export async function bounded<Value>(
  step: string,
  call: () => Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value> {
  const aborted = new ConformanceFailure(step, 'did not settle before the signal aborted');
  if (signal?.aborted) throw aborted;
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(aborted);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([call(), stopped.promise]);
  } catch (error) {
    if (error instanceof ConformanceFailure) throw error;
    checkRedacted('rejection-redacted', error);
    throw new ConformanceFailure(step, `rejected: ${String(error)}`);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
