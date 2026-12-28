import { describeDuration } from '@lostgradient/duration-field/components/duration-field/duration-units.ts';
import {
  compileInterpreted,
  dedupeInterpreterErrors,
  InterpreterUnavailableError,
  stripPointerHash,
  type InterpreterCompiled,
  type InterpreterError,
  type InterpreterKnownDraft,
} from '@lostgradient/foundation/utilities/json-schema-interpreter.ts';
import {
  isMillisecondsField,
  isRecord,
  pathKey,
  type JsonSchemaObject,
} from './schema-form-model.ts';

export type SchemaFormValidationIssue = {
  path: string[];
  message: string;
};

export type SchemaFormValidationResult =
  | { valid: true; value: unknown; issues: [] }
  | { valid: false; value: unknown; issues: SchemaFormValidationIssue[] };

const validatorCache = new WeakMap<JsonSchemaObject, Promise<InterpreterCompiled>>();

/**
 * Checks `value` against a JSON Schema the way {@link SchemaForm} does before it submits, and
 * returns every issue with its path. `format` is not asserted. A host that draws its own control
 * for a schema uses this to hold that control's answer to the same rules.
 */
export async function validateSchemaValue(
  schema: JsonSchemaObject,
  value: unknown,
): Promise<SchemaFormValidationResult> {
  if (!isRecord(schema)) {
    return validationFailure(value, 'SchemaForm only accepts JSON Schema objects.');
  }

  if (isLegacyStandardSchema(schema)) {
    return validationFailure(value, 'SchemaForm only accepts JSON Schema objects.');
  }

  return validateJsonSchemaValue(withSecretReferences(schema), value);
}

/** The keywords whose values are data, not schemas, so a `secret: true` inside one is no marker. */
const VALUE_KEYWORDS: ReadonlySet<string> = new Set(['default', 'examples', 'const', 'enum']);

/** The keywords whose value maps a name to a schema, so a name there is a field, never a keyword. */
const SCHEMA_MAPS: ReadonlySet<string> = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]);

/** What a secret field holds in place of a string: a reference to a saved secret, and nothing else. */
const SECRET_REFERENCE_SCHEMA = {
  type: 'object',
  properties: { $secret: { type: 'string', minLength: 1 } },
  required: ['$secret'],
  additionalProperties: false,
} as const;

const referenceSchemas = new WeakMap<JsonSchemaObject, JsonSchemaObject>();

/**
 * `schema` with each string marked `secret: true` replaced by the reference it holds,
 * `{ "$secret": key }` (the form never holds the text of a secret). The same schema object answers
 * the same result, so the validator cache keeps working.
 */
export function withSecretReferences(schema: JsonSchemaObject): JsonSchemaObject {
  const known = referenceSchemas.get(schema);
  if (known !== undefined) return known;
  const rewritten = rewriteSecrets(schema, 0);
  const result = isRecord(rewritten) ? rewritten : schema;
  referenceSchemas.set(schema, result);
  return result;
}

function rewriteSecrets(node: unknown, depth: number): unknown {
  if (depth > 64) return node;
  if (Array.isArray(node)) {
    const items = node.map((entry) => rewriteSecrets(entry, depth + 1));
    return items.some((entry, index) => entry !== node[index]) ? items : node;
  }
  if (!isRecord(node)) return node;
  if (node['secret'] === true && node['type'] === 'string') {
    // What bounds a string's text does not bound a reference.
    const {
      secret: _marker,
      type: _type,
      minLength: _minimum,
      maxLength: _maximum,
      pattern: _pattern,
      format: _format,
      ...rest
    } = node;
    return { ...rest, ...SECRET_REFERENCE_SCHEMA };
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [member, child] of Object.entries(node)) {
    // A schema map is read by its values first: a property named `default` or `enum` is a field,
    // not the keyword, so its secret is rewritten like any other.
    const rewritten = SCHEMA_MAPS.has(member)
      ? rewriteSchemaMap(child, depth + 1)
      : VALUE_KEYWORDS.has(member)
        ? child
        : rewriteSecrets(child, depth + 1);
    if (rewritten !== child) changed = true;
    next[member] = rewritten;
  }
  return changed ? next : node;
}

/** A map of names to schemas (`properties` and the like) with each schema's secrets rewritten. */
function rewriteSchemaMap(map: unknown, depth: number): unknown {
  if (!isRecord(map)) return rewriteSecrets(map, depth);
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(map)) {
    const rewritten = rewriteSecrets(schema, depth + 1);
    if (rewritten !== schema) changed = true;
    next[name] = rewritten;
  }
  return changed ? next : map;
}

async function validateJsonSchemaValue(
  schema: JsonSchemaObject,
  value: unknown,
): Promise<SchemaFormValidationResult> {
  let compiled: InterpreterCompiled;
  try {
    compiled = await validatorForSchema(schema);
  } catch (error) {
    if (error instanceof InterpreterUnavailableError) {
      return validationFailure(
        value,
        'The validator could not load. Reload the page, then answer again: what you typed here will be lost.',
      );
    }
    return validationFailure(value, readableSchemaError(error));
  }

  // A schema that doesn't compile (bad keyword shape, unresolved $ref, …)
  // is a schema-authoring problem, not a data-validation failure — surface
  // it as a root issue, matching Ajv's compile() throwing.
  const compileErrors = dedupeInterpreterErrors([...compiled.schemaErrors, ...compiled.refErrors]);
  if (compileErrors.length > 0) {
    return validationFailure(value, readableSchemaError(new Error(compileErrors[0]?.message)));
  }

  const result = compiled.validate(value);
  if (result.valid) return { valid: true, value, issues: [] };
  return { valid: false, value, issues: interpreterIssues(result.errors, schema) };
}

function validationFailure(value: unknown, message: string): SchemaFormValidationResult {
  return {
    valid: false,
    value,
    issues: [{ path: [], message }],
  };
}

function isLegacyStandardSchema(schema: JsonSchemaObject): boolean {
  const standard = schema['~standard'];
  return isRecord(standard) && standard['version'] === 1;
}

function readableSchemaError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (message.startsWith('Invalid JSON Schema')) return message;
  return message === '' ? 'Invalid JSON Schema.' : `Invalid JSON Schema: ${message}`;
}

function validatorForSchema(schema: JsonSchemaObject): Promise<InterpreterCompiled> {
  const cached = validatorCache.get(schema);
  if (cached) return cached;

  const promise = createValidator(schema)
    .then((compiled) => {
      // A schema that fails to compile (bad keyword shape, unresolved
      // $ref, …) is retried on every call rather than cached — the schema
      // object may be actively mutated in place by its owner (see "does
      // not cache failed JSON Schema compilation attempts" below), and a
      // cached failure would otherwise survive that mutation.
      if (compiled.schemaErrors.length > 0 || compiled.refErrors.length > 0) {
        validatorCache.delete(schema);
      }
      return compiled;
    })
    .catch((error: unknown) => {
      validatorCache.delete(schema);
      throw error;
    });
  validatorCache.set(schema, promise);
  return promise;
}

function createValidator(schema: JsonSchemaObject): Promise<InterpreterCompiled> {
  // SchemaForm has never registered ajv-formats — `format` has always been
  // a recognised-but-unenforced keyword here (unlike JsonSchemaEditor,
  // which does register it). `formats: false` keeps that exact behaviour
  // rather than newly asserting formats as a side effect of moving both
  // components onto one shared interpreter.
  return compileInterpreted(schema, jsonSchemaDraft(schema), { formats: false });
}

function jsonSchemaDraft(schema: JsonSchemaObject): InterpreterKnownDraft {
  const id = schema['$schema'];
  if (typeof id !== 'string') return '2020-12';
  if (id.includes('draft-07')) return 'draft-07';
  if (id.includes('2019-09')) return '2019-09';
  return '2020-12';
}

function interpreterIssues(
  errors: readonly InterpreterError[],
  schema: JsonSchemaObject,
): SchemaFormValidationIssue[] {
  return errors.map((error) => ({
    path: interpreterErrorPath(error),
    message: readableInterpreterMessage(error, schema),
  }));
}

/** True for a top-level property that holds a duration in milliseconds (the duration test). */
function isDurationProperty(error: InterpreterError, schema: JsonSchemaObject): boolean {
  const path = interpreterErrorPath(error);
  const properties = schema['properties'];
  const key = path[0];
  if (path.length !== 1 || key === undefined) return false;
  if (!isRecord(properties) || !Object.hasOwn(properties, key)) return false;
  const property = properties[key];
  return isRecord(property) && isMillisecondsField(property, key);
}

/**
 * Words a bound for a top-level duration property as a length of time, so `timeoutMs` below its
 * minimum reads "must be at least 1 second" and not "must be at least 1000". Only a top-level key
 * is looked up: that is where a form's durations are, and the duration test needs the key.
 */
function boundValue(error: InterpreterError, schema: JsonSchemaObject, bound: unknown): string {
  if (typeof bound !== 'number' || !isDurationProperty(error, schema)) return String(bound);
  return describeDuration(bound);
}

function readableInterpreterMessage(error: InterpreterError, schema: JsonSchemaObject): string {
  const fieldName = interpreterErrorPath(error).at(-1) ?? 'Value';
  // The unit is in the key ("timeoutMs"), not in what a person calls the field.
  const label = humanizeFieldName(
    isDurationProperty(error, schema) ? fieldName.replace(DURATION_KEY_SUFFIX, '') : fieldName,
  );

  if (error.code === 'required-property-error') return `${label} is required.`;
  if (error.code === 'min-length-error') {
    // An empty value is a missing one, whatever the minimum: "is too short" for a blank required
    // field sends a person looking for what to add.
    return error.data['length'] === 0 ? `${label} is required.` : `${label} is too short.`;
  }
  if (error.code === 'max-length-error') return `${label} is too long.`;
  if (error.code === 'minimum-error') {
    return `${label} must be at least ${boundValue(error, schema, error.data['minimum'])}.`;
  }
  if (error.code === 'maximum-error') {
    return `${label} must be at most ${boundValue(error, schema, error.data['maximum'])}.`;
  }
  if (error.code === 'type-error') return `${label} must be ${String(error.data['expected'])}.`;

  return error.message || 'Invalid value';
}

const DURATION_KEY_SUFFIX = /(?:Ms|_ms|Milliseconds|_milliseconds)$/;

function humanizeFieldName(name: string): string {
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (character) => character.toUpperCase());
}

function interpreterErrorPath(error: InterpreterError): string[] {
  const parentPath = jsonPointerToPath(stripPointerHash(error.pointer));
  if (error.code !== 'required-property-error') return parentPath;

  const missingProperty = error.data['key'];
  return typeof missingProperty === 'string' ? [...parentPath, missingProperty] : parentPath;
}

export function jsonPointerToPath(pointer: string): string[] {
  if (pointer === '') return [];
  return pointer
    .slice(1)
    .split('/')
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

export function issuesByPath(issues: readonly SchemaFormValidationIssue[]): Record<string, string> {
  const grouped: Record<string, string> = {};
  for (const issue of issues) {
    const key = pathKey(issue.path);
    if (!Object.hasOwn(grouped, key)) grouped[key] = issue.message;
  }
  return grouped;
}

export function parseJsonDraft(
  path: string[],
  text: string,
): { ok: true; value: unknown } | { ok: false; issue: SchemaFormValidationIssue } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return {
      ok: false,
      issue: {
        path,
        message: error instanceof Error ? error.message : 'Invalid JSON',
      },
    };
  }
}

export function serializeValidatedValue(
  value: unknown,
): { ok: true; value: string } | { ok: false; issue: SchemaFormValidationIssue } {
  try {
    const serialized = JSON.stringify(value, schemaFormJsonReplacer);
    if (serialized === undefined) {
      throw new TypeError('Validated value is not JSON serializable.');
    }
    return { ok: true, value: serialized };
  } catch (error) {
    return {
      ok: false,
      issue: {
        path: [],
        message:
          error instanceof Error ? error.message : 'Validated value is not JSON serializable',
      },
    };
  }
}

function schemaFormJsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('Validated value contains a non-finite number.');
  }
  if (typeof value === 'bigint') {
    throw new TypeError('Validated value contains a bigint, which is not JSON serializable.');
  }
  return value;
}

export function readSchemaFormData(formData: FormData, name = 'value'): unknown {
  const raw = formData.get(name);
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
