import type {
  ConformanceLaunch,
  ConformanceProcess,
  ConformanceRunner,
  ConformanceScenario,
  ListableSessionRecordStore,
  ProcessBackendSubject,
} from '../conformance.ts';
import type { CleanupOutcome } from '../protocol/messages.ts';
import { encodeUtf8 } from '../protocol/utf8.ts';
import { createScriptedBackend } from '../session/fixtures/scripted-backend.ts';
import { createScriptedStream } from '../session/fixtures/scripted-sources.ts';
import type { AttestResult, BeginResult, FinishResult } from '../session/session-record-store.ts';
import {
  deriveSessionFate,
  holdsQuarantine,
  parseCleanupAttestation,
  parseExecutionKey,
  parseSessionClosed,
  parseSessionStarted,
  sameContent,
  type CleanupAttestation,
  type ExecutionKey,
  type SessionClosed,
  type SessionFate,
  type SessionRecord,
  type SessionStarted,
} from '../session/session-record.ts';
import type { ProcessBackend } from '../session/session-types.ts';

/** A reference store, written independently of `MemorySessionRecordStore` so a fault can be injected in one place. */
export type StoreFault =
  | 'overwrite-finish'
  | 'evict-quarantine'
  | 'ignore-generation'
  | 'drop-steps'
  | 'drop-attestation'
  | 'truncate-artifacts';

/**
 * A second reference `SessionRecordStore` with the same behavior as the first, and a switch that
 * breaks exactly one rule. Without a fault it passes every store rule; with one, only the rule that
 * names it can fail.
 */
export class ReferenceStore implements ListableSessionRecordStore {
  readonly #retain: number;
  readonly #fault: StoreFault | undefined;
  readonly #records = new Map<string, SessionRecord>();

  constructor(retainPerSubject: number, fault?: StoreFault) {
    this.#retain = retainPerSubject;
    this.#fault = fault;
  }

  static #scope(key: ExecutionKey): string {
    return JSON.stringify([key.workspaceId, key.subject]);
  }

  static #identity(key: ExecutionKey): string {
    return JSON.stringify([key.workspaceId, key.subject, key.sessionId]);
  }

  #inScope(scope: string): [string, SessionRecord][] {
    return [...this.#records].filter(([, record]) => ReferenceStore.#scope(record.key) === scope);
  }

  #trim(scope: string): void {
    const inScope = this.#inScope(scope);
    let excess = inScope.length - this.#retain;
    const newest = inScope.at(-1)?.[0];
    for (const [identity, record] of inScope) {
      if (excess <= 0) return;
      const exempt = this.#fault === 'evict-quarantine' ? false : holdsQuarantine(record);
      if (identity === newest || exempt) continue;
      this.#records.delete(identity);
      excess -= 1;
    }
  }

  begin(rawKey: ExecutionKey, rawStarted: SessionStarted): Promise<BeginResult> {
    try {
      const key = parseExecutionKey(rawKey);
      const started = parseSessionStarted(rawStarted);
      const identity = ReferenceStore.#identity(key);
      if (this.#records.has(identity)) return Promise.resolve({ ok: false, reason: 'exists' });
      this.#records.set(identity, { version: 1, key, started });
      this.#trim(ReferenceStore.#scope(key));
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  finish(rawKey: ExecutionKey, rawClosed: SessionClosed): Promise<FinishResult> {
    try {
      const key = parseExecutionKey(rawKey);
      const parsed = parseSessionClosed(rawClosed);
      const identity = ReferenceStore.#identity(key);
      const record = this.#records.get(identity);
      if (record === undefined) return Promise.resolve({ ok: false, reason: 'not-found' });
      let closed: SessionClosed = parsed;
      if (this.#fault === 'drop-steps') {
        const { steps: _dropped, ...withoutSteps } = parsed;
        closed = withoutSteps;
      }
      if (this.#fault === 'truncate-artifacts' && parsed.steps !== undefined) {
        // A store that keeps only the first two references of each step loses the rest silently.
        closed = {
          ...parsed,
          steps: parsed.steps.map((step) =>
            step.artifacts === undefined
              ? step
              : { ...step, artifacts: step.artifacts.slice(0, 2) },
          ),
        };
      }
      if (record.closed !== undefined && this.#fault !== 'overwrite-finish') {
        return Promise.resolve(
          sameContent(record.closed, closed) ? { ok: true } : { ok: false, reason: 'conflict' },
        );
      }
      this.#records.set(identity, { ...record, closed });
      this.#trim(ReferenceStore.#scope(key));
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  attest(rawKey: ExecutionKey, rawAttestation: CleanupAttestation): Promise<AttestResult> {
    try {
      const key = parseExecutionKey(rawKey);
      const attestation = parseCleanupAttestation(rawAttestation);
      const identity = ReferenceStore.#identity(key);
      const record = this.#records.get(identity);
      if (record === undefined) return Promise.resolve({ ok: false, reason: 'not-found' });
      if (attestation.sessionId !== key.sessionId) {
        return Promise.resolve({ ok: false, reason: 'mismatch' });
      }
      if (
        record.closed === undefined &&
        attestation.attachmentGeneration !== null &&
        this.#fault !== 'ignore-generation'
      ) {
        return Promise.resolve({ ok: false, reason: 'generation-mismatch' });
      }
      // A store that answers ok and persists nothing leaves the quarantine in place after a restart.
      if (this.#fault === 'drop-attestation') return Promise.resolve({ ok: true });
      const existing = record.attested ?? [];
      if (existing.some((entry) => sameContent(entry, attestation))) {
        return Promise.resolve({ ok: true });
      }
      this.#records.set(identity, { ...record, attested: [...existing, attestation] });
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  readFate(rawKey: ExecutionKey): Promise<SessionFate> {
    try {
      const key = parseExecutionKey(rawKey);
      return Promise.resolve(deriveSessionFate(this.#records.get(ReferenceStore.#identity(key))));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  list(workspaceId: string, subject: string): Promise<readonly SessionRecord[]> {
    const scope = JSON.stringify([workspaceId, subject]);
    return Promise.resolve(this.#inScope(scope).map(([, record]) => record));
  }
}

/** What a scripted process does differently from a conforming one. */
export type ScriptedFault =
  'keep-environment' | 'start-despite-unsupported' | 'leak-environment-in-identity';

/** What a scripted process keeps for the profile-drop rule. */
const environments = new WeakMap<object, { held: boolean }>();

/**
 * A process the suites can run without a child: a scripted backend and one scripted stream, with
 * the behavior of a conforming host. `run-until-stopped` writes the line when it starts and
 * stays; `exit-after-output` writes it and exits with code 0 once the session has started it.
 */
export function scriptedProcess(
  scenario: ConformanceScenario,
  launch: ConformanceLaunch,
  fault?: ScriptedFault,
  cleanupOutcome: CleanupOutcome = 'complete',
): ConformanceProcess {
  const stream = createScriptedStream('pty');
  const line = encodeUtf8(launch.line);
  const environment = { held: Object.keys(launch.environment).length > 0 };
  const backend = createScriptedBackend({
    mode: 'pty',
    start: () => {
      if (scenario === 'run-until-stopped') stream.push(line);
      return Promise.resolve();
    },
    cleanup: () => {
      stream.end();
      if (fault !== 'keep-environment') environment.held = false;
      return Promise.resolve(cleanupOutcome);
    },
  });
  environments.set(backend, environment);
  if (fault === 'leak-environment-in-identity') {
    // A host that puts what it was launched with into the identity it reports reaches the record.
    Object.assign(backend, {
      processIdentity: () => ({
        pid: 4242,
        pidStartedAt: Object.values(launch.environment).join(' '),
        processGroup: 4242,
        processGroupStartedAt: 'Tue Dec  1 10:00:01 2026',
      }),
    });
  }
  return {
    backend,
    sources: [stream.source],
    reportExitTo: async (receiver) => {
      await receiver.start();
      const started = backend.calls.some((call) => call.call === 'start');
      if (scenario !== 'exit-after-output') return;
      if (!started && fault !== 'start-despite-unsupported') return;
      stream.push(line);
      stream.end();
      receiver.reportProcessExit(0, null);
    },
  };
}

/** The scripted backend as a `ProcessBackendSubject` that reports what it still holds. */
export function scriptedSubject(options: {
  readonly reportsHeldEnvironment: boolean;
  readonly fault?: ScriptedFault;
  readonly cleanupOutcome?: CleanupOutcome;
}): ProcessBackendSubject {
  return {
    create: (scenario, launch) =>
      scriptedProcess(scenario, launch, options.fault, options.cleanupOutcome),
    ...(options.reportsHeldEnvironment
      ? {
          heldEnvironment: (backend: ProcessBackend) => environments.get(backend)?.held ?? false,
        }
      : {}),
  };
}

/** What a rule the runner registered did when it ran. */
export type RuleOutcome = {
  /** The rule's id: the first word of its test name. */
  readonly id: string;
  /** The registered test name. */
  readonly name: string;
  /** `undefined` when the rule held; otherwise what it raised. */
  readonly failure: unknown;
};

/**
 * A runner that runs what it is given, one case after another, and keeps each outcome. The suites
 * register through it exactly as they register through `bun:test`, so a rule that fails here is a
 * rule that would fail a host's test run.
 */
export async function runRegistered(
  register: (runner: ConformanceRunner) => void,
): Promise<readonly RuleOutcome[]> {
  const cases: { name: string; body: () => Promise<void> }[] = [];
  register({
    describe: (_name, body) => {
      body();
    },
    test: (name, body) => {
      cases.push({ name, body });
    },
  });
  const outcomes: RuleOutcome[] = [];
  for (const { name, body } of cases) {
    let failure: unknown;
    try {
      await body();
    } catch (error) {
      failure = error;
    }
    outcomes.push({ id: name.split(' ')[0] ?? name, name, failure });
  }
  return outcomes;
}

/** The ids of the rules that failed. */
export function failedIds(outcomes: readonly RuleOutcome[]): readonly string[] {
  return outcomes.filter((outcome) => outcome.failure !== undefined).map((outcome) => outcome.id);
}
