import { artifactReferenceProblem, MAXIMUM_ARTIFACT_REFERENCE_BYTES } from './cleanup-steps.ts';
import { ResourceDeclarationError } from './resource-declaration.ts';

/**
 * The longest environment reference, in UTF-8 bytes: the bound of an artifact reference (COR-3095),
 * which is enough for an image name with a digest.
 */
export const MAXIMUM_ENVIRONMENT_REF_BYTES = MAXIMUM_ARTIFACT_REFERENCE_BYTES;

/**
 * Why an environment reference is unusable, or `undefined` when it is fine. It never names the
 * value, so a reference that held a secret cannot reach a log through the problem text. The rules
 * are an artifact reference's (a string, not empty, no control or broken character, at most 1,024
 * UTF-8 bytes) and a reference of nothing but whitespace is refused too.
 */
export function environmentRefProblem(value: unknown): string | undefined {
  const problem = artifactReferenceProblem(value);
  if (problem !== undefined) return problem;
  if ((value as string).trim().length === 0) return 'must not be only whitespace';
  return undefined;
}

/** The two launch fields that name an environment, read once and not yet validated. */
export type EnvironmentDeclarations = {
  readonly environmentRef?: unknown;
  readonly restoreFrom?: unknown;
};

const ENVIRONMENT_FIELDS = [
  ['environmentRef', 'invalid-environment-ref'],
  ['restoreFrom', 'invalid-checkpoint'],
] as const;

/**
 * Read `environmentRef` and `restoreFrom` off a launch exactly once. Each must be an own data
 * property, so the value that is validated, verified and recorded cannot change between those
 * steps: an accessor and an inherited value are refused unread, and so is a `__proto__` key a
 * parsed document may carry. An explicit `undefined` reads as absent. Throws
 * `ResourceDeclarationError`, naming the field and never the value.
 */
export function readEnvironmentDeclarations(launch: object): EnvironmentDeclarations {
  if (Object.hasOwn(launch, '__proto__')) {
    throw new ResourceDeclarationError(
      'invalid-environment-ref',
      'launch.__proto__',
      'is not a launch field',
    );
  }
  const declarations: { environmentRef?: unknown; restoreFrom?: unknown } = {};
  for (const [name, code] of ENVIRONMENT_FIELDS) {
    if (!Object.hasOwn(launch, name)) {
      if (name in launch) throw new ResourceDeclarationError(code, name, 'must be an own property');
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(launch, name);
    if (descriptor === undefined || !('value' in descriptor)) {
      throw new ResourceDeclarationError(code, name, 'must be a data property');
    }
    if (descriptor.value !== undefined) declarations[name] = descriptor.value;
  }
  return declarations;
}

/**
 * Validate an environment reference (OC-10): an opaque, host-defined string, such as an image digest,
 * that the host verifies and the packages never interpret. Throws `ResourceDeclarationError`
 * (`invalid-environment-ref`) naming `path` and never the value, and returns the string.
 */
export function parseEnvironmentRef(value: unknown, path = 'environmentRef'): string {
  const problem = environmentRefProblem(value);
  if (problem !== undefined) {
    throw new ResourceDeclarationError('invalid-environment-ref', path, problem);
  }
  return value as string;
}
