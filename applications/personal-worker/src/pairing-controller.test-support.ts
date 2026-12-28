/**
 * A throwaway controller for the Worker pairing contract: `applyWorkerPairing` and
 * `observeWorkerPairing` behind the HTTP paths the Worker command calls, with one-use codes. It
 * decides transitions only through the shared contract.
 */
import {
  applyWorkerPairing,
  decideWorkerPosition,
  observeWorkerPairing,
  WorkerPositionRequestSchema,
  type WorkerPairingAuthority,
  type WorkerPairingCommand,
  type WorkerPairingRecord,
  type WorkerPairingStore,
  type WorkerPositionRequest,
} from '@lostgradient/backchannel/worker-contracts';
import type { EnrollmentRecord, WorkerCredential } from '@lostgradient/worker-host';

import {
  controllerPaths,
  keyIdentifierHeader,
  ownerCodeHeader,
  type ControllerRefusal,
} from './controller-client.ts';

export const scopeId = '10000000-0000-4000-8000-000000000001';
export const ownerId = '10000000-0000-4000-8000-000000000002';

/** A pause that a test releases. `entered` settles when a request reaches it. */
function barrier() {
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

type Destination = { origin: string; scopeId: string; installationId: string };
type CodeKind = 'pair' | 'revoke';
type Code = { kind: CodeKind; expiresAt: number; used: boolean };

export function createPairingController(clock: () => number = Date.now) {
  const bindings = new Map<string, { revision: number; record: WorkerPairingRecord }>();
  /** The last position accepted from each installation's home. */
  const positions = new Map<
    string,
    Pick<WorkerPositionRequest, 'attemptId' | 'count' | 'marker'>
  >();
  const keys = new Map<string, string>();
  const codes = new Map<string, Code>();
  const commands: WorkerPairingCommand[] = [];
  /** Everything each request carried, for scans. */
  const requests: { path: string; headers: Record<string, string>; body: string }[] = [];
  const holds = new Map<WorkerPairingCommand['kind'], () => Promise<void>>();
  /** The controller's own origin and scope, which every authority carries, never the request's. */
  const identity = { origin: 'https://control.example.test', scopeId };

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

  const proves = (credential: WorkerCredential | undefined) =>
    credential !== undefined && keys.get(credential.keyId) === credential.secret;

  function ownerAuthority(destination: Destination, attemptId?: string): WorkerPairingAuthority {
    return { ...destination, kind: 'owner', ownerId, ...(attemptId ? { attemptId } : {}) };
  }

  /** The reason a one-use code cannot authorize this, or `undefined` when it can. */
  function codeProblem(value: string | null, kind: CodeKind): ControllerRefusal | undefined {
    const code = value === null ? undefined : codes.get(value);
    if (code === undefined || code.kind !== kind) return 'code_unknown';
    if (code.used) return 'code_used';
    return clock() >= code.expiresAt ? 'code_expired' : undefined;
  }

  async function confirm(installationId: string): Promise<void> {
    const { record } = bindings.get(installationId)!;
    const destination = { ...identity, installationId };
    await applyWorkerPairing(
      pairings,
      {
        ...destination,
        version: 1,
        kind: 'confirm',
        attemptId: record.attemptId,
        generation: record.generation,
      },
      ownerAuthority(destination, record.attemptId),
      clock(),
    );
  }

  async function command(
    value: WorkerPairingCommand,
    credential: WorkerCredential | undefined,
    code: string | null,
  ): Promise<{ ok: boolean; reason?: ControllerRefusal }> {
    const { installationId } = value;
    const destination = { ...identity, installationId };
    let authority: WorkerPairingAuthority;
    let spent: Code | undefined;
    if (value.kind === 'revoke') {
      const problem = codeProblem(code, 'revoke');
      if (problem) return { ok: false, reason: problem };
      spent = codes.get(code!);
      authority = ownerAuthority(destination);
    } else {
      if (value.kind === 'start') {
        const problem = codeProblem(code, 'pair');
        if (problem) return { ok: false, reason: problem };
        spent = codes.get(code!);
      } else if (!proves(credential)) return { ok: false, reason: 'refused' };
      if (!credential) return { ok: false, reason: 'refused' };
      const current = bindings.get(installationId)?.record;
      authority = {
        ...destination,
        kind: 'machine',
        ownerId,
        keyId: credential.keyId,
        attemptId: 'attemptId' in value ? value.attemptId : current?.attemptId,
      };
    }
    // Spent before the first await, so two requests cannot both use one code.
    if (spent) spent.used = true;
    const result = await applyWorkerPairing(pairings, value, authority, clock());
    if (!result.ok) {
      if (spent) spent.used = false;
      if (value.kind !== 'start' || result.code !== 'state')
        return { ok: false, reason: 'refused' };
      const active = bindings.get(installationId)?.record.state === 'active';
      return { ok: false, reason: active ? 'already_paired' : 'attempt_in_progress' };
    }
    if (value.kind === 'start') {
      keys.set(credential!.keyId, credential!.secret);
      positions.delete(installationId);
      await confirm(installationId);
    }
    return { ok: true };
  }

  function observe(
    query: Destination & { attemptId: string },
    credential: WorkerCredential | undefined,
  ) {
    const record = bindings.get(query.installationId)?.record;
    if (!record || !proves(credential)) return undefined;
    const { attemptId, installationId } = query;
    const status = observeWorkerPairing(record, {
      ...identity,
      installationId,
      kind: 'machine',
      ownerId: record.ownerId,
      keyId: credential!.keyId,
      attemptId,
    });
    if (!status) return undefined;
    return {
      status,
      ...(status.state === 'pending' ? {} : { principalId: record.ownerId }),
      ...(status.state === 'active' ? { grantExpiresAt: clock() + 3_600_000 } : {}),
    };
  }

  /** Judges where a home stands by the shared rule. */
  function position(request: WorkerPositionRequest, credential: WorkerCredential | undefined) {
    const { installationId, attemptId, count, marker, mode } = request;
    if (observe(request, credential)?.status.state !== 'active') return undefined;
    const decision = decideWorkerPosition(positions.get(installationId), request);
    if (decision === 'moved' && mode === 'take')
      positions.set(installationId, { attemptId, count, marker });
    return { accepted: decision !== 'refused' };
  }

  async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const text = await request.text();
    requests.push({ path, headers: Object.fromEntries(request.headers), body: text });
    const body = JSON.parse(text) as Record<string, unknown>;
    const secret = request.headers.get('authorization')?.replace(/^Bearer /, '');
    const keyId = request.headers.get(keyIdentifierHeader);
    const credential = secret !== undefined && keyId !== null ? { keyId, secret } : undefined;

    if (path === controllerPaths.generation)
      return Response.json({
        generation: bindings.get(body['installationId'] as string)?.record.generation ?? 0,
      });
    if (path === controllerPaths.observe) {
      const view = observe(body as Destination & { attemptId: string }, credential);
      return view ? Response.json(view) : new Response(null, { status: 404 });
    }
    if (path === controllerPaths.position) {
      const judged = position(WorkerPositionRequestSchema.parse(body), credential);
      return judged ? Response.json(judged) : new Response(null, { status: 404 });
    }
    if (path === controllerPaths.command) {
      const value = body['command'] as WorkerPairingCommand;
      commands.push(value);
      await holds.get(value.kind)?.();
      return Response.json(await command(value, credential, request.headers.get(ownerCodeHeader)));
    }
    return new Response(null, { status: 404 });
  }

  return {
    handle,
    bindings,
    positions,
    codes,
    commands,
    requests,
    identity,
    /** Parks every command of this kind until released. */
    hold(kind: WorkerPairingCommand['kind']) {
      const gate = barrier();
      holds.set(kind, gate.pause);
      return gate;
    },
    /** A one-use code the owner was given, good for five minutes. */
    issue(kind: CodeKind, value = `${kind}-code-${crypto.randomUUID()}`): string {
      codes.set(value, { kind, expiresAt: clock() + 300_000, used: false });
      return value;
    },
    /** Starts with a pairing an earlier controller confirmed, as a stored home holds it. */
    adopt({ enrollment, secret }: { enrollment: EnrollmentRecord; secret: string }): void {
      const { installationId, generation, controlPlane, binding } = enrollment;
      if (binding.state !== 'active') throw new Error(binding.state);
      const { attemptId, principalId, keyId } = binding;
      const record: WorkerPairingRecord = {
        version: 1,
        ...controlPlane,
        installationId,
        generation,
        attemptId,
        ownerId: principalId,
        keyId,
        state: 'active',
      };
      bindings.set(installationId, { revision: 1, record });
      keys.set(keyId, secret);
    },
    /** The owner revokes on the controller, outside this installation. */
    async ownerRevokes(installationId: string): Promise<void> {
      const { record } = bindings.get(installationId)!;
      const destination = { scopeId: record.scopeId, installationId, origin: record.origin };
      await applyWorkerPairing(
        pairings,
        { ...destination, version: 1, kind: 'revoke', generation: record.generation },
        ownerAuthority(destination),
        clock(),
      );
    },
  };
}
