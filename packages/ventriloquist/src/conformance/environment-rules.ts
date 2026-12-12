import { parseCheckpointDescriptor } from '../session/checkpoint-descriptor.ts';
import { admitEnvironment, type EnvironmentRefusal } from '../session/environment-admission.ts';
import { parseEnvironmentRef, readEnvironmentDeclarations } from '../session/environment-ref.ts';
import { ManualClock } from '../session/fixtures/manual-clock.ts';
import { createScriptedBackend } from '../session/fixtures/scripted-backend.ts';
import { createScriptedStream } from '../session/fixtures/scripted-sources.ts';
import { MemorySessionRecordStore } from '../session/session-record-store.ts';
import type { SessionClosed, SessionStarted } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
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
      /** Why the shipped decision refused the launch. */
      readonly refusal: EnvironmentRefusal;
      /** The backend was never started, and no record was written. */
      readonly nothingStarted: boolean;
    };

/** The subject's `verify`, wrapped so a rule can count its calls and change how it answers. */
type CountedVerifier = {
  readonly verify: (environmentRef: string) => Promise<boolean> | boolean;
  /** The references the subject was asked about, in order. */
  readonly asked: string[];
};

/**
 * Wrap the subject's `verify`: every call reaches the subject and is counted. `answer` decides what
 * the host's decision sees, given what the subject said: the verdict itself, or a throw or rejection
 * after the subject answered.
 */
function countedVerifier(
  subject: EnvironmentVerifierSubject,
  answer: (verdict: boolean) => Promise<boolean> | boolean = (verdict) => verdict,
): CountedVerifier {
  const asked: string[] = [];
  return {
    asked,
    verify: async (environmentRef) => {
      asked.push(environmentRef);
      return await answer(await subject.verify(environmentRef));
    },
  };
}

/**
 * Admit one launch with the decision the WebSocket host ships (`admitEnvironment`, PER-9, PER-10),
 * fed the subject's own verifier. Only an admitted launch gets a slot, a record and a started
 * backend; a refused one must leave no process and no record.
 */
async function launchUnder(
  verifier: CountedVerifier,
  launch: { readonly environmentRef?: string; readonly restoreFrom?: unknown },
): Promise<LaunchOutcome> {
  const clock = new ManualClock();
  const store = spyOnStore(new MemorySessionRecordStore());
  const stream = createScriptedStream('pty');
  const backend = createScriptedBackend({ mode: 'pty' });
  const key = keyOf(60);

  const declarations = readEnvironmentDeclarations(launch);
  const environmentRef =
    declarations.environmentRef === undefined
      ? undefined
      : parseEnvironmentRef(declarations.environmentRef);
  const restoreFrom =
    declarations.restoreFrom === undefined
      ? undefined
      : parseCheckpointDescriptor(declarations.restoreFrom);
  const decision = await admitEnvironment({ environmentRef, restoreFrom }, verifier.verify);
  if (!decision.admitted) {
    return {
      admitted: false,
      refusal: decision.refusal,
      nothingStarted:
        backend.calls.length === 0 &&
        store.started.length === 0 &&
        (await stateOf(store.store.readFate(key))) === 'not-found',
    };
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
  const { session } = admission;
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

/** Whether `outcome` is a refusal for `refusal` that started nothing. */
function refusedFor(outcome: LaunchOutcome, refusal: EnvironmentRefusal): boolean {
  return !outcome.admitted && outcome.refusal === refusal && outcome.nothingStarted;
}

/**
 * The rules of an environment verifier (PER-9, PER-10, OC-10). Every rule calls the subject's
 * `verify` through the decision the WebSocket host ships, so the host's verifier is what is tested;
 * the rules do not model a verifier of their own.
 */
export function environmentVerifierRules(
  subject: EnvironmentVerifierSubject,
): readonly ConformanceRule[] {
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
        const verifier = countedVerifier(subject);
        const outcome = await launchUnder(verifier, { environmentRef: acceptedRef });
        holds(outcome.admitted);
        holds(verifier.asked.length === 1 && verifier.asked[0] === acceptedRef);
        holds(outcome.started.environmentRef === acceptedRef);
        holds(outcome.closed.environmentRef === acceptedRef);
        holds(outcome.killedByStop);
      },
    },
    {
      id: 'ENV-2',
      seam: 'environment',
      statement:
        'a rejected reference, and a verification that throws or rejects after the subject answered, start nothing and write no record',
      clauses: ['PER-9', 'OC-10'],
      run: async () => {
        distinct();
        const rejecting = countedVerifier(subject);
        const rejected = await launchUnder(rejecting, { environmentRef: rejectedRef });
        holds(rejecting.asked.length === 1 && rejecting.asked[0] === rejectedRef);
        holds(refusedFor(rejected, 'rejected'));

        // The host could not decide: its verifier threw, or rejected, after the subject was asked.
        const throwing = countedVerifier(subject, () => {
          throw new Error('the verifier is unavailable');
        });
        const thrown = await launchUnder(throwing, { environmentRef: acceptedRef });
        holds(throwing.asked.length === 1);
        holds(refusedFor(thrown, 'unavailable'));
        const rejectingLater = countedVerifier(subject, () =>
          Promise.reject(new Error('the verifier is unavailable')),
        );
        const rejectedLater = await launchUnder(rejectingLater, { environmentRef: acceptedRef });
        holds(rejectingLater.asked.length === 1);
        holds(refusedFor(rejectedLater, 'unavailable'));
      },
    },
    {
      id: 'ENV-3',
      seam: 'environment',
      statement:
        "a restore from a checkpoint that names a different reference than the launch starts nothing and never calls the subject's verifier",
      clauses: ['PER-10', 'OC-10'],
      run: async () => {
        distinct();
        const differing = countedVerifier(subject);
        const different = await launchUnder(differing, {
          environmentRef: acceptedRef,
          restoreFrom: descriptorUnder(rejectedRef),
        });
        holds(refusedFor(different, 'mismatched-restore'));
        holds(differing.asked.length === 0);

        const missing = countedVerifier(subject);
        const unnamed = await launchUnder(missing, { restoreFrom: descriptorUnder(acceptedRef) });
        holds(refusedFor(unnamed, 'mismatched-restore'));
        holds(missing.asked.length === 0);

        // A restore under the same reference is a new session recorded under that reference.
        const matching = countedVerifier(subject);
        const restored = await launchUnder(matching, {
          environmentRef: acceptedRef,
          restoreFrom: descriptorUnder(acceptedRef),
        });
        holds(restored.admitted);
        holds(matching.asked.length === 1 && matching.asked[0] === acceptedRef);
        holds(restored.started.environmentRef === acceptedRef);
        holds(restored.closed.environmentRef === acceptedRef);
      },
    },
  ];
}
