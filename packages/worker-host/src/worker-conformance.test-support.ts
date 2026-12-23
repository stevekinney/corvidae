/**
 * The Worker conformance kit's subject over the real Worker host: `createWorkerHost` takes every
 * dispatch and drives the kit's engine, and a small control plane built on the shared contracts
 * answers pairing, registration and heartbeats. The binding port reads that control plane's
 * pairing record, so the host learns of a revocation only when it revalidates.
 */

import {
  applyWorkerHeartbeat,
  applyWorkerPairing,
  authorizeWorkerPairing,
  observeWorkerPairing,
  parseWorkerRegistrationRequest,
  planWorkerRegistration,
  selectWorkerCandidate,
  supersedeWorkerSession,
  type WorkerActivityRequest,
  type WorkerEligibilitySnapshot,
  type WorkerHeartbeatRejection,
  type WorkerHeartbeatResponse,
  type WorkerPairingRecord,
  type WorkerPairingStore,
  type WorkerRegistrationResponse,
  type WorkerSessionRecord,
} from '@lostgradient/backchannel/worker-contracts';
import type {
  WorkerConformanceEnvironment,
  WorkerConformanceSubject,
} from '@lostgradient/backchannel/worker-testing';
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { waitUntil } from '@lostgradient/testing';

import type { WorkerHostAuthority, WorkerHostSession } from './types.ts';
import { createWorkerHost } from './worker-host.ts';
import { accepted, flush, INTERVAL } from './worker-lifecycle.test-support.ts';

/**
 * When the host hears of a revocation: at the Worker's next heartbeat, or already while the revoke
 * is answered, by a whole heartbeat tick or by a revalidation of its session alone.
 */
export type Hears = 'at-a-heartbeat' | 'by-a-tick-during-revoke' | 'by-revalidating-during-revoke';

type Installation = WorkerConformanceEnvironment['installations'][number];
type Rejection = Extract<WorkerRegistrationResponse, { outcome: 'rejected' }>['code'];

function createControlPlane(environment: WorkerConformanceEnvironment) {
  const pairings = new Map<string, { revision: number; record: WorkerPairingRecord }>();
  const sessions = new Map<string, WorkerSessionRecord>();
  const live = new Map<string, string>();
  const highWater = new Map<string, number>();
  const errors: unknown[] = [];
  let registrations = 0;

  const store: WorkerPairingStore = {
    load: async ({ installationId }) => {
      const found = pairings.get(installationId);
      return found && { revision: String(found.revision), record: found.record };
    },
    commit: async ({ installationId }, expected, record) => {
      await environment.beforePairingCommit();
      const found = pairings.get(installationId);
      if ((found && String(found.revision)) !== expected) return false;
      pairings.set(installationId, { revision: (found?.revision ?? 0) + 1, record });
      return true;
    },
  };

  const recordOf = (installationId: string) => sessions.get(live.get(installationId) ?? '');
  const active = (installationId: string) =>
    pairings.get(installationId)?.record.state === 'active';

  const pair: WorkerConformanceSubject['pair'] = async (command, caller) => {
    const result = await applyWorkerPairing(store, command, caller.authority, environment.now());
    if (!result.ok) errors.push(`pairing refused: ${result.code}`);
    return result;
  };

  const observePairing: WorkerConformanceSubject['observePairing'] = async ({ authority }) => {
    const record = pairings.get(authority.installationId)?.record;
    return record && observeWorkerPairing(record, authority);
  };

  function rejectRegistration(code: Rejection): WorkerRegistrationResponse {
    errors.push(`registration refused: ${code}`);
    return { version: 1, kind: 'worker-registration-response', outcome: 'rejected', code };
  }

  const register: WorkerConformanceSubject['register'] = async (request, { authority }) => {
    const parsed = parseWorkerRegistrationRequest(request);
    if (!parsed.ok) return rejectRegistration('invalid_registration');
    const value = parsed.value;
    const { installationId } = authority;
    const record = pairings.get(installationId)?.record;
    const installation = environment.installations.find(
      (entry) => entry.installationId === installationId,
    );
    if (
      !record ||
      !installation ||
      installation.bindingId !== value.bindingId ||
      value.installationId !== installationId ||
      !authorizeWorkerPairing(record, authority, record.generation)
    ) {
      return rejectRegistration('binding_not_permitted');
    }
    const current = recordOf(installationId);
    const plan = planWorkerRegistration({
      request: value,
      ...(current ? { current } : {}),
      highWaterGeneration: highWater.get(installationId) ?? 0,
    });
    const resumed = plan.resumed && current !== undefined;
    if (current && !resumed) {
      sessions.set(current.registrationId, supersedeWorkerSession(current));
    }
    registrations += 1;
    const session = sessionOf(value, installation, {
      registrationId: resumed ? current.registrationId : `registration-${registrations}`,
      generation: plan.generation,
      lastSequence: resumed ? current.lastSequence : 0,
    });
    sessions.set(session.registrationId, session);
    live.set(installationId, session.registrationId);
    highWater.set(installationId, plan.generation);
    return {
      version: 1,
      kind: 'worker-registration-response',
      outcome: 'accepted',
      registrationId: session.registrationId,
      scope: session.scope,
      generation: session.generation,
      ...(plan.supersedesGeneration === undefined
        ? {}
        : { supersedesGeneration: plan.supersedesGeneration }),
      acceptedActivities: session.accepted.activities,
      concurrency: session.accepted.concurrency,
      verifiedConnections: [],
      capabilityGrants: [],
      heartbeat: session.heartbeat,
      registeredAt: session.registeredAt,
    };
  };

  function sessionOf(
    value: Parameters<WorkerConformanceSubject['register']>[0],
    installation: Installation,
    assigned: Pick<WorkerSessionRecord, 'registrationId' | 'generation' | 'lastSequence'>,
  ): WorkerSessionRecord {
    const { version: _version, kind: _kind, installationId, bindingId, ...rest } = value;
    const { workerId, resumeGeneration: _resume, ...claims } = rest;
    const now = environment.now();
    return {
      version: 1,
      kind: 'worker-session-record',
      scope: installation.scopeId,
      installationId,
      bindingId,
      workerId,
      ...assigned,
      lifecycle: 'active',
      registeredAt: now,
      lastSeenAt: now,
      heartbeat: environment.heartbeatPolicy,
      grants: [],
      accepted: { activities: claims.activities, concurrency: 4, verifiedConnections: [] },
      claims,
    };
  }

  function rejectHeartbeat(code: WorkerHeartbeatRejection): WorkerHeartbeatResponse {
    errors.push(`heartbeat refused: ${code}`);
    return { version: 1, kind: 'worker-heartbeat-response', outcome: 'rejected', code };
  }

  const heartbeat: WorkerConformanceSubject['heartbeat'] = async (report, { authority }) => {
    const record = sessions.get(report.registrationId);
    if (!record || record.installationId !== authority.installationId) {
      return rejectHeartbeat('wrong_registration');
    }
    if (!active(record.installationId)) return rejectHeartbeat('not_active');
    const applied = applyWorkerHeartbeat(record, report, environment.now());
    if (!applied.ok) return rejectHeartbeat(applied.code);
    sessions.set(record.registrationId, applied.record);
    const { lastSeenAt } = applied.record;
    return {
      version: 1,
      kind: 'worker-heartbeat-response',
      outcome: 'accepted',
      sequence: report.sequence,
      lastSeenAt,
    };
  };

  function select(request: WorkerActivityRequest) {
    const record = recordOf(request.installationId);
    const installation = environment.installations.find(
      (entry) => entry.installationId === request.installationId,
    );
    const snapshot: WorkerEligibilitySnapshot = {
      grant: {
        principal: installation?.ownerId ?? '',
        scope: installation?.scopeId ?? '',
        revoked: !active(request.installationId),
        activities: ['sendEmail'],
        capabilities: [],
        connections: [],
        billingIntents: [],
      },
      connections: [],
      candidates: record ? [{ record, localPermission: 'enabled', inFlight: 0 }] : [],
      now: environment.now(),
    };
    const selection = selectWorkerCandidate(request, snapshot);
    if (!selection.ok) errors.push(`dispatch refused: ${selection.reason}`);
    return selection;
  }

  const summaries = () =>
    [...pairings].map(([installationId, { record }]) => ({
      installationId,
      state: record.state,
    }));

  return { pair, observePairing, register, heartbeat, select, active, errors, summaries };
}

/** One installation's host, registered with what the control plane answered. */
async function createRegisteredHost(
  environment: WorkerConformanceEnvironment,
  installation: Installation,
  registration: Readonly<{
    request: Parameters<WorkerConformanceSubject['register']>[0];
    response: WorkerRegistrationResponse;
  }>,
  active: () => boolean,
) {
  const runtime = createManualRuntimeServices();
  const { installationId, ownerId } = installation;
  let authority: WorkerHostAuthority = { ok: true };
  const session: WorkerHostSession = {
    generation: 1,
    currentAuthority: () => authority,
    revalidate: async () => {
      if (!active()) authority = { ok: false, outcome: 'revoked', reason: 'grant_revoked' };
      return authority;
    },
  };
  const adapter = environment.adapterFor(installationId);
  const host = createWorkerHost(
    { slots: 2, activities: ['sendEmail'] },
    {
      binding: {
        open: async () => ({ ok: true, session }),
        status: async () => ({
          ok: true,
          state: 'active',
          installationId,
          principalId: ownerId,
          generation: 1,
          pendingSecretDeletions: 0,
        }),
      },
      adapter: {
        ...adapter,
        advertise: async () => {
          const { resumeGeneration: _resume, ...claim } = registration.request;
          return claim;
        },
      },
      // The host's own reports stay here, so they never move the sequence the kit drives.
      link: {
        connect: async () => ({
          register: async () => registration.response,
          heartbeat: async (report) => accepted(report),
          close: () => undefined,
        }),
      },
      timers: runtime.timers,
    },
  );
  host.start();
  await waitUntil(() => host.status().state === 'admitting', { message: 'the host to admit' });
  await flush();
  return {
    host,
    session,
    /** Fires the host's next heartbeat tick. */
    async tick(): Promise<void> {
      await runtime.advance(INTERVAL);
      await flush();
    },
  };
}

type RegisteredHost = Awaited<ReturnType<typeof createRegisteredHost>>;

export function createWorkerHostSubject(
  environment: WorkerConformanceEnvironment,
  hears: Hears,
): WorkerConformanceSubject {
  const controlPlane = createControlPlane(environment);
  const hosts = new Map<string, RegisteredHost>();
  const traces: unknown[] = [];

  return {
    pair: async (command, caller) => {
      const result = await controlPlane.pair(command, caller);
      const registered = hosts.get(command.installationId);
      if (result.ok && command.kind === 'revoke' && registered) {
        if (hears === 'by-a-tick-during-revoke') await registered.tick();
        if (hears === 'by-revalidating-during-revoke') await registered.session.revalidate();
      }
      return result;
    },
    observePairing: controlPlane.observePairing,
    register: async (request, caller) => {
      const response = await controlPlane.register(request, caller);
      if (response.outcome !== 'accepted') return response;
      const { installationId } = caller.authority;
      hosts.get(installationId)?.host.stop();
      const installation = environment.installations.find(
        (entry) => entry.installationId === installationId,
      )!;
      hosts.set(
        installationId,
        await createRegisteredHost(environment, installation, { request, response }, () =>
          controlPlane.active(installationId),
        ),
      );
      return response;
    },
    heartbeat: async (report, caller) => {
      const response = await controlPlane.heartbeat(report, caller);
      await hosts.get(caller.authority.installationId)?.tick();
      return response;
    },
    disconnect: async () => undefined,
    dispatch: async (request, attempt) => {
      traces.push(`dispatch ${request.operationId}`);
      const selection = controlPlane.select(request);
      if (!selection.ok) {
        return { dispatched: false, outcome: selection.outcome, reason: selection.reason };
      }
      const delivery = await hosts.get(request.installationId)!.host.deliver(request, attempt);
      if (delivery.outcome === 'refused') {
        controlPlane.errors.push(`delivery refused: ${delivery.refusal.reason}`);
        return { dispatched: false, ...delivery.refusal };
      }
      if (delivery.outcome === 'failed') {
        controlPlane.errors.push('the engine reported a failed attempt');
      }
      return { dispatched: true };
    },
    publicRecord: async () => ({
      summaries: controlPlane.summaries(),
      errors: controlPlane.errors,
      traces,
    }),
    dispose: async () => {
      for (const { host } of hosts.values()) host.stop();
    },
  };
}
