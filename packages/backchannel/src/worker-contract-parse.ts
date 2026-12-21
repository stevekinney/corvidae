import { z } from 'zod';

import {
  DUPLICATE,
  LOCAL_PATH,
  SECRET,
  WORKER_CONTRACT_VERSION,
} from './worker-contract-schemas.ts';

const MAXIMUM_ISSUES = 20;
const MAXIMUM_INPUT_DEPTH = 8;
const MAXIMUM_INPUT_NODES = 4096;
const MAXIMUM_INPUT_ARRAY = 1024;

/** Closed vocabulary of why a payload was rejected. It carries no input text. */
export type WorkerContractIssueCode =
  | 'not_an_object'
  | 'unsafe_shape'
  | 'invalid_version'
  | 'unsupported_version'
  | 'unknown_key'
  | 'duplicate'
  | 'out_of_range'
  | 'too_long'
  | 'too_many'
  | 'secret_shaped'
  | 'local_path'
  | 'invalid_value';

/** One rejection. `path` names schema-defined keys and array positions only, never input keys. */
export type WorkerContractIssue = Readonly<{
  code: WorkerContractIssueCode;
  path: readonly (string | number)[];
}>;

/** The result of a strict parse. A failure carries codes and paths and never echoes a value. */
export type WorkerContractParseResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; issues: readonly WorkerContractIssue[] }>;

type Copied = Readonly<{ value: unknown }> | undefined;
type Budget = { nodes: number };

function ownDataValue(owner: object, key: string | number): Copied {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (!descriptor || !('value' in descriptor)) return undefined;
  return { value: descriptor.value as unknown };
}

function copyArray(value: unknown[], depth: number, budget: Budget): Copied {
  if (Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  if (value.length > MAXIMUM_INPUT_ARRAY || Reflect.ownKeys(value).length !== value.length + 1) {
    return undefined;
  }
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = ownDataValue(value, index);
    const item = entry && copyValue(entry.value, depth + 1, budget);
    if (!item) return undefined;
    result.push(item.value);
  }
  return { value: result };
}

function copyObject(value: object, depth: number, budget: Budget): Copied {
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return undefined;
    const entry = ownDataValue(value, key);
    const item = entry && copyValue(entry.value, depth + 1, budget);
    if (!item || !Object.getOwnPropertyDescriptor(value, key)?.enumerable) return undefined;
    Object.defineProperty(result, key, {
      value: item.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { value: result };
}

function copyValue(value: unknown, depth: number, budget: Budget): Copied {
  budget.nodes += 1;
  if (budget.nodes > MAXIMUM_INPUT_NODES || depth > MAXIMUM_INPUT_DEPTH) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return { value };
  if (typeof value === 'number') return Number.isFinite(value) ? { value } : undefined;
  if (typeof value !== 'object') return undefined;
  return Array.isArray(value) ? copyArray(value, depth, budget) : copyObject(value, depth, budget);
}

type Snapshot =
  | Readonly<{ ok: true; value: object }>
  | Readonly<{ ok: false; code: 'not_an_object' | 'unsafe_shape' }>;

/**
 * Copies an untrusted value into plain null-prototype data, reading own enumerable data
 * properties only. Inherited values, accessors, symbols, exotic prototypes and oversized or
 * deeply nested input are refused before any schema runs.
 */
function snapshotOwnData(input: unknown): Snapshot {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'not_an_object' };
  }
  const copied = copyValue(input, 0, { nodes: 0 });
  return copied ? { ok: true, value: copied.value as object } : { ok: false, code: 'unsafe_shape' };
}

const CUSTOM_CODES = new Map<string, WorkerContractIssueCode>([
  [SECRET, 'secret_shaped'],
  [DUPLICATE, 'duplicate'],
  [LOCAL_PATH, 'local_path'],
]);

function issueCode(issue: z.core.$ZodIssue): WorkerContractIssueCode {
  if (issue.code === 'unrecognized_keys') return 'unknown_key';
  if (issue.code === 'too_big') {
    if (issue.origin === 'string') return 'too_long';
    return issue.origin === 'array' ? 'too_many' : 'out_of_range';
  }
  if (issue.code === 'too_small') {
    return issue.origin === 'string' ? 'invalid_value' : 'out_of_range';
  }
  if (issue.code === 'custom') return CUSTOM_CODES.get(issue.message ?? '') ?? 'invalid_value';
  return 'invalid_value';
}

/**
 * Parses an untrusted value against a schema. The version is read first, from an own property, so
 * a payload from another major version is reported as unsupported rather than as unknown keys.
 */
export function parseStrict<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): WorkerContractParseResult<z.output<Schema>> {
  const snapshot = snapshotOwnData(input);
  if (!snapshot.ok) return { ok: false, issues: [{ code: snapshot.code, path: [] }] };
  const version = Object.getOwnPropertyDescriptor(snapshot.value, 'version')?.value as unknown;
  if (version !== WORKER_CONTRACT_VERSION) {
    const code = Number.isInteger(version) ? 'unsupported_version' : 'invalid_version';
    return { ok: false, issues: [{ code, path: ['version'] }] };
  }
  const parsed = schema.safeParse(snapshot.value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = parsed.error.issues.slice(0, MAXIMUM_ISSUES).map((issue) => ({
    code: issueCode(issue),
    path: issue.path.filter((segment): segment is string | number => typeof segment !== 'symbol'),
  }));
  return { ok: false, issues };
}
