import type { CleanupOutcome } from '../protocol/messages.ts';
import { utf8ByteLength } from '../protocol/utf8.ts';
import {
  MAXIMUM_ARTIFACT_REFERENCES,
  MAXIMUM_ARTIFACT_REFERENCE_BYTES,
  type CleanupStep,
} from '../session/cleanup-steps.ts';
import { createDeferred } from '../session/fixtures/deferred.ts';
import { holdsQuarantine } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import { DEFAULT_SESSION_BUDGETS } from '../session/session-types.ts';
import {
  CANARY,
  KNOWN_LINE,
  PROFILE,
  SUBJECT,
  WORKSPACE,
  attestationOf,
  canonicalJson,
  createAbort,
  createRecorder,
  isKilledBy,
  isNoFinalRecord,
  isOk,
  keyOf,
  launchOf,
  sameValue,
  spyOnStore,
  withInterruptionRun,
  type InterruptionRun,
} from './harness.ts';
import { holds, type ConformanceRule } from './rules.ts';
import { worseOutcome, type InterruptionSubject } from './subjects.ts';

const WALL_CLOCK_LIMIT_MILLISECONDS = 1_000;

/** A step that finishes with `result`. */
function stepReturning(name: string, result: readonly string[]): CleanupStep {
  return { name, run: () => result };
}

/** Whether the record the store was asked to keep for `run` names the cause and the fate agrees with the summary. */
async function recordedCause(run: InterruptionRun, cause: string): Promise<boolean> {
  const [closed] = run.spy.closed;
  const fate = await run.spy.store.readFate(run.key);
  if (closed === undefined || run.spy.closed.length !== 1 || closed.cause !== cause) return false;
  if (closed.cleanup === 'complete') return isKilledBy(fate, cause);
  return (
    fate.state === 'unknown' &&
    fate.reason === 'cleanup-not-complete' &&
    fate.cleanup === closed.cleanup &&
    fate.quarantined
  );
}

/**
 * Whether the summary carries the outcome the backend reported, worsened by `worstStep` (CLN-1,
 * CLN-8), and holds the quarantine exactly when that outcome is not `complete` (PER-7), with the
 * record the store was asked to keep saying the same.
 */
function cleanupReported(
  run: InterruptionRun,
  summary: { readonly cleanup: CleanupOutcome; readonly quarantined: boolean },
  worstStep: CleanupOutcome,
): boolean {
  const backend = run.observed.cleanupOutcomes()[0] ?? 'unknown';
  return (
    summary.cleanup === worseOutcome(backend, worstStep) &&
    summary.quarantined === (summary.cleanup !== 'complete') &&
    run.spy.closed[0]?.cleanup === summary.cleanup
  );
}

/** The rules of the interruption, cleanup and fate scenarios: CAN-8, RES-4, CLN-7, CLN-8, CLN-9 and PER-5. */
export function interruptionRules(subject: InterruptionSubject): readonly ConformanceRule[] {
  const wired = {
    createStore: subject.createStore.bind(subject),
    createBackend: subject.createBackend.bind(subject),
  };
  const cleanupDeadline = DEFAULT_SESSION_BUDGETS.cleanupDeadlineMilliseconds;
  return [
    {
      id: 'INT-1',
      seam: 'interruption',
      statement:
        'a transport that closes during output runs cleanup, and the closed record names the disconnect',
      clauses: ['CAN-2', 'CAN-8', 'PER-5'],
      run: () =>
        withInterruptionRun(wired, {}, async (run) => {
          await run.untilOutput();
          const summary = await run.transport.connection.transportClosed();
          holds(summary !== undefined && summary.cause === 'disconnect');
          const settled = await run.closed();
          holds(settled.cause === 'disconnect');
          holds(run.observed.cleanupCalls() === 1);
          holds(await recordedCause(run, 'disconnect'));
        }),
    },
    {
      id: 'INT-2',
      seam: 'interruption',
      statement: 'a wall-clock limit that expires closes the session with the deadline cause',
      clauses: ['RES-4', 'CAN-7'],
      run: () =>
        withInterruptionRun(
          wired,
          { limits: { wallClockMilliseconds: WALL_CLOCK_LIMIT_MILLISECONDS } },
          async (run) => {
            run.clock.advance(WALL_CLOCK_LIMIT_MILLISECONDS);
            const summary = await run.closed();
            holds(summary.cause === 'deadline-exceeded');
            holds(summary.usage.wallClockMilliseconds === WALL_CLOCK_LIMIT_MILLISECONDS);
            holds(await recordedCause(run, 'deadline-exceeded'));
          },
        ),
    },
    {
      id: 'INT-3',
      seam: 'interruption',
      statement: 'output beyond the byte limit closes the session with the output-limit cause',
      clauses: ['RES-4', 'CAN-7'],
      run: () => {
        // The known line is one byte past the limit, so the first chunk of output crosses it.
        const limit = utf8ByteLength(KNOWN_LINE) - 1;
        return withInterruptionRun(wired, { limits: { totalOutputBytes: limit } }, async (run) => {
          const summary = await run.closed();
          holds(summary.cause === 'output-limit-exceeded');
          holds(summary.usage.outputBytes >= limit + 1);
          holds(await recordedCause(run, 'output-limit-exceeded'));
        });
      },
    },
    {
      id: 'INT-4',
      seam: 'interruption',
      statement: 'an abort closes the session with the abort cause and the summary shape of a stop',
      clauses: ['CAN-5', 'CAN-8'],
      run: async () => {
        const abort = createAbort();
        const aborted = await withInterruptionRun(wired, { signal: abort.signal }, async (run) => {
          await run.untilOutput();
          abort.abort();
          const summary = await run.closed();
          holds(summary.cause === 'aborted');
          holds(await recordedCause(run, 'aborted'));
          return { summary, record: run.spy.closed[0] };
        });
        const stopped = await withInterruptionRun(wired, {}, async (run) => {
          await run.untilOutput();
          const summary = await run.session.stop();
          await run.closed();
          holds(summary.cause === 'host-stop');
          return { summary, record: run.spy.closed[0] };
        });
        const shape = (value: object | undefined): readonly string[] =>
          Object.keys(value ?? {}).toSorted();
        holds(shape(aborted.summary).join() === shape(stopped.summary).join());
        holds(shape(aborted.summary.usage).join() === shape(stopped.summary.usage).join());
        holds(shape(aborted.record).join() === shape(stopped.record).join());
        holds(aborted.summary.cleanup === stopped.summary.cleanup);
        holds(aborted.summary.quarantined === stopped.summary.quarantined);
        holds(aborted.summary.process.kind === stopped.summary.process.kind);
      },
    },
    {
      id: 'INT-5',
      seam: 'interruption',
      statement:
        'a cleanup step that rejects yields incomplete and one that misses its deadline yields unknown',
      clauses: ['CLN-8', 'CLN-1'],
      run: async () => {
        const rejecting: CleanupStep = {
          name: 'rejecting-step',
          run: () => Promise.reject(new Error(CANARY)),
        };
        await withInterruptionRun(wired, { cleanupSteps: [rejecting] }, async (run) => {
          const summary = await run.session.stop();
          await run.closed();
          holds(sameValue(summary.steps, [{ name: 'rejecting-step', outcome: 'incomplete' }]));
          const backend = run.observed.cleanupOutcomes()[0] ?? 'unknown';
          holds(summary.cleanup === worseOutcome(backend, 'incomplete'));
          holds(summary.quarantined);
          holds(sameValue(await run.persistedSteps(), summary.steps));
        });

        const started = createDeferred();
        const hanging: CleanupStep = {
          name: 'hanging-step',
          run: () => {
            started.resolve();
            return new Promise<void>(() => undefined);
          },
        };
        await withInterruptionRun(wired, { cleanupSteps: [hanging] }, async (run) => {
          const closing = run.session.stop();
          await started.promise;
          // The step has been running since the cleanup began, so its deadline is a timer now.
          run.clock.advance(cleanupDeadline);
          const summary = await closing;
          await run.closed();
          holds(sameValue(summary.steps, [{ name: 'hanging-step', outcome: 'unknown' }]));
          holds(summary.cleanup === 'unknown' && summary.quarantined);
          holds(sameValue(await run.persistedSteps(), summary.steps));
        });
      },
    },
    {
      id: 'INT-6',
      seam: 'interruption',
      statement:
        "a step's artifact references reach the closed record within the 64-reference and 1,024-byte bounds",
      clauses: ['CLN-8', 'OC-12'],
      run: async () => {
        const atBound = Array.from({ length: MAXIMUM_ARTIFACT_REFERENCES }, (_, index) =>
          `${index}:`.padEnd(MAXIMUM_ARTIFACT_REFERENCE_BYTES, 'x'),
        );
        holds(
          atBound.every(
            (reference) => utf8ByteLength(reference) === MAXIMUM_ARTIFACT_REFERENCE_BYTES,
          ),
        );
        await withInterruptionRun(
          wired,
          { cleanupSteps: [stepReturning('capture', atBound)] },
          async (run) => {
            const summary = await run.session.stop();
            await run.closed();
            // CLN-1 lets the backend report incomplete or unknown: the outcome is reported as it
            // was, the quarantine follows it, and the record and fate agree with the summary.
            holds(cleanupReported(run, summary, 'complete'));
            holds(await recordedCause(run, 'host-stop'));
            holds(
              sameValue(summary.steps, [
                { name: 'capture', outcome: 'complete', artifacts: atBound },
              ]),
            );
            // What the store persisted, read back, carries all 64 references whole.
            holds(sameValue(await run.persistedSteps(), summary.steps));
          },
        );
        const overBound = [
          [...atBound, 'one-more-reference'],
          ['x'.repeat(MAXIMUM_ARTIFACT_REFERENCE_BYTES + 1)],
        ];
        for (const references of overBound) {
          await withInterruptionRun(
            wired,
            { cleanupSteps: [stepReturning('capture', references)] },
            async (run) => {
              const summary = await run.session.stop();
              await run.closed();
              // A list that breaks the bounds is a failed step, and none of it is recorded.
              holds(sameValue(summary.steps, [{ name: 'capture', outcome: 'incomplete' }]));
              holds(sameValue(await run.persistedSteps(), summary.steps));
            },
          );
        }
      },
    },
    {
      id: 'INT-7',
      seam: 'interruption',
      statement:
        'a started record with no closed record reads as a quarantine from the store, and a matching attestation shows in what the store returns next and clears it',
      clauses: ['PER-5', 'PER-7', 'CLN-7'],
      run: async () => {
        // A host that crashed after `begin` leaves exactly this, with nothing left to write the rest.
        const store = await wired.createStore({ retainPerSubject: 16 });
        const spy = spyOnStore(store);
        const recorder = createRecorder(spy.store);
        const key = keyOf(2);
        const started = recorder.startedFrom({
          mode: 'pty',
          profileId: PROFILE,
          dimensions: { columns: 80, rows: 24 },
          grant: 'interactive',
          environmentRef: undefined,
        });
        holds(recorder.workspaceFor(SUBJECT) === WORKSPACE);
        holds(await isOk(spy.store.begin(key, started)));
        holds(isNoFinalRecord(await recorder.readFate(SUBJECT, key.sessionId)));

        // The restart reads the records the store holds, never one the rule built.
        const [held] = await store.list(WORKSPACE, SUBJECT);
        holds(held !== undefined && held.key.sessionId === key.sessionId);
        holds(held.closed === undefined && holdsQuarantine(held));
        const restarted = new SessionSlot();
        holds(restarted.restore([held]).includes(key.sessionId));
        holds(!restarted.clear(attestationOf(key.sessionId, 7)).cleared);
        const attestation = attestationOf(key.sessionId, null);
        holds(restarted.clear(attestation).cleared);
        holds(await isOk(spy.store.attest(key, attestation)));
        // What the store returns now carries the attestation, so the next restart is not held.
        const [attested] = await store.list(WORKSPACE, SUBJECT);
        holds(attested !== undefined && sameValue(attested.attested, [attestation]));
        holds(!holdsQuarantine(attested));
        holds(!new SessionSlot().restore([attested]).includes(key.sessionId));
        // The attestation lifted the quarantine and rewrote nothing the record said.
        holds(isNoFinalRecord(await spy.store.readFate(key)));
      },
    },
    {
      id: 'INT-8',
      seam: 'interruption',
      statement: 'no launch environment value appears in any record, summary or fate',
      clauses: ['CLN-9', 'PER-3'],
      run: async () => {
        const rejecting: CleanupStep = {
          name: 'rejecting-step',
          run: () => Promise.reject(new Error(CANARY)),
        };
        await withInterruptionRun(
          wired,
          {
            cleanupSteps: [rejecting],
            launch: launchOf({ environment: { CONFORMANCE_SECRET: CANARY } }),
          },
          async (run) => {
            await run.untilOutput();
            const summary = await run.session.stop();
            await run.closed();
            const fate = await run.spy.store.readFate(run.key);
            const everything = canonicalJson([
              summary,
              run.spy.started,
              run.spy.closed,
              fate,
              run.recordErrors.map(String),
              run.session.launch ?? null,
            ]);
            holds(!everything.includes(CANARY));
            holds(run.spy.started.length === 1 && run.spy.closed.length === 1);
          },
        );
      },
    },
  ];
}
