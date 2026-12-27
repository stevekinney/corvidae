/**
 * Which step of a workflow an operation belongs to, and the stored marker that says one operation
 * of that step may have reached the provider. A workflow retry is a new operation, so the record of
 * one operation cannot stop the next: the marker can, because every attempt of a step shares it.
 *
 * The marker is a persisted format on people's machines, version 1: its key prefix and its fields
 * never change meaning, and a change needs a new version.
 *
 * @module operation-step
 */

/**
 * How Weft names an attempt: this, the workflow, the step and the attempt, separated by colons.
 * `operation-step.test.ts` reads the names a real engine gives and fails when their form changes.
 */
const ATTEMPT_PREFIX = 'async-act:v1:';

const MODEL_STEP_KEY_PREFIX = 'worker-host:model-step:';

/**
 * The step of `operationId`: the name without its attempt. A workflow ID or a step may hold colons,
 * so only the last field is read. An operation of any other form is a step of its own.
 *
 * @internal Exported for its test, which holds it to the identifiers a real Weft retry makes.
 */
export function stepOf(operationId: string): string {
  const attempt = operationId.startsWith(ATTEMPT_PREFIX) ? /^(.+):\d+$/s.exec(operationId) : null;
  return attempt?.[1] ?? operationId;
}

/** The one marker of a step. */
export function modelStepKey(operationId: string): string {
  return `${MODEL_STEP_KEY_PREFIX}${stepOf(operationId)}`;
}

/** The marker's bytes, which name the operation that holds the step. */
export function encodeModelStep(operationId: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ version: 1, operationId }));
}
