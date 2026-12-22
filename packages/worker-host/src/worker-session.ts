import { judgeActive, observeAttempt } from './controller-port.ts';
import type { EnrollmentRecord } from './enrollment-record.ts';
import type { EnrollmentStore, LoadedEnrollment } from './enrollment-store.ts';
import type { WorkerController, WorkerHostAuthority, WorkerHostSession } from './types.ts';

type Closed = Extract<WorkerHostAuthority, { ok: false }>;

const open = { ok: true } as const;

export function closedAuthority(outcome: Closed['outcome'], reason: Closed['reason']): Closed {
  return { ok: false, outcome, reason };
}

const unreachable = closedAuthority('unavailable', 'controller_unreachable');

type ActiveBinding = Extract<EnrollmentRecord['binding'], { state: 'active' }>;

/** The record a session was admitted against. */
export type AdmittedRecord = EnrollmentRecord & { binding: ActiveBinding };

/** Why the stored record no longer admits this session, if it does not. */
function replaced(loaded: LoadedEnrollment, admitted: AdmittedRecord): Closed | undefined {
  const binding = loaded.record?.binding;
  if (binding?.state !== 'active') return closedAuthority('revoked', 'grant_revoked');
  if (binding.principalId !== admitted.binding.principalId) {
    return closedAuthority('changed', 'principal_changed');
  }
  if (
    binding.attemptId !== admitted.binding.attemptId ||
    loaded.record?.generation !== admitted.generation
  ) {
    return closedAuthority('changed', 'generation_changed');
  }
  if (loaded.record.session !== admitted.session) {
    return closedAuthority('changed', 'session_superseded');
  }
  return undefined;
}

const terminal = {
  revoked: closedAuthority('revoked', 'grant_revoked'),
  superseded: closedAuthority('changed', 'generation_changed'),
  principal: closedAuthority('changed', 'principal_changed'),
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
    if (time >= grantExpiresAt) return closedAuthority('revoked', 'grant_expired');
    if (!reachable) return unreachable;
    if (time - validatedAt >= source.windowMilliseconds) {
      return closedAuthority('unavailable', 'revalidation_stale');
    }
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
      // The session closes whether or not this write succeeds, and `open` asks again.
      await source.recordRevocation(loaded).catch(() => undefined);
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
    close(reason: Closed): void {
      closed ??= reason;
    },
  };
}
