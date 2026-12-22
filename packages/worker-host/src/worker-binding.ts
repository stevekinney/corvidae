import {
  parseWorkerPairingCommand,
  WORKER_CONTRACT_VERSION,
} from '@lostgradient/backchannel/worker-contracts';
import { z } from 'zod';

import { judgeActive, observeAttempt, sendCommand } from './controller-port.ts';
import { ownData, type EnrollmentBinding, type EnrollmentRecord } from './enrollment-record.ts';
import {
  createEnrollmentStore,
  port,
  Refusal,
  type EnrollmentContents,
  type LoadedEnrollment,
} from './enrollment-store.ts';
import type {
  WorkerBindingConfiguration,
  WorkerBindingPorts,
  WorkerBindingRefusal,
  WorkerBindingStatus,
  WorkerBindingSuccess,
  WorkerControllerView,
  WorkerCredential,
  WorkerDestination,
  WorkerEnrollmentConfirmation,
  WorkerHostSession,
  WorkerUnpairResult,
} from './types.ts';
import { closedAuthority, createSessionAuthority, type AdmittedRecord } from './worker-session.ts';

const DEFAULT_REVALIDATION_WINDOW = 60_000;
const version = WORKER_CONTRACT_VERSION;

type BindingIn<State extends EnrollmentBinding['state']> = Extract<
  EnrollmentBinding,
  { state: State }
>;
type RecordIn<State extends EnrollmentBinding['state']> = EnrollmentRecord & {
  binding: BindingIn<State>;
};
type Loaded<State extends EnrollmentBinding['state']> = Readonly<{
  bytes: Uint8Array;
  record: RecordIn<State>;
}>;
type Attempting = 'pairing' | 'confirmed';
type Confirm = (request: WorkerEnrollmentConfirmation) => Promise<boolean>;

const credentialSchema = z.strictObject({ keyId: z.uuid(), secret: z.string().min(1) });
const generationSchema = z.int().min(0).max(2_147_483_647);

function holds<State extends EnrollmentBinding['state']>(
  loaded: LoadedEnrollment,
  ...states: State[]
): loaded is Loaded<State> {
  return loaded.record !== undefined && (states as string[]).includes(loaded.record.binding.state);
}

/** The origin and scope are validated by the pairing contract itself, on a command that uses them. */
function readConfiguration(input: WorkerBindingConfiguration) {
  const { origin, scopeId, revalidationWindowMilliseconds = DEFAULT_REVALIDATION_WINDOW } = input;
  const probe = parseWorkerPairingCommand({
    version,
    kind: 'start',
    origin,
    scopeId,
    installationId: scopeId,
    attemptId: scopeId,
    previousGeneration: 0,
  });
  if (!probe.ok || !(revalidationWindowMilliseconds > 0)) {
    throw new TypeError('The Worker host configuration is invalid.');
  }
  return { origin, scopeId, windowMilliseconds: revalidationWindowMilliseconds };
}

/** Turns a refusal into its result. Anything else is a defect and is thrown. */
async function answer<Value>(work: () => Promise<Value>): Promise<Value | WorkerBindingRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code };
    throw error;
  }
}

/**
 * The host side of one personal Worker installation. It binds one installation to one control plane,
 * records every step with a conditional write before acting on it, and admits work only from a
 * session the controller and the stored record both still allow.
 */
export function createWorkerBinding(
  configuration: WorkerBindingConfiguration,
  ports: WorkerBindingPorts,
) {
  const config = readConfiguration(configuration);
  const { controller, now } = ports;
  const createCredential = ports.createCredential.bind(ports);
  const randomId = ports.randomId ?? (() => crypto.randomUUID());
  const store = createEnrollmentStore(ports.storage, ports.secrets);
  let live: ReturnType<typeof createSessionAuthority> | undefined;
  /** Grows when this instance starts replacing the binding, so an admission in flight is refused. */
  let replacements = 0;

  function closeSession(reason: Parameters<NonNullable<typeof live>['close']>[0]): void {
    replacements += 1;
    live?.close(reason);
    live = undefined;
  }

  const configured = { origin: config.origin, scopeId: config.scopeId };

  function sameControlPlane({ controlPlane }: EnrollmentRecord): boolean {
    return controlPlane.origin === config.origin && controlPlane.scopeId === config.scopeId;
  }

  function destinationOf(record: EnrollmentRecord): WorkerDestination {
    return {
      origin: config.origin,
      scopeId: config.scopeId,
      installationId: record.installationId,
    };
  }

  async function newCredential(): Promise<WorkerCredential> {
    const made = await port('secret_unavailable', () => createCredential());
    const parsed = credentialSchema.safeParse(ownData(made));
    if (!parsed.success) throw new Refusal('secret_unavailable');
    return parsed.data;
  }

  /**
   * Writes the secret the record already names, then writes the record again. The second write
   * fails if anyone replaced the record meanwhile, and the secret is then deleted.
   */
  async function storeSecret(
    intent: LoadedEnrollment & { record: EnrollmentRecord },
    reference: string,
    secret: string,
  ) {
    await store.putSecret(reference, secret);
    try {
      return await store.write(intent, intent.record);
    } catch (error) {
      if (error instanceof Refusal && error.code === 'conflict') await abandonSecret(reference);
      throw error;
    }
  }

  /** Deletes a secret that lost its place. A failed delete stays named in the current record. */
  async function abandonSecret(reference: string): Promise<void> {
    const failed = await store.deleteSecrets([reference]);
    if (failed.length === 0) return;
    const latest = await store.load();
    if (!latest.record || latest.record.discard.includes(reference)) return;
    await store.write(latest, {
      ...latest.record,
      discard: [...latest.record.discard, reference],
    });
  }

  /** Records that an attempt is over, then deletes its secret. */
  async function abandonAttempt(loaded: Loaded<Attempting>): Promise<LoadedEnrollment> {
    const { secretReference } = loaded.record.binding;
    const written = await store.write(loaded, {
      ...loaded.record,
      discard: [...loaded.record.discard, secretReference],
      binding: { state: 'unpaired' },
    });
    await store.deleteSecrets([secretReference]);
    return written;
  }

  async function recordRevocation(loaded: LoadedEnrollment): Promise<void> {
    if (!holds(loaded, 'active')) return;
    const { binding } = loaded.record;
    const references = [binding.secretReference, binding.staged?.secretReference].filter(
      (reference) => reference !== undefined,
    );
    await store.write(loaded, {
      ...loaded.record,
      discard: [...loaded.record.discard, ...references],
      binding: {
        state: 'revoked',
        attemptId: binding.attemptId,
        principalId: binding.principalId,
      },
    });
    await store.deleteSecrets(references);
  }

  function success(
    loaded: LoadedEnrollment & { record: EnrollmentRecord },
    secrets: WorkerBindingSuccess['secrets'] = 'removed',
  ): WorkerBindingSuccess {
    return { ok: true, generation: loaded.record.generation, secrets };
  }

  /** Records the intent to pair, then stores the new machine secret. */
  async function beginAttempt(loaded: LoadedEnrollment) {
    const installationId = loaded.record?.installationId ?? randomId();
    // Generations belong to one control plane. A replacement starts from what it reports.
    const known = loaded.record && sameControlPlane(loaded.record) ? loaded.record.generation : 0;
    const destination = { ...configured, installationId };
    const reported = generationSchema.safeParse(
      await port('controller_unavailable', () => controller.readGeneration(destination)),
    );
    if (!reported.success) throw new Refusal('controller_refused');
    if (reported.data < known) throw new Refusal('stale_generation');
    const credential = await newCredential();
    const secretReference = `worker-host/${randomId()}`;
    const intent = await store.write(loaded, {
      installationId,
      controlPlane: configured,
      generation: known,
      session: loaded.record?.session ?? 0,
      discard: loaded.record?.discard ?? [],
      binding: {
        state: 'pairing',
        attemptId: randomId(),
        previousGeneration: reported.data,
        keyId: credential.keyId,
        secretReference,
      },
    });
    const stored = await storeSecret(intent, secretReference, credential.secret);
    return { loaded: stored as Loaded<Attempting>, credential };
  }

  /** The controller's answer about this attempt, starting it if the controller has none. */
  async function startAttempt(
    loaded: Loaded<Attempting>,
    credential: WorkerCredential,
  ): Promise<WorkerControllerView> {
    const { binding } = loaded.record;
    const destination = destinationOf(loaded.record);
    const observe = () => observeAttempt(controller, destination, binding.attemptId, credential);
    const known = await observe();
    if (known) return known;
    if (binding.state === 'pairing') {
      const accepted = await sendCommand(
        controller,
        {
          ...destination,
          version,
          kind: 'start',
          attemptId: binding.attemptId,
          previousGeneration: binding.previousGeneration,
        },
        { credential },
      );
      const started = await observe();
      if (started) return started;
      if (accepted) throw new Refusal('controller_unavailable');
    }
    await abandonAttempt(loaded);
    throw new Refusal('controller_refused');
  }

  /** Refuses an attempt the controller ended, and returns the live one. */
  async function liveAttempt(loaded: Loaded<Attempting>, view: WorkerControllerView) {
    const answered = view.status;
    if (answered.generation !== loaded.record.binding.previousGeneration + 1) {
      throw new Refusal('controller_refused');
    }
    if (answered.state === 'revoked') {
      await abandonAttempt(loaded);
      throw new Refusal('revoked');
    }
    if (answered.state !== 'active' && now() >= answered.expiresAt) {
      await abandonAttempt(loaded);
      throw new Refusal('expired');
    }
    return view;
  }

  /** Asks the operator once, and records the approved principal before anything is claimed. */
  async function approve(
    loaded: Loaded<Attempting>,
    principalId: string,
    confirm: Confirm,
  ): Promise<Loaded<'confirmed'>> {
    if (holds(loaded, 'confirmed')) {
      if (loaded.record.binding.principalId !== principalId) {
        throw new Refusal('principal_changed');
      }
      return loaded;
    }
    const { binding, installationId } = loaded.record;
    const approved: unknown = await port('confirmation_unavailable', () =>
      confirm({
        origin: config.origin,
        scopeId: config.scopeId,
        installationId,
        principalId,
        attemptId: binding.attemptId,
        generation: binding.previousGeneration + 1,
      }),
    );
    if (approved !== true) {
      await abandonAttempt(loaded);
      throw new Refusal('confirmation_declined');
    }
    const written = await store.write(loaded, {
      ...loaded.record,
      binding: { ...binding, state: 'confirmed', principalId },
    });
    return written as Loaded<'confirmed'>;
  }

  /**
   * Claims a confirmed attempt and returns the controller's answer afterwards. The answer decides:
   * a controller that already applied an earlier claim refuses this one and reports `active`.
   */
  async function claimAttempt(
    loaded: Loaded<'confirmed'>,
    credential: WorkerCredential,
  ): Promise<WorkerControllerView> {
    const { binding } = loaded.record;
    const destination = destinationOf(loaded.record);
    await sendCommand(
      controller,
      {
        ...destination,
        version,
        kind: 'claim',
        attemptId: binding.attemptId,
        generation: binding.previousGeneration + 1,
      },
      { credential },
    );
    const claimed = await startAttempt(loaded, credential);
    return liveAttempt(loaded, claimed);
  }

  async function advance(
    attempt: Loaded<Attempting>,
    credential: WorkerCredential,
    confirm: Confirm,
  ): Promise<WorkerBindingSuccess> {
    const view = await liveAttempt(attempt, await startAttempt(attempt, credential));
    if (view.status.state === 'pending') throw new Refusal('awaiting_confirmation');
    if (view.principalId === undefined) throw new Refusal('controller_refused');
    const approved = await approve(attempt, view.principalId, confirm);
    const claimed = await claimAttempt(approved, credential);
    const { previousGeneration, state: _state, ...binding } = approved.record.binding;
    if (claimed.status.state !== 'active') throw new Refusal('controller_refused');
    if (claimed.principalId !== binding.principalId) throw new Refusal('principal_changed');
    const promoted = await store.write(approved, {
      ...approved.record,
      generation: previousGeneration + 1,
      binding: { ...binding, state: 'active' },
    });
    return success(promoted);
  }

  /** Enrolls, or resumes an interrupted enrollment. Safe to call again after any failure. */
  function enroll(input: { confirm: Confirm }) {
    const { confirm } = input;
    return answer(async () => {
      let loaded = await store.sweep(await store.load());
      const binding = loaded.record?.binding;
      if (binding && binding.state !== 'unpaired') {
        if (!sameControlPlane(loaded.record!)) throw new Refusal('bound_elsewhere');
        if (binding.state === 'active') throw new Refusal('already_bound');
        if (binding.state === 'revoked' || binding.state === 'unpairing') {
          throw new Refusal('unpair_required');
        }
      }
      if (holds(loaded, 'pairing', 'confirmed')) {
        const { keyId, secretReference } = loaded.record.binding;
        const secret = await store.readSecret(secretReference);
        if (secret !== undefined) return advance(loaded, { keyId, secret }, confirm);
        // The secret was never written, so nothing was sent for this attempt.
        loaded = await abandonAttempt(loaded);
      }
      const begun = await beginAttempt(loaded);
      return advance(begun.loaded, begun.credential, confirm);
    });
  }

  /** The active binding for this control plane, or the refusal that says why there is none. */
  function requireActive(loaded: LoadedEnrollment): Loaded<'active'> {
    const binding = loaded.record?.binding;
    if (binding && binding.state !== 'unpaired' && !sameControlPlane(loaded.record)) {
      throw new Refusal('bound_elsewhere');
    }
    if (binding?.state === 'revoked') throw new Refusal('revoked');
    if (binding?.state === 'unpairing') throw new Refusal('unpair_required');
    if (!holds(loaded, 'active')) throw new Refusal('not_bound');
    return loaded;
  }

  /** The controller's answer for a rotation's new key, if the controller has applied it. */
  async function observeRotation(
    loaded: Loaded<'active'>,
    replacement: WorkerCredential,
  ): Promise<boolean> {
    const { binding } = loaded.record;
    const view = await observeAttempt(
      controller,
      destinationOf(loaded.record),
      binding.attemptId,
      replacement,
    );
    return (
      judgeActive(view, {
        generation: loaded.record.generation + 1,
        principalId: binding.principalId,
      }).kind === 'current'
    );
  }

  /** Makes the staged key current. The old secret is deleted only after that write. */
  async function promoteRotation(loaded: Loaded<'active'>) {
    const { staged, secretReference, ...binding } = loaded.record.binding;
    const written = await store.write(loaded, {
      ...loaded.record,
      generation: loaded.record.generation + 1,
      discard: [...loaded.record.discard, secretReference],
      binding: { ...binding, ...staged! },
    });
    const failed = await store.deleteSecrets([secretReference]);
    return { loaded: written as Loaded<'active'>, failed };
  }

  /** The staged replacement key of an interrupted rotation, or a new one recorded before use. */
  async function stageReplacement(loaded: Loaded<'active'>) {
    let current = loaded;
    const { staged } = current.record.binding;
    if (staged) {
      const secret = await store.readSecret(staged.secretReference);
      if (secret !== undefined) {
        return { loaded: current, replacement: { keyId: staged.keyId, secret } };
      }
      const { staged: _staged, ...binding } = current.record.binding;
      current = (await store.write(current, {
        ...current.record,
        discard: [...current.record.discard, staged.secretReference],
        binding,
      })) as Loaded<'active'>;
    }
    const replacement = await newCredential();
    const secretReference = `worker-host/${randomId()}`;
    const intent = await store.write(current, {
      ...current.record,
      binding: {
        ...current.record.binding,
        staged: { keyId: replacement.keyId, secretReference },
      },
    });
    const stored = await storeSecret(intent, secretReference, replacement.secret);
    return { loaded: stored as Loaded<'active'>, replacement };
  }

  /** Replaces the machine key. A retry sends the same replacement key again. */
  function rotate() {
    closeSession(closedAuthority('changed', 'generation_changed'));
    return answer(async () => {
      const active = requireActive(await store.sweep(await store.load()));
      const { binding } = active.record;
      const secret = await store.readSecret(binding.secretReference);
      if (secret === undefined) throw new Refusal('secret_unavailable');
      const credential = { keyId: binding.keyId, secret };
      const { loaded, replacement } = await stageReplacement(active);
      const destination = destinationOf(loaded.record);
      // A controller that already applied an earlier send refuses this one; its answer decides.
      await sendCommand(
        controller,
        { ...destination, version, kind: 'rotate', generation: loaded.record.generation },
        { credential, replacement },
      );
      if (!(await observeRotation(loaded, replacement))) {
        const view = await observeAttempt(controller, destination, binding.attemptId, credential);
        if (view?.status.state !== 'revoked') throw new Refusal('controller_refused');
        await recordRevocation(loaded);
        throw new Refusal('revoked');
      }
      const promoted = await promoteRotation(loaded);
      return success(promoted.loaded, promoted.failed.length > 0 ? 'retained' : 'removed');
    });
  }

  /** Whether the controller's answer for any held key says this attempt is revoked. */
  async function reportsRevoked(
    destination: WorkerDestination,
    attemptId: string,
    credential: WorkerCredential,
  ): Promise<boolean> {
    const view = await observeAttempt(controller, destination, attemptId, credential).catch(
      () => undefined,
    );
    return view?.status.state === 'revoked';
  }

  async function revokeGeneration(
    destination: WorkerDestination,
    generation: number,
    credential: WorkerCredential | undefined,
  ): Promise<boolean> {
    return sendCommand(
      controller,
      { ...destination, version, kind: 'revoke', generation },
      credential ? { credential } : {},
    ).catch(() => false);
  }

  /**
   * Asks the controller to revoke. Returns the revoked generation only when the controller accepted
   * or reported it. A rotation of this host's own may have advanced the generation by one.
   */
  async function revokeRemotely(record: RecordIn<'unpairing'>): Promise<number | undefined> {
    const { binding } = record;
    const destination = destinationOf(record);
    const held = async (handle: { keyId: string; secretReference: string } | undefined) => {
      if (!handle) return undefined;
      const secret = await store.readSecret(handle.secretReference).catch(() => undefined);
      return secret === undefined ? undefined : { keyId: handle.keyId, secret };
    };
    const current = await held(binding);
    const replacement = await held(binding.staged);
    const generation = binding.revokeGeneration;
    if (await revokeGeneration(destination, generation, current)) return generation;
    if (current && (await reportsRevoked(destination, binding.attemptId, current))) {
      return generation;
    }
    if (!replacement) return undefined;
    if (await revokeGeneration(destination, generation + 1, replacement)) return generation + 1;
    return (await reportsRevoked(destination, binding.attemptId, replacement))
      ? generation + 1
      : undefined;
  }

  /** Records that the binding is being removed, which closes admission for every instance. */
  async function markUnpairing(loaded: Loaded<'pairing' | 'confirmed' | 'active' | 'unpairing'>) {
    const { binding } = loaded.record;
    if (binding.state === 'unpairing') return loaded as Loaded<'unpairing'>;
    const written = await store.write(loaded, {
      ...loaded.record,
      binding: {
        state: 'unpairing',
        attemptId: binding.attemptId,
        keyId: binding.keyId,
        secretReference: binding.secretReference,
        revokeGeneration:
          binding.state === 'active' ? loaded.record.generation : binding.previousGeneration + 1,
        ...(binding.state === 'active' && binding.staged ? { staged: binding.staged } : {}),
      },
    });
    return written as Loaded<'unpairing'>;
  }

  function cleared(record: EnrollmentRecord, discard: string[]): EnrollmentContents {
    return { ...record, discard, binding: { state: 'unpaired' } };
  }

  /**
   * Removes the local binding. Local secrets are deleted even when the controller cannot be
   * reached, and the result says whether revocation there was confirmed.
   */
  function unpair(): Promise<WorkerUnpairResult> {
    closeSession(closedAuthority('revoked', 'grant_revoked'));
    return answer<WorkerUnpairResult>(async () => {
      const loaded = await store.sweep(await store.load());
      const leftover = (loaded.record?.discard.length ?? 0) > 0;
      if (holds(loaded, 'revoked')) {
        await store.write(loaded, cleared(loaded.record, loaded.record.discard));
        return {
          ok: true,
          local: 'removed',
          remoteRevocation: 'confirmed',
          secrets: leftover ? 'retained' : 'removed',
        };
      }
      if (!holds(loaded, 'pairing', 'confirmed', 'active', 'unpairing')) {
        return {
          ok: true,
          local: 'not_bound',
          remoteRevocation: 'not_applicable',
          secrets: leftover ? 'retained' : 'removed',
        };
      }
      const marked = await markUnpairing(loaded);
      const { binding } = marked.record;
      // A secret of one control plane is never sent to another.
      const revoked = sameControlPlane(marked.record)
        ? await revokeRemotely(marked.record)
        : undefined;
      const references = [binding.secretReference, binding.staged?.secretReference].filter(
        (reference) => reference !== undefined,
      );
      const failed = await store.deleteSecrets(references);
      await store.write(marked, {
        ...cleared(marked.record, [...marked.record.discard, ...references]),
        generation: Math.max(marked.record.generation, revoked ?? 0),
      });
      return {
        ok: true,
        local: 'removed',
        remoteRevocation: revoked === undefined ? 'unconfirmed' : 'confirmed',
        secrets: leftover || failed.length > 0 ? 'retained' : 'removed',
      };
    });
  }

  /** Finishes a rotation the controller already applied. Anything else is left for `rotate`. */
  async function finishRotation(loaded: Loaded<'active'>): Promise<Loaded<'active'>> {
    const { staged } = loaded.record.binding;
    if (!staged) return loaded;
    const secret = await store.readSecret(staged.secretReference);
    if (secret === undefined) return loaded;
    if (!(await observeRotation(loaded, { keyId: staged.keyId, secret }))) return loaded;
    const promoted = await promoteRotation(loaded);
    return promoted.loaded;
  }

  /** Revalidates the binding with the controller and admits one new session, fencing older ones. */
  function open() {
    const replacementsAtStart = replacements;
    return answer<Readonly<{ ok: true; session: WorkerHostSession }>>(async () => {
      const active = await finishRotation(requireActive(await store.sweep(await store.load())));
      const { binding } = active.record;
      const secret = await store.readSecret(binding.secretReference);
      if (secret === undefined) throw new Refusal('secret_unavailable');
      const validatedAt = now();
      const view = await observeAttempt(
        controller,
        destinationOf(active.record),
        binding.attemptId,
        { keyId: binding.keyId, secret },
      );
      const judgement = judgeActive(view, {
        generation: active.record.generation,
        principalId: binding.principalId,
      });
      if (judgement.kind === 'revoked') {
        await recordRevocation(active);
        throw new Refusal('revoked');
      }
      if (judgement.kind === 'superseded') throw new Refusal('stale_generation');
      if (judgement.kind === 'principal') throw new Refusal('principal_changed');
      if (judgement.kind === 'unusable') throw new Refusal('controller_unavailable');
      // The write succeeds only if nothing changed while the controller was asked.
      const admitted = await store.write(active, {
        ...active.record,
        session: active.record.session + 1,
      });
      const fresh = await store.load();
      if (!store.unchanged(fresh, admitted) || replacements !== replacementsAtStart) {
        throw new Refusal('conflict');
      }
      if (now() >= judgement.grantExpiresAt) throw new Refusal('expired');
      live?.close(closedAuthority('changed', 'generation_changed'));
      live = createSessionAuthority({
        store,
        controller,
        now,
        windowMilliseconds: config.windowMilliseconds,
        admitted: admitted.record as AdmittedRecord,
        validatedAt,
        grantExpiresAt: judgement.grantExpiresAt,
        recordRevocation,
      });
      return { ok: true, session: live.session };
    });
  }

  /** A read-only view with no secret, key handle or secret reference. */
  function status(): Promise<WorkerBindingStatus> {
    return answer<WorkerBindingStatus>(async () => {
      const { record } = await store.load();
      if (!record) {
        return { ok: true, state: 'unpaired', generation: 0, pendingSecretDeletions: 0 };
      }
      const { binding } = record;
      return {
        ok: true,
        state: binding.state,
        installationId: record.installationId,
        ...record.controlPlane,
        ...('principalId' in binding ? { principalId: binding.principalId } : {}),
        generation: record.generation,
        pendingSecretDeletions: record.discard.length,
      };
    });
  }

  return { enroll, rotate, unpair, open, status };
}
