/**
 * Conformance checks for what a host brings to Ventriloquist's workspace sessions: a record store,
 * a process backend, the interruption and cleanup behavior of both together, an environment
 * verifier, and the compatibility of what it persists. Each `check…` function rejects with a message
 * naming the first rule the subject breaks and otherwise resolves with a report of each rule; each
 * `describe…` function registers the same rules as cases of the runner it is given (`{ describe,
 * test }` from `bun:test` or `node:test`), so a failing rule is a failing case.
 *
 * Every rule has a stable id (`SRS-`, `PB-`, `INT-`, `ENV-` or `CMP-` and a number), which is the
 * prefix of its test name and appears in its failure message. A failure names the subject, the rule
 * id and its statement and nothing else: no compared value, key, path or cause, because the subject
 * may hold a secret. The rules drive the real `Session` core and `SessionRecorder` over the fixture
 * transport and a `ManualClock`; none opens a socket, waits on a timer or reads a wall clock.
 *
 * The module imports no test runner and no platform API, so it loads on Bun and Node alike. It is
 * reachable only through `@lostgradient/ventriloquist/conformance` and never from the package's
 * index.
 */
import { processBackendRules } from './conformance/backend-rules.ts';
import { compatibilityRules } from './conformance/compatibility-rules.ts';
import { environmentVerifierRules } from './conformance/environment-rules.ts';
import { interruptionRules } from './conformance/interruption-rules.ts';
import {
  registerRules,
  runRules,
  type ConformanceReport,
  type ConformanceRule,
  type ConformanceRuleDescription,
  type ConformanceRunner,
} from './conformance/rules.ts';
import { sessionRecordStoreRules } from './conformance/store-rules.ts';
import type {
  CompatibilitySubject,
  EnvironmentVerifierSubject,
  InterruptionSubject,
  ProcessBackendSubject,
  SessionRecordStoreSubject,
} from './conformance/subjects.ts';

export {
  CHECKPOINT_DESCRIPTOR_FIXTURE,
  FULL_RECORD_FIXTURE,
  PRE_USAGE_RECORD_FIXTURE,
} from './conformance/compatibility-fixtures.ts';
export type {
  ConformanceReport,
  ConformanceRuleDescription,
  ConformanceRuleReport,
  ConformanceRunner,
  ConformanceSeam,
} from './conformance/rules.ts';
export type {
  CompatibilitySubject,
  ConformanceExitReceiver,
  ConformanceLaunch,
  ConformanceProcess,
  ConformanceProcessFactory,
  ConformanceScenario,
  EnvironmentVerifierSubject,
  InterruptionSubject,
  ListableSessionRecordStore,
  ProcessBackendSubject,
  SessionRecordStoreOptions,
  SessionRecordStoreSubject,
} from './conformance/subjects.ts';

/** Run every rule of one seam, and register or report them the same way. */
function seam(
  label: string,
  group: string,
  rules: readonly ConformanceRule[],
): {
  readonly check: () => Promise<ConformanceReport>;
  readonly describe: (runner: ConformanceRunner) => void;
} {
  return {
    check: () => runRules(label, rules),
    describe: (runner) => registerRules(runner, label, group, rules),
  };
}

/**
 * Check a record store: `begin` refuses an existing key, `finish` is write-once, retention keeps
 * the latest N and exempts the newest and quarantine-holding records, `readFate` is scoped by
 * workspace and subject, `attest` refuses a mismatch, and malformed records are refused. Rejects
 * with a message naming the first rule broken.
 */
export function checkSessionRecordStore(
  subject: SessionRecordStoreSubject,
): Promise<ConformanceReport> {
  return seam(
    'The store',
    'session record store conformance',
    sessionRecordStoreRules(subject),
  ).check();
}

/** Register the rules of {@link checkSessionRecordStore} as cases of `runner`. */
export function describeSessionRecordStore(
  runner: ConformanceRunner,
  subject: SessionRecordStoreSubject,
): void {
  seam('The store', 'session record store conformance', sessionRecordStoreRules(subject)).describe(
    runner,
  );
}

/**
 * Check a process backend through the real `Session` core: a natural exit delivers its output, a
 * stop leads to a reported cleanup, a declared mount or limit the backend does not state support
 * for is refused before `start`, a reported process identity is well-formed, and, when the subject
 * supplies `heldEnvironment`, the backend holds no launch environment after cleanup. Rules that do
 * not apply to the subject are reported `not-applicable`. Rejects with a message naming the first
 * rule broken.
 */
export function checkProcessBackend(subject: ProcessBackendSubject): Promise<ConformanceReport> {
  return seam('The backend', 'process backend conformance', processBackendRules(subject)).check();
}

/** Register the rules of {@link checkProcessBackend} as cases of `runner`. */
export function describeProcessBackend(
  runner: ConformanceRunner,
  subject: ProcessBackendSubject,
): void {
  seam('The backend', 'process backend conformance', processBackendRules(subject)).describe(runner);
}

/**
 * Check the interruption, cleanup and fate scenarios through the real `Session` core and
 * `SessionRecorder`, over the fixture transport: a transport that closes, a wall-clock expiry, the
 * output limit, an abort, a failing and a late cleanup step, artifact references, a crash that
 * leaves only a `started` record, and the absence of any launch environment value from the
 * records. Rejects with a message naming the first rule broken.
 */
export function checkInterruption(subject: InterruptionSubject): Promise<ConformanceReport> {
  return seam('The host', 'interruption conformance', interruptionRules(subject)).check();
}

/** Register the rules of {@link checkInterruption} as cases of `runner`. */
export function describeInterruption(
  runner: ConformanceRunner,
  subject: InterruptionSubject,
): void {
  seam('The host', 'interruption conformance', interruptionRules(subject)).describe(runner);
}

/**
 * Check an environment verifier: the accepted reference starts a session whose `started` and
 * `closed` records name it, the rejected reference and a verification that throws start nothing,
 * and a restore from a checkpoint that names another reference starts nothing and never asks the
 * verifier. Rejects with a message naming the first rule broken.
 */
export function checkEnvironmentVerifier(
  subject: EnvironmentVerifierSubject,
): Promise<ConformanceReport> {
  return seam(
    'The verifier',
    'environment verifier conformance',
    environmentVerifierRules(subject),
  ).check();
}

/** Register the rules of {@link checkEnvironmentVerifier} as cases of `runner`. */
export function describeEnvironmentVerifier(
  runner: ConformanceRunner,
  subject: EnvironmentVerifierSubject,
): void {
  seam(
    'The verifier',
    'environment verifier conformance',
    environmentVerifierRules(subject),
  ).describe(runner);
}

/**
 * Check that what the host persists stays readable: each frozen fixture parses with the shipped
 * parsers, each record fixture round-trips through the host's store unchanged, and the checkpoint
 * descriptor round-trips through JSON and its parser. Rejects with a message naming the first rule
 * broken.
 */
export function checkCompatibility(subject: CompatibilitySubject): Promise<ConformanceReport> {
  return seam('The store', 'compatibility conformance', compatibilityRules(subject)).check();
}

/** Register the rules of {@link checkCompatibility} as cases of `runner`. */
export function describeCompatibility(
  runner: ConformanceRunner,
  subject: CompatibilitySubject,
): void {
  seam('The store', 'compatibility conformance', compatibilityRules(subject)).describe(runner);
}

function unusedSubject(): never {
  throw new Error('the rule description has no subject');
}

/**
 * Every rule these suites run, in the order they run, with the contract clauses each checks. A host
 * uses it to build its support matrix: record each id as `supported`, `unsupported` or
 * `not-applicable`, with a reason.
 */
export const CONFORMANCE_RULES: readonly ConformanceRuleDescription[] = [
  ...sessionRecordStoreRules({ create: unusedSubject }),
  ...processBackendRules({ create: unusedSubject }),
  ...interruptionRules({ createStore: unusedSubject, createBackend: unusedSubject }),
  ...environmentVerifierRules({ verify: unusedSubject, acceptedRef: 'a', rejectedRef: 'b' }),
  ...compatibilityRules({ createStore: unusedSubject }),
].map(({ id, seam: ruleSeam, statement, clauses }) => ({
  id,
  seam: ruleSeam,
  statement,
  clauses,
}));
