import {
  applyWorkerPairing,
  decideWorkerPosition,
  observeWorkerPairing,
  type WorkerPairingAuthority,
  type WorkerPairingCommand,
  type WorkerPairingRecord,
  type WorkerPairingStore,
  type WorkerPositionRequest,
} from '@lostgradient/backchannel/worker-contracts';
import { MemoryStorage, type Storage } from '@lostgradient/storage';

import { decodeEnrollmentRecord, type EnrollmentRecord } from './enrollment-record.ts';
import { ENROLLMENT_STORAGE_KEY } from './enrollment-store.ts';
import type {
  WorkerBindingConfiguration,
  WorkerCallRecorder,
  WorkerController,
  WorkerCredential,
  WorkerEnrollmentConfirmation,
  WorkerHostAuthority,
  WorkerHostSession,
  WorkerSecretStore,
} from './types.ts';
import { createWorkerBinding } from './worker-binding.ts';
import { WORKER_POSITION_STORAGE_KEY } from './worker-position.ts';

/** The refused authority a test expects of a session. */
export function closed(
  outcome: Extract<WorkerHostAuthority, { ok: false }>['outcome'],
  reason: Extract<WorkerHostAuthority, { ok: false }>['reason'],
): WorkerHostAuthority {
  return { ok: false, outcome, reason };
}

export const ORIGIN = 'https://control.example.test';
export const OTHER_ORIGIN = 'https://other.example.test';
export const SCOPE = '10000000-0000-4000-8000-000000000001';
export const OWNER = '10000000-0000-4000-8000-000000000002';
export const OTHER_OWNER = '10000000-0000-4000-8000-000000000003';
export const START = 1_700_000_000_000;
export const GRANT_END = START + 3_600_000;
/** Every planted secret starts with this, so a leak is found by one search. */
export const SECRET_MARKER = 'sk-planted-machine-secret';
export const ADAPTER_MARKER = 'planted-challenge-in-an-adapter-error';

export const configuration = {
  origin: ORIGIN,
  scopeId: SCOPE,
} satisfies WorkerBindingConfiguration;

export function identifier(value: number): string {
  return `20000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

/** A pause that a test releases. `entered` settles when the code under test reaches it. */
export function barrier() {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    async pause(): Promise<void> {
      entered.resolve();
      await released.promise;
    },
  };
}

export type Kind =
  | 'write'
  | 'read'
  | 'put'
  | 'get'
  | 'delete'
  | 'readGeneration'
  | 'observe'
  | 'send'
  | 'position'
  | 'createCredential'
  /** The home's position row, counted apart from the enrollment's. */
  | 'positionRead'
  | 'positionWrite';

/** `lost` performs the effect and then fails, as a lost response or a crash after it does. */
export type Fault = Readonly<{ kind: Kind; at: number; mode: 'fail' | 'lost' }>;

export function createFaults() {
  const counts = new Map<Kind, number>();
  const pauses = new Map<string, () => Promise<void>>();
  let planned: Fault | undefined;
  return {
    counts,
    plan(fault: Fault | undefined): void {
      counts.clear();
      planned = fault;
    },
    /** Parks the next call of this kind, after its effect, until released. */
    hold(kind: Kind) {
      const gate = barrier();
      pauses.set(kind, gate.pause);
      return gate;
    },
    async run<Value>(kind: Kind, effect: () => Promise<Value>): Promise<Value> {
      const count = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, count);
      const hit = planned?.kind === kind && planned.at === count ? planned : undefined;
      if (hit?.mode === 'fail') throw new Error(ADAPTER_MARKER);
      const value = await effect();
      const pause = pauses.get(kind);
      if (pause) {
        pauses.delete(kind);
        await pause();
      }
      if (hit?.mode === 'lost') throw new Error(ADAPTER_MARKER);
      return value;
    },
  };
}

export type Faults = ReturnType<typeof createFaults>;

function faultStorage(base: MemoryStorage, faults: Faults): Storage {
  return {
    capabilities: () => base.capabilities(),
    get: (key) =>
      faults.run(key === WORKER_POSITION_STORAGE_KEY ? 'positionRead' : 'read', () =>
        base.get(key),
      ),
    put: (key, value) => base.put(key, value),
    delete: (key) => base.delete(key),
    scan: (prefix, options) => base.scan(prefix, options),
    batch: (operations) => base.batch(operations),
    conditionalBatch: (conditions, operations) =>
      faults.run(
        operations.some(({ key }) => key === ENROLLMENT_STORAGE_KEY) ? 'write' : 'positionWrite',
        () => base.conditionalBatch(conditions, operations),
      ),
    [Symbol.dispose]: () => undefined,
  };
}

/** Records a call for a test that is not about positions: every one is accepted. */
export function acceptingEveryPosition(storage: Storage): WorkerCallRecorder {
  return async (conditions, operations) => {
    try {
      const written = await storage.conditionalBatch!([...conditions], [...operations]);
      return written ? { ok: true } : { ok: false, code: 'conflict' };
    } catch {
      return { ok: false, code: 'storage_unavailable' };
    }
  };
}

export function createSecrets(faults: Faults) {
  const entries = new Map<string, string>();
  const store: WorkerSecretStore = {
    put: (reference, secret) => faults.run('put', async () => void entries.set(reference, secret)),
    get: (reference) => faults.run('get', async () => entries.get(reference)),
    delete: (reference) => faults.run('delete', async () => void entries.delete(reference)),
  };
  return { entries, store };
}

/** A control plane built on the shared pairing contract's own decisions. */
export function createControlPlane(clock: () => number, origin = ORIGIN) {
  const faults = createFaults();
  const bindings = new Map<string, { revision: number; record: WorkerPairingRecord }>();
  const keys = new Map<string, string>();
  const sent: WorkerPairingCommand[] = [];
  /** Where each installation's home stands, and every position that was presented. */
  const positions = new Map<string, { attemptId: string; count: number; marker: string }>();
  const presented: WorkerPositionRequest[] = [];
  const state = {
    ownerId: OWNER,
    grantExpiresAt: GRANT_END,
    /** The owner approves as soon as an attempt starts. */
    autoConfirm: true,
    /** Whether the host's adapter can authenticate as the owner, which `revoke` needs. */
    ownerAuthenticated: true,
  };
  const pairings: WorkerPairingStore = {
    load: async (key) => {
      const found = bindings.get(key.installationId);
      return found && { revision: String(found.revision), record: found.record };
    },
    commit: async (key, expected, record, _authority, validBefore) => {
      const found = bindings.get(key.installationId);
      if ((found && String(found.revision)) !== expected) return false;
      if (validBefore !== undefined && clock() >= validBefore) return false;
      bindings.set(key.installationId, { revision: (found?.revision ?? 0) + 1, record });
      return true;
    },
  };
  const destination = (installationId: string) => ({ scopeId: SCOPE, installationId, origin });
  const proves = (credential: WorkerCredential | undefined) =>
    credential !== undefined && keys.get(credential.keyId) === credential.secret;

  function ownerAuthority(installationId: string, attemptId?: string): WorkerPairingAuthority {
    return {
      ...destination(installationId),
      kind: 'owner',
      ownerId: state.ownerId,
      ...(attemptId ? { attemptId } : {}),
    };
  }

  function machineAuthority(
    command: WorkerPairingCommand,
    credential: WorkerCredential,
    replacement: WorkerCredential | undefined,
  ): WorkerPairingAuthority {
    const current = bindings.get(command.installationId)?.record;
    return {
      ...destination(command.installationId),
      kind: 'machine',
      ownerId: state.ownerId,
      keyId: credential.keyId,
      attemptId: 'attemptId' in command ? command.attemptId : current?.attemptId,
      ...(replacement ? { replacementKeyId: replacement.keyId } : {}),
    };
  }

  async function ownerConfirms(installationId: string): Promise<void> {
    const record = bindings.get(installationId)!.record;
    await applyWorkerPairing(
      pairings,
      {
        ...destination(installationId),
        version: 1,
        kind: 'confirm',
        attemptId: record.attemptId,
        generation: record.generation,
      },
      ownerAuthority(installationId, record.attemptId),
      clock(),
    );
  }

  async function apply(
    command: WorkerPairingCommand,
    proof: Parameters<WorkerController['send']>[1],
  ): Promise<{ ok: boolean }> {
    sent.push(command);
    const { credential, replacement } = proof;
    let authority: WorkerPairingAuthority;
    if (command.kind === 'revoke' && state.ownerAuthenticated) {
      authority = ownerAuthority(command.installationId);
    } else {
      if (!credential || (command.kind !== 'start' && !proves(credential))) return { ok: false };
      authority = machineAuthority(command, credential, replacement);
    }
    const result = await applyWorkerPairing(pairings, command, authority, clock());
    if (!result.ok) return { ok: false };
    if (command.kind === 'start') {
      keys.set(credential!.keyId, credential!.secret);
      positions.delete(command.installationId);
    }
    if (replacement) keys.set(replacement.keyId, replacement.secret);
    if (command.kind === 'start' && state.autoConfirm) await ownerConfirms(command.installationId);
    return { ok: true };
  }

  const controller: WorkerController = {
    readGeneration: ({ installationId }) =>
      faults.run(
        'readGeneration',
        async () => bindings.get(installationId)?.record.generation ?? 0,
      ),
    observe: (query, credential) =>
      faults.run('observe', async () => {
        const record = bindings.get(query.installationId)?.record;
        if (!record || !proves(credential)) return undefined;
        const status = observeWorkerPairing(record, {
          ...destination(query.installationId),
          kind: 'machine',
          ownerId: record.ownerId,
          keyId: credential.keyId,
          attemptId: query.attemptId,
        });
        if (!status) return undefined;
        return {
          status,
          ...(status.state === 'pending' ? {} : { principalId: record.ownerId }),
          ...(status.state === 'active' ? { grantExpiresAt: state.grantExpiresAt } : {}),
        };
      }),
    send: (command, proof) => faults.run('send', () => apply(command, proof)),
    position: (request, credential) =>
      faults.run('position', async () => {
        presented.push(request);
        const { installationId, attemptId, count, marker, mode } = request;
        const record = bindings.get(installationId)?.record;
        if (
          record?.state !== 'active' ||
          record.attemptId !== attemptId ||
          record.keyId !== credential.keyId ||
          !proves(credential)
        )
          return undefined;
        const decision = decideWorkerPosition(positions.get(installationId), request);
        if (decision === 'moved' && mode === 'take')
          positions.set(installationId, { attemptId, count, marker });
        return { accepted: decision !== 'refused' };
      }),
  };

  return {
    faults,
    bindings,
    keys,
    sent,
    positions,
    presented,
    state,
    controller,
    ownerConfirms,
    /** The owner revokes on the control plane, outside this host. */
    async ownerRevokes(installationId: string): Promise<void> {
      const record = bindings.get(installationId)!.record;
      await applyWorkerPairing(
        pairings,
        {
          ...destination(installationId),
          version: 1,
          kind: 'revoke',
          generation: record.generation,
        },
        ownerAuthority(installationId),
        clock(),
      );
    },
  };
}

export type ControlPlane = ReturnType<typeof createControlPlane>;

/** One installation: its own storage and secret store, which survive a restarted host. */
export function createInstallation(
  plane?: ControlPlane,
  /** A test that drives timers passes its runtime's clock, so there is only one. */
  time: { now: number } = { now: START },
) {
  const control = plane ?? createControlPlane(() => time.now);
  const faults = createFaults();
  const base = new MemoryStorage();
  const storage = faultStorage(base, faults);
  const secrets = createSecrets(faults);
  let identifiers = 0;
  let credentials = 0;

  /** A new host process over the same storage, secrets and control plane. */
  function host(overrides: Partial<WorkerBindingConfiguration> = {}) {
    return createWorkerBinding(
      { ...configuration, ...overrides },
      {
        storage,
        secrets: secrets.store,
        controller: control.controller,
        now: () => time.now,
        randomId: () => identifier((identifiers += 1)),
        createCredential: () =>
          faults.run('createCredential', async () => {
            credentials += 1;
            return {
              keyId: identifier(900_000 + credentials),
              secret: `${SECRET_MARKER}-${credentials}-${crypto.randomUUID()}`,
            };
          }),
      },
    );
  }

  async function record(): Promise<EnrollmentRecord> {
    const decoded = decodeEnrollmentRecord((await base.get(ENROLLMENT_STORAGE_KEY))!);
    if (!decoded.ok) throw new Error(decoded.code);
    return decoded.record;
  }

  async function text(): Promise<string | undefined> {
    const bytes = await base.get(ENROLLMENT_STORAGE_KEY);
    return bytes ? new TextDecoder().decode(bytes) : undefined;
  }

  return { control, faults, base, storage, secrets, time, host, record, text };
}

export type Installation = ReturnType<typeof createInstallation>;

export async function bindingOf(installation: Installation) {
  const record = await installation.record();
  return record.binding;
}

export async function installationIdOf(installation: Installation) {
  const record = await installation.record();
  return record.installationId;
}

export async function discardOf(installation: Installation) {
  const record = await installation.record();
  return record.discard;
}

/** Records what the operator was asked and answers it. */
export function approving(answer = true) {
  const asked: WorkerEnrollmentConfirmation[] = [];
  return {
    asked,
    confirm: async (request: WorkerEnrollmentConfirmation) => {
      asked.push(request);
      return answer;
    },
  };
}

export async function admit(host: ReturnType<Installation['host']>): Promise<WorkerHostSession> {
  const opened = await host.open();
  if (!opened.ok) throw new Error(opened.code);
  return opened.session;
}
