import type { CleanupOutcome } from '../protocol/messages.ts';
import { utf8ByteLength } from '../protocol/utf8.ts';
import { hasControlOrBrokenCharacter } from './opaque-text.ts';
import {
  ResourceDeclarationError,
  readPlainFields,
  readPlainList,
} from './resource-declaration.ts';
import type { SessionClock } from './session-clock.ts';
import { settleWithin } from './settle.ts';

/** What a step may return: nothing, or the opaque references of what it captured (OC-12). */
export type CleanupStepResultValue = void | readonly string[];

/**
 * One named piece of the host's cleanup (CLN-8), such as capturing a workspace's logs. It runs once,
 * after the session's sources and backend are released, with every other step alongside it and
 * each bounded by the cleanup deadline. It is called with no receiver, so pass a function that does
 * not rely on `this`. A rejection or a synchronous throw is `incomplete`, and a step still running
 * at the deadline is `unknown`.
 */
export type CleanupStep = {
  /** Unique in the session: up to 64 characters, with no control character. */
  readonly name: string;
  /**
   * Do the step's work. It may resolve with opaque artifact references: strings the host will
   * later resolve, recorded as given and never opened. At most 64 of them, each non-empty, free of
   * control characters, at most 1,024 UTF-8 bytes and distinct. A list that breaks these bounds is a
   * failed step.
   */
  readonly run: () => CleanupStepResultValue | Promise<CleanupStepResultValue>;
};

/** How one step ended, kept in the closing summary and the record so a record says which step failed. */
export type CleanupStepOutcome = {
  /** The step's declared name. */
  readonly name: string;
  /** `complete`, `incomplete` (it failed) or `unknown` (it missed the deadline). */
  readonly outcome: CleanupOutcome;
  /** The references the step returned, in the order it returned them. Absent when it returned none or failed. */
  readonly artifacts?: readonly string[];
};

/** The most cleanup steps one session may declare. */
export const MAXIMUM_CLEANUP_STEPS = 16;
/** The longest step name, in UTF-16 code units. */
export const MAXIMUM_STEP_NAME_LENGTH = 64;
/** The most artifact references one step may return. */
export const MAXIMUM_ARTIFACT_REFERENCES = 64;
/** The longest artifact reference, in UTF-8 bytes. */
export const MAXIMUM_ARTIFACT_REFERENCE_BYTES = 1024;

function refuseSteps(field: string, problem: string): never {
  throw new ResourceDeclarationError('invalid-cleanup-steps', field, problem);
}

/**
 * Why one artifact reference is unusable, or `undefined` when it is fine. It never names the value,
 * so a reference that held a secret cannot reach a log through the problem text.
 */
export function artifactReferenceProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'must be a string';
  if (value.length === 0) return 'must not be empty';
  if (hasControlOrBrokenCharacter(value)) return 'must not hold a control or broken character';
  if (utf8ByteLength(value) > MAXIMUM_ARTIFACT_REFERENCE_BYTES) {
    return `must be at most ${MAXIMUM_ARTIFACT_REFERENCE_BYTES} UTF-8 bytes`;
  }
  return undefined;
}

/**
 * Validate the references a step returned and return a frozen copy. Throws `ResourceDeclarationError`
 * (`invalid-artifact-references`) for a non-array, more than 64 references, a reference that is not
 * a usable string, or a duplicate.
 */
export function parseArtifactReferences(value: unknown): readonly string[] {
  const items = readPlainList(
    value,
    'artifacts',
    'invalid-artifact-references',
    MAXIMUM_ARTIFACT_REFERENCES,
  );
  const seen = new Set<string>();
  const references = items.map((item, index) => {
    const problem = artifactReferenceProblem(item);
    if (problem !== undefined) {
      throw new ResourceDeclarationError(
        'invalid-artifact-references',
        `artifacts[${index}]`,
        problem,
      );
    }
    const reference = item as string;
    if (seen.has(reference)) {
      throw new ResourceDeclarationError(
        'invalid-artifact-references',
        `artifacts[${index}]`,
        'repeats an earlier reference',
      );
    }
    seen.add(reference);
    return reference;
  });
  return Object.freeze(references);
}

/**
 * Validate a session's cleanup steps and return a frozen copy: at most 16, each a plain `{ name, run }`
 * with a distinct name. Throws `ResourceDeclarationError` (`invalid-cleanup-steps`) naming the field.
 */
export function parseCleanupSteps(value: unknown): readonly CleanupStep[] {
  const steps = readPlainList(
    value,
    'cleanupSteps',
    'invalid-cleanup-steps',
    MAXIMUM_CLEANUP_STEPS,
  );
  const names = new Set<string>();
  const parsed = steps.map((step, index) => {
    const path = `cleanupSteps[${index}]`;
    const fields = readPlainFields(step, path, 'invalid-cleanup-steps', ['name', 'run']);
    const name = fields.get('name');
    if (typeof name !== 'string' || name.length === 0) {
      return refuseSteps(`${path}.name`, 'must be a non-empty string');
    }
    if (name.length > MAXIMUM_STEP_NAME_LENGTH) return refuseSteps(`${path}.name`, 'is too long');
    if (hasControlOrBrokenCharacter(name)) {
      return refuseSteps(`${path}.name`, 'must not hold a control or broken character');
    }
    if (names.has(name)) return refuseSteps(`${path}.name`, 'repeats an earlier step');
    names.add(name);
    const run = fields.get('run');
    if (typeof run !== 'function') return refuseSteps(`${path}.run`, 'must be a function');
    return Object.freeze({ name, run: run as CleanupStep['run'] });
  });
  return Object.freeze(parsed);
}

/**
 * Run one step within the cleanup deadline. A rejection, a synchronous throw and a result that
 * breaks the artifact bounds are `incomplete`, and a step still unsettled at the deadline is
 * `unknown`. The failure is never stored: only the step's name and outcome are.
 */
export async function runCleanupStep(
  clock: SessionClock,
  deadlineMilliseconds: number,
  step: CleanupStep,
): Promise<CleanupStepOutcome> {
  const { name, run } = step;
  const settled = await settleWithin(clock, deadlineMilliseconds, () => run()).outcome;
  if (settled.kind === 'timeout') return Object.freeze({ name, outcome: 'unknown' });
  if (settled.kind !== 'value') return Object.freeze({ name, outcome: 'incomplete' });
  if (settled.value === undefined) return Object.freeze({ name, outcome: 'complete' });
  try {
    const artifacts = parseArtifactReferences(settled.value);
    return Object.freeze({
      name,
      outcome: 'complete',
      ...(artifacts.length === 0 ? {} : { artifacts }),
    });
  } catch {
    return Object.freeze({ name, outcome: 'incomplete' });
  }
}
