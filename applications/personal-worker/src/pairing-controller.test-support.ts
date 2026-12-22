/**
 * A throwaway controller for the Worker pairing contract: `applyWorkerPairing` and
 * `observeWorkerPairing` behind the HTTP paths the Worker command calls, with one-use codes. It
 * decides transitions only through the shared contract.
 */
import {
  applyWorkerPairing,
  observeWorkerPairing,
  type WorkerPairingAuthority,
  type WorkerPairingCommand,
  type WorkerPairingRecord,
  type WorkerPairingStore,
} from '@lostgradient/backchannel/worker-contracts';
import type { WorkerCredential } from '@lostgradient/worker-host';

import {
  controllerPaths,
  keyIdentifierHeader,
  ownerCodeHeader,
  type ControllerRefusal,
} from './controller-client.ts';

export const scopeId = '10000000-0000-4000-8000-000000000001';
export const ownerId = '10000000-0000-4000-8000-000000000002';

/** A pause that a test releases. `entered` settles when a request reaches it. */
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

type Destination = { origin: string; scopeId: string; installationId: string };
type CodeKind = 'pair' | 'revoke';
type Code = { kind: CodeKind; expiresAt: number; used: boolean };

export function createPairingController(clock: () => number = Date.now) {
  const bindings = new Map<string, { revision: number; record: WorkerPairingRecord }>();
  const keys = new Map<string, string>();
  const codes = new Map<string, Code>();
  const commands: WorkerPairingCommand[] = [];
  /** Everything each request carried, for scans. */
  const requests: { path: string; headers: Record<string, string>; body: string }[] = [];
  const holds = new Map<WorkerPairingCommand['kind'], () => Promise<void>>();
  const seen = { secrets: new Set<string>() };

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

  async function confirm(command: WorkerPairingCommand & { kind: 'start' }): Promise<void> {
    const { record } = bindings.get(command.installationId)!;
    const { scopeId: scope, installationId, origin } = command;
    const destination = { scopeId: scope, installationId, origin };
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
    const { scopeId: scope, installationId, origin } = value;
    const destination = { scopeId: scope, installationId, origin };
    let authority: WorkerPairingAuthority;
    if (value.kind === 'revoke') {
      const problem = codeProblem(code, 'revoke');
      if (problem) return { ok: false, reason: problem };
      authority = ownerAuthority(destination);
    } else {
      if (value.kind === 'start') {
        const problem = codeProblem(code, 'pair');
        if (problem) return { ok: false, reason: problem };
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
    const result = await applyWorkerPairing(pairings, value, authority, clock());
    if (!result.ok)
      return {
        ok: false,
        reason:
          value.kind === 'start' && result.code === 'state' ? 'attempt_in_progress' : 'refused',
      };
    if (value.kind === 'start' || value.kind === 'revoke') codes.get(code!)!.used = true;
    if (value.kind === 'start') {
      keys.set(credential!.keyId, credential!.secret);
      await confirm(value);
    }
    return { ok: true };
  }

  function observe(
    query: Destination & { attemptId: string },
    credential: WorkerCredential | undefined,
  ) {
    const record = bindings.get(query.installationId)?.record;
    if (!record || !proves(credential)) return undefined;
    const { attemptId, ...destination } = query;
    const status = observeWorkerPairing(record, {
      ...destination,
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

  async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const text = await request.text();
    requests.push({ path, headers: Object.fromEntries(request.headers), body: text });
    const body = JSON.parse(text) as Record<string, unknown>;
    const secret = request.headers.get('authorization')?.replace(/^Bearer /, '');
    const keyId = request.headers.get(keyIdentifierHeader);
    if (secret !== undefined) seen.secrets.add(secret);
    const credential = secret !== undefined && keyId !== null ? { keyId, secret } : undefined;

    if (path === controllerPaths.generation)
      return Response.json({
        generation: bindings.get(body['installationId'] as string)?.record.generation ?? 0,
      });
    if (path === controllerPaths.observe) {
      const view = observe(body as Destination & { attemptId: string }, credential);
      return view ? Response.json(view) : new Response(null, { status: 404 });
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
    codes,
    commands,
    requests,
    seen,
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

export type PairingController = ReturnType<typeof createPairingController>;
