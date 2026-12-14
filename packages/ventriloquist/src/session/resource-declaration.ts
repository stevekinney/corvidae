/**
 * Which declaration was refused: the launch's mounts, its limits, a session's cleanup steps, a
 * step's or checkpoint's artifact references, its environment reference, or a checkpoint descriptor.
 */
export type ResourceDeclarationErrorCode =
  | 'invalid-mounts'
  | 'invalid-limits'
  | 'invalid-cleanup-steps'
  | 'invalid-artifact-references'
  | 'invalid-environment-ref'
  | 'invalid-checkpoint';

/**
 * A refusal the caller can classify by `code`. The message names the field that failed and never
 * its value, so a declaration that held a secret or a host path cannot reach a log through it.
 */
export class ResourceDeclarationError extends Error {
  /** Which kind of declaration was refused. */
  readonly code: ResourceDeclarationErrorCode;
  /** The path of the field that failed, such as `mounts[1].target`. */
  readonly field: string;

  constructor(code: ResourceDeclarationErrorCode, field: string, problem: string) {
    super(`${field}: ${problem}`);
    this.name = 'ResourceDeclarationError';
    this.code = code;
    this.field = field;
  }
}

/**
 * Read the named own data properties of a plain object once, refusing a field the schema does not
 * name (a `__proto__` key included), a symbol key, an accessor and an explicit `undefined`, so the
 * caller cannot change a value between its check and its use. Optional fields that are absent are
 * absent from the result.
 */
export function readPlainFields(
  value: unknown,
  path: string,
  code: ResourceDeclarationErrorCode,
  required: readonly string[],
  optional: readonly string[] = [],
): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ResourceDeclarationError(code, path, 'must be an object');
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ResourceDeclarationError(code, path, 'must be a plain object');
  }
  const fields = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !(required.includes(key) || optional.includes(key))) {
      throw new ResourceDeclarationError(code, path, 'has a field the schema does not name');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor)) {
      throw new ResourceDeclarationError(code, `${path}.${key}`, 'must be a data property');
    }
    if (descriptor.value === undefined) {
      throw new ResourceDeclarationError(code, `${path}.${key}`, 'must not be undefined');
    }
    fields.set(key, descriptor.value);
  }
  for (const key of required) {
    if (!fields.has(key)) throw new ResourceDeclarationError(code, `${path}.${key}`, 'is required');
  }
  return fields;
}

/** Copy an array's elements once, refusing a value that is not an array or is longer than `maximum`. */
export function readPlainList(
  value: unknown,
  path: string,
  code: ResourceDeclarationErrorCode,
  maximum: number,
): unknown[] {
  if (!Array.isArray(value)) throw new ResourceDeclarationError(code, path, 'must be an array');
  if (value.length > maximum) {
    throw new ResourceDeclarationError(code, path, `has more than ${maximum} entries`);
  }
  const items: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) items.push(value[index]);
  return items;
}
