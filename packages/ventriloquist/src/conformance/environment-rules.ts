import { parseCheckpointDescriptor } from '../session/checkpoint-descriptor.ts';
import { parseEnvironmentRef, readEnvironmentDeclarations } from '../session/environment-ref.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import { createScriptedBackend } from '../session/fixtures/scripted-backend.ts';
import { createScriptedStream } from '../session/fixtures/scripted-sources.ts';
import { MemorySessionRecordStore } from '../session/session-record-store.ts';
import type { SessionClosed, SessionStarted } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import { Session } from '../session/session.ts';
import {
  DIMENSIONS,
  PROFILE,
  SUBJECT,
  WORKSPACE,
  collectOutput,
  createRecorder,
  isKilledBy,
  keyOf,
  sessionIdentifier,
  spyOnStore,
  stateOf,
} from './harness.ts';
import { holds, type ConformanceRule } from './rules.ts';
import type { EnvironmentVerifierSubject } from './subjects.ts';

type Verify = EnvironmentVerifierSubject['verify'];

/** What happened to a launch that named an environment. */
type LaunchOutcome =
  | {
      readonly admitted: true;
      readonly started: SessionStarted;
      readonly closed: SessionClosed;
      readonly killedByStop: boolean;
    }
  | {
      readonly admitted: false;
      /** The backend was never started, and no record was written. */
      readonly nothingStarted: boolean;
    };

/**
 * Admit one launch the way the server does (PER-9, PER-10): a restore under a different or missing
 * reference is refused before the host is asked, only an exact `true` from `verify` accepts, and a
 * throw or a rejection refuses. Only an accepted launch gets a slot, a record and a started backend.
 * The verifier is called with a reference the core has validated and nothing else.
 */
async function launchUnder(
  verify: Verify,
  launch: { readonly environmentRef?: string; readonly restoreFrom?: unknown },
  counters: { verifyCalls: number },
): Promise<LaunchOutcome> {
  const clock = new ManualClock();
  const store = spyOnStore(new MemorySessionRecordStore());
  const stream = createScriptedStream('pty');
  const backend = createScriptedBackend({ mode: 'pty' });
  const key = keyOf(60);
  const refuse = async (): Promise<LaunchOutcome> => ({
    admitted: false,
    nothingStarted:
      backend.calls.length === 0 &&
      store.started.length === 0 &&
      (await stateOf(store.store.readFate(key))) === 'not-found',
  });

  const declarations = readEnvironmentDeclarations(launch);
  const environmentRef =
    declarations.environmentRef === undefined
      ? undefined
      : parseEnvironmentRef(declarations.environmentRef);
  if (declarations.restoreFrom !== undefined) {
    const descriptor = parseCheckpointDescriptor(declarations.restoreFrom);
    if (descriptor.environmentRef !== environmentRef) return await refuse();
  }
  if (environmentRef !== undefined) {
    let verdict: unknown;
    try {
      counters.verifyCalls += 1;
      verdict = await verify(environmentRef);
    } catch {
      return await refuse();
    }
    if (verdict !== true) return await refuse();
  }

  const slot = new SessionSlot();
  const admission = slot.create({
    sessionId: key.sessionId,
    profile: { profileId: PROFILE },
    dimensions: DIMENSIONS,
    clock,
    sources: [stream.source],
    backend,
  });
  holds(admission.accepted);
  const { session }: { session: Session } = admission;
  const recorder = createRecorder(store.store, clock);
  const recording = recorder.open(slot, key, session);
  const begun = await recording.begin({
    mode: 'pty',
    profileId: PROFILE,
    dimensions: DIMENSIONS,
    grant: 'interactive',
    environmentRef,
  });
  holds(begun === 'recorded');
  const output = collectOutput();
  const attached = session.attach({
    requestedMode: 'interactive',
    grant: 'interactive',
    listener: output.listener,
  });
  holds(attached.accepted);
  output.bind(attached.attachment);
  await session.start();
  await session.stop();
  await recorder.settled();
  const [started] = store.started;
  const [closed] = store.closed;
  holds(started !== undefined && closed !== undefined);
  return {
    admitted: true,
    started,
    closed,
    killedByStop: isKilledBy(await recorder.readFate(SUBJECT, key.sessionId), 'host-stop'),
  };
}

/** The descriptor of a checkpoint a session produced under `environmentRef`. */
function descriptorUnder(environmentRef: string): unknown {
  return {
    version: 1,
    environmentRef,
    key: { workspaceId: WORKSPACE, subject: SUBJECT, sessionId: sessionIdentifier(61) },
    artifacts: ['checkpoint/application-state'],
  };
}

/** The rules of an environment verifier (PER-9, PER-10, OC-10), run through the session core and the recorder. */
export function environmentVerifierRules(
  subject: EnvironmentVerifierSubject,
): readonly ConformanceRule[] {
  const verify: Verify = (ref) => subject.verify(ref);
  const { acceptedRef, rejectedRef } = subject;
  const distinct = (): void => holds(acceptedRef !== rejectedRef);
  return [
    {
      id: 'ENV-1',
      seam: 'environment',
      statement:
        'an accepted reference starts the session, and its started and closed records both name it',
      clauses: ['PER-9', 'OC-10'],
      run: async () => {
        distinct();
        const outcome = await launchUnder(
          verify,
          { environmentRef: acceptedRef },
          { verifyCalls: 0 },
        );
        holds(outcome.admitted);
        holds(outcome.started.environmentRef === acceptedRef);
        holds(outcome.closed.environmentRef === acceptedRef);
        holds(outcome.killedByStop);
      },
    },
    {
      id: 'ENV-2',
      seam: 'environment',
      statement:
        'a rejected reference, and a verification that throws or rejects, start nothing and write no record',
      clauses: ['PER-9', 'OC-10'],
      run: async () => {
        distinct();
        const rejected = await launchUnder(
          verify,
          { environmentRef: rejectedRef },
          { verifyCalls: 0 },
        );
        holds(!rejected.admitted && rejected.nothingStarted);
        const throwing = await launchUnder(
          () => {
            throw new Error('the verifier is unavailable');
          },
          { environmentRef: acceptedRef },
          { verifyCalls: 0 },
        );
        holds(!throwing.admitted && throwing.nothingStarted);
        const rejecting = await launchUnder(
          () => Promise.reject(new Error('the verifier is unavailable')),
          { environmentRef: acceptedRef },
          { verifyCalls: 0 },
        );
        holds(!rejecting.admitted && rejecting.nothingStarted);
      },
    },
    {
      id: 'ENV-3',
      seam: 'environment',
      statement:
        'a restore from a checkpoint that names a different reference than the launch starts nothing and never asks the verifier',
      clauses: ['PER-10', 'OC-10'],
      run: async () => {
        distinct();
        const mismatched = { verifyCalls: 0 };
        const differing = await launchUnder(
          verify,
          { environmentRef: acceptedRef, restoreFrom: descriptorUnder(rejectedRef) },
          mismatched,
        );
        holds(!differing.admitted && differing.nothingStarted);
        holds(mismatched.verifyCalls === 0);

        const missing = { verifyCalls: 0 };
        const unnamed = await launchUnder(
          verify,
          { restoreFrom: descriptorUnder(acceptedRef) },
          missing,
        );
        holds(!unnamed.admitted && unnamed.nothingStarted);
        holds(missing.verifyCalls === 0);

        // A restore under the same reference is a new session recorded under that reference.
        const matching = { verifyCalls: 0 };
        const restored = await launchUnder(
          verify,
          { environmentRef: acceptedRef, restoreFrom: descriptorUnder(acceptedRef) },
          matching,
        );
        holds(restored.admitted);
        holds(restored.started.environmentRef === acceptedRef);
        holds(restored.closed.environmentRef === acceptedRef);
        holds(matching.verifyCalls === 1);
      },
    },
  ];
}
