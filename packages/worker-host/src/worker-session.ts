import { judgeActive, observeAttempt } from './controller-port.ts';
import type { EnrollmentRecord } from './enrollment-record.ts';
import type { EnrollmentStore, LoadedEnrollment } from './enrollment-store.ts';
import type { WorkerController, WorkerHostAuthority, WorkerHostSession } from './types.ts';

type Closed = Extract<WorkerHostAuthority, { ok: false }>;

const open = { ok: true } as const;

export function closedAuthority(outcome: Closed['outcome'], reason: Closed['reason']): Closed {
  return { ok: false, outcome, reason };
}

/** The controller could not be asked, or has not answered within the window. */
const notHeard = closedAuthority('offline', 'heartbeat_stale');

type ActiveBinding = Extract<EnrollmentRecord['binding'], { state: 'active' }>;

/** The record a session was admitted against. */
export type AdmittedRecord = EnrollmentRecord & { binding: ActiveBinding };

/** Why the stored record no longer admits this session, if it does not. */
export function replaced(loaded: LoadedEnrollment, admitted: AdmittedRecord): Closed | undefined {
  const binding = loaded.record?.binding;
  if (binding?.state !== 'active') return closedAuthority('revoked', 'grant_revoked');
  // A new principal only ever arrives with a new attempt.
  if (
    binding.attemptId !== admitted.binding.attemptId ||
    loaded.record?.generation !== admitted.generation
  ) {
    return closedAuthority('changed', 'generation_changed');
  }
  if (loaded.record.session !== admitted.session) {
    return closedAuthority('changed', 'generation_changed');
  }
  return undefined;
}

/** How a session closes for each controller answer that says its binding is gone. */
export const terminal = {
  revoked: closedAuthority('revoked', 'grant_revoked'),
  superseded: closedAuthority('changed', 'generation_changed'),
  principal: closedAuthority('revoked', 'grant_principal_mismatch'),
};

type Verdict = Readonly<{ closed: Closed }> | Readonly<{ grantExpiresAt: number }> | undefined;

export type SessionSource = Readonly<{
  store: EnrollmentStore;
  controller: WorkerController;
  now: () => number;
  windowMilliseconds: number;
  admitted: AdmittedRecord;
  validatedAt: number;
  grantExpiresAt: number;
  /** Persists that the controller revoked this generation. */
  recordRevocation: (loaded: LoadedEnrollment) => Promise<void>;
}>;

/** A session holds the answer of its latest revalidation. It can close and never changes binding. */
export function createSessionAuthority(source: SessionSource) {
  const { store, controller, now, admitted } = source;
  const { binding } = admitted;
  let closed: Closed | undefined;
  let reachable = true;
  let grantExpiresAt = source.grantExpiresAt;
  let validatedAt = source.validatedAt;
  let started = 0;
  let applied = 0;

  function currentAuthority(): WorkerHostAuthority {
    if (closed) return closed;
    const time = now();
    if (time >= grantExpiresAt) return closedAuthority('revoked', 'grant_revoked');
    if (!reachable || time - validatedAt >= source.windowMilliseconds) return notHeard;
    return open;
  }

  /** `undefined` means the controller could not be asked, or gave no usable answer. */
  async function judge(): Promise<Verdict> {
    const before = replaced(await store.load(), admitted);
    if (before) return { closed: before };
    const secret = await store.readSecret(binding.secretReference);
    if (secret === undefined) return undefined;
    const view = await observeAttempt(
      controller,
      { ...admitted.controlPlane, installationId: admitted.installationId },
      binding.attemptId,
      { keyId: binding.keyId, secret },
    );
    const loaded = await store.load();
    const after = replaced(loaded, admitted);
    if (after) return { closed: after };
    const judgement = judgeActive(view, {
      generation: admitted.generation,
      principalId: binding.principalId,
    });
    if (judgement.kind === 'current') return { grantExpiresAt: judgement.grantExpiresAt };
    if (judgement.kind === 'unusable') return undefined;
    if (judgement.kind === 'revoked') {
      // The host closes the session before it writes, so a failed write leaves it closed too.
      await source.recordRevocation(loaded);
    }
    return { closed: terminal[judgement.kind] };
  }

  async function revalidate(): Promise<WorkerHostAuthority> {
    if (closed) return closed;
    started += 1;
    const attempt = started;
    const startedAt = now();
    const verdict = await judge().catch(() => undefined);
    // A closing answer holds whenever it arrives. Any other one that asked before the answer
    // already applied says nothing newer.
    if (verdict && 'closed' in verdict) closed ??= verdict.closed;
    if (closed || attempt < applied) return currentAuthority();
    applied = attempt;
    if (verdict && 'grantExpiresAt' in verdict) {
      reachable = true;
      grantExpiresAt = verdict.grantExpiresAt;
      validatedAt = startedAt;
    } else {
      reachable = false;
    }
    return currentAuthority();
  }

  const session: WorkerHostSession = {
    generation: admitted.generation,
    currentAuthority,
    revalidate,
  };

  return {
    session,
    admitted,
    close(reason: Closed): void {
      closed ??= reason;
    },
  };
}
