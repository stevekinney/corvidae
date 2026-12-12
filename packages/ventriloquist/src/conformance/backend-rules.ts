import { parseProcessIdentity } from '../session/session-record.ts';
import {
  CANARY,
  containsBytes,
  disposeQuietly,
  knownLineBytes,
  launchOf,
  makeProcess,
  openProcessRun,
} from './harness.ts';
import { holds, notApplicable, type ConformanceRule } from './rules.ts';
import type { ProcessBackendSubject } from './subjects.ts';

const MOUNT = {
  id: 'conformance-mount',
  source: { kind: 'directory', path: '/conformance/source' },
  target: '/conformance/target',
  access: 'read-only',
  lifetime: 'session',
} as const;

/** A limit the core does not enforce, so a backend that does not list it cannot honor it. */
const UNENFORCED_LIMIT = { memoryBytes: 1_048_576 } as const;

/** The rules of a process backend, driven through the real `Session` core: MNT-5, RES-4, CLN-1, CLN-9 and IDN-7. */
export function processBackendRules(subject: ProcessBackendSubject): readonly ConformanceRule[] {
  const create = subject.create.bind(subject);
  const heldEnvironment = subject.heldEnvironment?.bind(subject);
  return [
    {
      id: 'PB-1',
      seam: 'backend',
      statement:
        'a process that writes a line and exits delivers the line, reports a natural exit and carries the cleanup outcome the backend gave, quarantined unless it is complete',
      clauses: ['CLN-3', 'CAN-8'],
      run: async () => {
        const hosted = await makeProcess(create, 'exit-after-output');
        const run = openProcessRun(hosted);
        try {
          const summary = await run.session.closed;
          await run.exitReported;
          // An exit reporter that failed ended the session without an exit: that is a broken rule.
          holds(!run.exitFailed());
          holds(containsBytes(run.output.bytes(), knownLineBytes()));
          holds(summary.cause === 'process-exit');
          holds(summary.process.kind === 'exited' && summary.process.exitCode === 0);
          // CLN-1 lets a backend report that cleanup was incomplete or unknown, and the quarantine
          // follows that outcome (PER-7): a complete cleanup holds none, anything else holds one.
          // The outcome the backend reported is the one the summary carries, never dropped.
          holds(['complete', 'incomplete', 'unknown'].includes(summary.cleanup));
          holds(summary.cleanup === (run.observed.cleanupOutcomes()[0] ?? 'unknown'));
          holds(summary.quarantined === (summary.cleanup !== 'complete'));
          holds(run.exitReports.length === 1);
        } finally {
          await disposeQuietly(run.session);
        }
      },
    },
    {
      id: 'PB-2',
      seam: 'backend',
      statement:
        'a stop of a running process leads to cleanup, and its outcome is reported as complete, incomplete or unknown',
      clauses: ['CLN-1', 'CAN-2'],
      run: async () => {
        const hosted = await makeProcess(create, 'run-until-stopped');
        const run = openProcessRun(hosted);
        try {
          await run.started;
          const summary = await run.session.stop();
          holds(!run.exitFailed());
          holds(summary.cause === 'host-stop');
          holds(run.observed.cleanupCalls() === 1);
          holds(['complete', 'incomplete', 'unknown'].includes(summary.cleanup));
          holds(summary.cleanup === (run.observed.cleanupOutcomes()[0] ?? 'unknown'));
          holds(summary.quarantined === (summary.cleanup !== 'complete'));
          holds(summary.process.kind !== 'starting');
        } finally {
          await disposeQuietly(run.session);
        }
      },
    },
    {
      id: 'PB-3',
      seam: 'backend',
      statement:
        'a mount or limit the backend does not state support for is refused before start as unsupported-runtime',
      clauses: ['MNT-5', 'RES-4'],
      run: async () => {
        const hosted = await makeProcess(
          create,
          'exit-after-output',
          launchOf({ mounts: [MOUNT], limits: UNENFORCED_LIMIT }),
        );
        // Only what the backend does not state support for is declared to the session.
        const declarations = {
          ...(hosted.backend.supportsMounts === true ? {} : { mounts: [MOUNT] }),
          ...((hosted.backend.enforcedLimits ?? []).includes('memoryBytes')
            ? {}
            : { limits: UNENFORCED_LIMIT }),
        };
        if (Object.keys(declarations).length === 0) {
          // Nothing was started, so there is nothing to clean up beyond what the host made.
          await hosted.backend.cleanup().catch(() => undefined);
          return notApplicable(
            'the backend states support for mounts and for every declared limit',
          );
        }
        const run = openProcessRun(hosted, declarations);
        try {
          holds(run.session.unsupportedLaunch);
          const summary = await run.session.closed;
          await run.exitReported;
          holds(!run.exitFailed());
          holds(summary.cause === 'start-failed');
          holds(run.session.startFailureCode === 'unsupported-runtime');
          holds(run.observed.startCalls() === 0);
          // A process that never started has no exit to report.
          holds(run.exitReports.length === 0);
        } finally {
          await disposeQuietly(run.session);
        }
        return undefined;
      },
    },
    {
      id: 'PB-4',
      seam: 'backend',
      statement: 'a process identity the backend reports is well-formed',
      clauses: ['IDN-7'],
      run: async () => {
        const hosted = await makeProcess(create, 'run-until-stopped');
        if (hosted.backend.processIdentity === undefined) {
          await hosted.backend.cleanup().catch(() => undefined);
          return notApplicable('the backend reports no process identity');
        }
        const run = openProcessRun(hosted);
        try {
          await run.started;
          // The session reads the identity once, after cleanup (IDN-7), so that is the only moment
          // a backend is required to have one.
          const summary = await run.session.stop();
          const afterCleanup = hosted.backend.processIdentity?.();
          if (afterCleanup !== undefined) parseProcessIdentity(afterCleanup);
          if (summary.processIdentity !== undefined) parseProcessIdentity(summary.processIdentity);
        } finally {
          await disposeQuietly(run.session);
        }
        return undefined;
      },
    },
    {
      id: 'PB-5',
      seam: 'backend',
      statement: 'after cleanup the backend holds no copy of the launch environment',
      clauses: ['CLN-9'],
      notApplicable:
        heldEnvironment === undefined ? 'the subject supplies no heldEnvironment' : undefined,
      run: async () => {
        if (heldEnvironment === undefined) {
          return notApplicable('the subject supplies no heldEnvironment');
        }
        const hosted = await makeProcess(
          create,
          'run-until-stopped',
          launchOf({ environment: { CONFORMANCE_SECRET: CANARY } }),
        );
        const run = openProcessRun(hosted);
        try {
          await run.started;
          await run.session.stop();
          holds(!run.session.holdsBackend);
          holds(!heldEnvironment(hosted.backend));
        } finally {
          await disposeQuietly(run.session);
        }
        return undefined;
      },
    },
  ];
}
