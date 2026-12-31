import { humanizeIdentifier } from '@lostgradient/foundation/utilities/humanize-identifier.ts';
import { ownEntry } from '@lostgradient/tokens/own-entry';
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonSchemaObject = Record<string, unknown>;

/**
 * How a schema property is rendered. `enumArray`, `tags`, `record` and `choice` are the shapes that
 * used to fall back to a raw JSON textarea (or a generic array/object editor); the narrow schema
 * rule that selects each one is documented in the README.
 */
export const SCHEMA_FORM_FIELD_KINDS = [
  'string',
  'number',
  'integer',
  'boolean',
  'enum',
  'enumArray',
  'tags',
  'record',
  'choice',
  'array',
  'object',
  'json',
  /**
   * A string marked `secret: true`: a reference to a saved secret, `{ "$secret": key }`, chosen from
   * the host's list of keys. It never holds a value, so no text control is drawn for it.
   */
  'secret',
] as const;

export type SchemaFormFieldKind = (typeof SCHEMA_FORM_FIELD_KINDS)[number];

export type SchemaFormOption = {
  label: string;
  value: JsonPrimitive;
  encodedValue: string;
};

export type SchemaFormField = {
  kind: SchemaFormFieldKind;
  key: string;
  path: string[];
  label: string;
  required: boolean;
  description?: string;
  schema: JsonSchemaObject;
  /**
   * Child fields of an `object`. For a `choice` they are its two branches: the literal branch
   * first, then the object branch. Every branch shares the choice's own `path`.
   */
  fields: SchemaFormField[];
  /** Selectable values of an `enum`, or of the items of an `enumArray`. */
  options: SchemaFormOption[];
  item?: SchemaFormField;
  /** Set on a `number` or `integer` field that holds a duration, stored in milliseconds. */
  unit?: 'milliseconds';
  /** Set on an optional `enum` field that starts unset and offers an empty choice to clear it. */
  clearable?: true;
  /**
   * Set on a `number`, `integer` or `enum` field whose schema also allows `null` (`type: [..,
   * "null"]`, or an `anyOf` or `oneOf` of the field and `{ "type": "null" }`). Clearing the field
   * sets an explicit `null`, which is not the same value as a property that is missing.
   */
  nullable?: true;
};

/**
 * The property-name suffixes that mark a numeric field as a duration in milliseconds, in addition
 * to `format: "duration-ms"`: `timeoutMs`, `retry_ms` and `elapsedMilliseconds`.
 */
export const MILLISECONDS_NAME_PATTERN = /(?:[a-z0-9]Ms|_ms|[a-z0-9]Milliseconds|_milliseconds)$/;

export type SchemaFormModel = {
  field: SchemaFormField;
  sourceSchema: JsonSchemaObject;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isJsonSchemaObject(value: unknown): value is JsonSchemaObject {
  return isRecord(value);
}

/** How the model reads a schema. */
export type SchemaFormModelOptions = {
  /**
   * Whether an array whose items are objects is one raw JSON field (`json`) instead of a list of
   * item groups with Add and Remove. A page that asks for an input uses it, because rows of nested
   * groups are harder to read and fill than the JSON they stand for.
   */
  readonly objectArraysAsJson?: boolean;
  /**
   * Whether an optional choice with no default starts unset and can be cleared (`clearable`),
   * instead of starting on its first option. The `setting-rows` variant uses it, because a setting
   * a person never set is not the same as the first thing it could be set to.
   */
  readonly optionalEnumsUnset?: boolean;
};

/** How the model reads a schema for a variant of the form. */
export function modelOptionsForVariant(
  variant: 'default' | 'input' | 'setting-rows' | undefined,
): SchemaFormModelOptions {
  return {
    objectArraysAsJson: variant === 'input' || variant === 'setting-rows',
    optionalEnumsUnset: variant === 'setting-rows',
  };
}

/** A property key in words as a setting row reads it, in sentence case: `baseURL` is "Base URL". */
export function sentenceCaseLabel(key: string): string {
  return humanizeIdentifier(key, { casing: 'sentence' });
}

export function createSchemaFormModel(
  schema: JsonSchemaObject,
  options: SchemaFormModelOptions = {},
): SchemaFormModel {
  return {
    field: fieldFromJsonSchema(schema, [], 'value', true, options),
    sourceSchema: schema,
  };
}

function fieldFromJsonSchema(
  schema: unknown,
  path: string[],
  key: string,
  required: boolean,
  modelOptions: SchemaFormModelOptions = {},
): SchemaFormField {
  if (!isRecord(schema)) {
    return baseField('json', {}, path, key, required);
  }

  // A field that is a value or `null` is drawn as the value, and it starts as, and is set back to,
  // `null`: an empty control stands for it where there is one, and a choice or a clear action does
  // where there is not. A shape that has neither is raw JSON, where `null` is typed.
  const withoutNull = withoutNullAlternative(schema);
  const normalizedSchema = withoutNull ?? schema;
  const nullable = withoutNull !== undefined || typeAllowsNull(normalizedSchema);
  const field = fieldOfSchema(normalizedSchema, nullable, path, key, required, modelOptions);
  if (!nullable || field.nullable === true || NULL_UNCHANGED_KINDS.has(field.kind)) return field;
  if (holdsNullAsItsOwnValue(field)) return { ...field, nullable: true };
  return { ...baseField('json', normalizedSchema, path, key, required), nullable: true };
}

/** The kinds that hold `null` as a value of their own when their schema allows it. */
const NULLABLE_KINDS: ReadonlySet<SchemaFormFieldKind> = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'tags',
  'enumArray',
]);

/** The kinds of item a list may hold and still be set back to `null` by a Clear action. */
const SIMPLE_ITEM_KINDS: ReadonlySet<SchemaFormFieldKind> = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'enum',
]);

/**
 * Whether a field has a control that can stand for `null`: an empty control, a choice or a Clear
 * action. An object needs fields to draw, and a list needs items a list control can edit.
 */
function holdsNullAsItsOwnValue(field: SchemaFormField): boolean {
  if (field.kind === 'object') return field.fields.length > 0;
  if (field.kind === 'array')
    return field.item !== undefined && SIMPLE_ITEM_KINDS.has(field.item.kind);
  return NULLABLE_KINDS.has(field.kind);
}

/** The kinds that already offer `null` in their own way: an option, or a reference to a secret. */
const NULL_UNCHANGED_KINDS: ReadonlySet<SchemaFormFieldKind> = new Set(['enum', 'secret', 'json']);

function fieldOfSchema(
  normalizedSchema: JsonSchemaObject,
  nullable: boolean,
  path: string[],
  key: string,
  required: boolean,
  modelOptions: SchemaFormModelOptions,
): SchemaFormField {
  // A string marked `secret: true` is a reference to a saved secret, never a text value.
  if (normalizedSchema['secret'] === true && schemaTypeOf(normalizedSchema) === 'string') {
    return baseField('secret', normalizedSchema, path, key, required);
  }
  const options = enumOptions(normalizedSchema);
  if (options.length > 0) {
    // An enum that lists `null` already offers it as an option; any other one clears to `null`.
    const clearsToNull = nullable && !options.some((option) => option.value === null);
    const clearable =
      clearsToNull ||
      (modelOptions.optionalEnumsUnset === true && !required && !('default' in normalizedSchema));
    return {
      ...baseField('enum', normalizedSchema, path, key, required),
      options,
      ...(clearable ? { clearable: true as const } : {}),
      ...(clearsToNull ? { nullable: true as const } : {}),
    };
  }

  const choiceBranches = choiceBranchSchemas(normalizedSchema);
  if (choiceBranches) {
    const parentTitle = path.length === 0 ? undefined : fieldLabel(normalizedSchema, key);
    const branchField = (branch: JsonSchemaObject, sibling: JsonSchemaObject) =>
      fieldFromJsonSchema(
        {
          ...branch,
          title: branchTitle(branch, sibling, parentTitle),
          // A `const` branch is a one-option enum.
          ...('const' in branch ? { enum: [branch['const']] } : {}),
        },
        path,
        key,
        required,
        modelOptions,
      );
    return {
      ...baseField('choice', normalizedSchema, path, key, required),
      fields: [
        branchField(choiceBranches.literal, choiceBranches.object),
        branchField(choiceBranches.object, choiceBranches.literal),
      ],
    };
  }

  const schemaType = schemaTypeOf(normalizedSchema);
  const schemaProperties = normalizedSchema['properties'];
  if (isStringRecordSchema(normalizedSchema)) {
    return baseField('record', normalizedSchema, path, key, required);
  }
  if (schemaType === 'object' || isRecord(schemaProperties)) {
    const requiredProperties = requiredPropertyNames(normalizedSchema);
    const properties = isRecord(schemaProperties) ? schemaProperties : {};
    const fields = Object.entries(properties).map(([propertyKey, propertySchema]) =>
      fieldFromJsonSchema(
        propertySchema,
        [...path, propertyKey],
        propertyKey,
        requiredProperties.has(propertyKey),
        modelOptions,
      ),
    );
    return { ...baseField('object', normalizedSchema, path, key, required), fields };
  }

  if (schemaType === 'array') {
    const schemaItems = normalizedSchema['items'];
    const itemSchema = isRecord(schemaItems) ? schemaItems : {};
    const itemOptions = enumOptions(itemSchema);
    if (itemOptions.length > 0) {
      return {
        ...baseField('enumArray', normalizedSchema, path, key, required),
        options: itemOptions,
      };
    }
    if (schemaTypeOf(itemSchema) === 'string') {
      const stringItem = fieldFromJsonSchema(
        itemSchema,
        [...path, '0'],
        'item',
        true,
        modelOptions,
      );
      return { ...baseField('tags', normalizedSchema, path, key, required), item: stringItem };
    }
    if (modelOptions.objectArraysAsJson === true && schemaTypeOf(itemSchema) === 'object') {
      return baseField('json', normalizedSchema, path, key, required);
    }
    const item = fieldFromJsonSchema(itemSchema, [...path, '0'], 'item', true, modelOptions);
    return { ...baseField('array', normalizedSchema, path, key, required), item };
  }

  const fieldKind = fieldKindForSchemaType(schemaType);
  if (fieldKind) {
    const field = baseField(fieldKind, normalizedSchema, path, key, required);
    if (fieldKind === 'number' || fieldKind === 'integer') {
      if (isMillisecondsField(normalizedSchema, key)) {
        field.unit = 'milliseconds';
        // The unit is in the field's control, so the name does not carry it: `timeoutMilliseconds`
        // is "Timeout", unless the schema names the field itself.
        const named = normalizedSchema['title'];
        const bare = key.replace(DURATION_NAME_SUFFIX, '');
        if (bare !== '' && !(typeof named === 'string' && named.trim().length > 0)) {
          field.label = sentenceCaseLabel(bare);
        }
      }
    }
    if (nullable) field.nullable = true;
    return field;
  }

  return baseField('json', normalizedSchema, path, key, required);
}

/**
 * True when a numeric property is a duration in milliseconds: it says so with `format:
 * "duration-ms"` or `unit: "milliseconds"`, or its name ends in `Ms`, `_ms` or `Milliseconds`.
 */
export function isMillisecondsField(schema: JsonSchemaObject, key: string): boolean {
  return (
    schema['format'] === 'duration-ms' ||
    schema['unit'] === 'milliseconds' ||
    MILLISECONDS_NAME_PATTERN.test(key)
  );
}

/**
 * A record is a property-less object whose `additionalProperties` is exactly `{ type: "string" }`
 * (headers, environment variables, labels). Anything wider keeps its existing rendering.
 */
function isStringRecordSchema(schema: JsonSchemaObject): boolean {
  if (schemaTypeOf(schema) !== 'object') return false;
  const properties = schema['properties'];
  if (isRecord(properties) && Object.keys(properties).length > 0) return false;
  const additional = schema['additionalProperties'];
  return isRecord(additional) && additional['type'] === 'string' && !('enum' in additional);
}

/**
 * The alternatives of a union, from its `anyOf` or its `oneOf`. A schema that holds both is no
 * union this form reads, and neither is one whose alternatives are not an array.
 */
function unionAlternatives(schema: JsonSchemaObject): readonly unknown[] | undefined {
  const anyOf = schema['anyOf'];
  const oneOf = schema['oneOf'];
  if (anyOf !== undefined && oneOf !== undefined) return undefined;
  const alternatives = anyOf ?? oneOf;
  return Array.isArray(alternatives) ? (alternatives as unknown[]) : undefined;
}

/** Whether `type` is a list of types that includes `"null"`. */
function typeAllowsNull(schema: JsonSchemaObject): boolean {
  const type = schema['type'];
  return Array.isArray(type) && type.includes('null');
}

/**
 * The schema of a field whose union is that field and `{ "type": "null" }`, drawn as the field
 * with the union's own keywords (`description`, `default`) laid over it, or `undefined` for any
 * other schema. The form validates the schema it was given, so this view never decides what is
 * valid; what the field does about `null` is decided by its kind (`fieldFromJsonSchema`).
 */
function withoutNullAlternative(schema: JsonSchemaObject): JsonSchemaObject | undefined {
  const alternatives = unionAlternatives(schema);
  if (alternatives === undefined || alternatives.length !== 2) return undefined;
  const isNull = (branch: unknown): boolean => isRecord(branch) && branch['type'] === 'null';
  const [first, second] = alternatives;
  if (isNull(first) === isNull(second)) return undefined;
  const branch = isNull(first) ? second : first;
  if (!isRecord(branch)) return undefined;
  const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = schema;
  const view = { ...branch, ...rest };
  return view['secret'] === true ? undefined : view;
}

/** A choice is a union of exactly one primitive alternative and one object alternative with `properties`. */
function choiceBranchSchemas(
  schema: JsonSchemaObject,
): { literal: JsonSchemaObject; object: JsonSchemaObject } | undefined {
  if (isRecord(schema['properties'])) return undefined;
  const branches = unionAlternatives(schema);
  if (branches === undefined || branches.length !== 2) return undefined;
  const [first, second] = branches;
  if (!isRecord(first) || !isRecord(second)) return undefined;
  const literal = [first, second].find(isLiteralBranch);
  const object = [first, second].find(isObjectBranch);
  if (!literal || !object) return undefined;
  return { literal, object };
}

function isObjectBranch(branch: JsonSchemaObject): boolean {
  const properties = branch['properties'];
  return (
    schemaTypeOf(branch) === 'object' && isRecord(properties) && Object.keys(properties).length > 0
  );
}

function isLiteralBranch(branch: JsonSchemaObject): boolean {
  if ('const' in branch) return isJsonPrimitive(branch['const']);
  if (enumOptions(branch).length > 0) return true;
  const type = schemaTypeOf(branch);
  return type === 'string' || type === 'number' || type === 'integer' || type === 'boolean';
}

/** The unit a duration's name ends in, which its control shows instead. */
export const DURATION_NAME_SUFFIX = /(?:Ms|_ms|Milliseconds|_milliseconds)$/;

/** The longest description a person reads as a name, where a choice's alternative has no title. */
const SHORT_DESCRIPTION_LENGTH = 32;

/** What a literal says in words: `keep-all` is "Keep all", and `false` beside an object is "Off". */
function literalLabel(value: unknown, sibling: JsonSchemaObject): string {
  if (value === false) return isObjectBranch(sibling) ? 'Off' : 'No';
  if (value === true) return isObjectBranch(sibling) ? 'On' : 'Yes';
  if (value === null) return 'None';
  if (typeof value === 'string') return humanizeIdentifier(value, { casing: 'sentence' });
  return typeof value === 'number' ? String(value) : (JSON.stringify(value) ?? '');
}

/**
 * The words of one alternative of a choice, as a person reads it, never a JSON type name: its
 * title, else a literal in words, else its short description, else what it holds in plain terms.
 * An object with no title is the field's own title when the field has one, else "Custom".
 */
function branchTitle(
  branch: JsonSchemaObject,
  sibling: JsonSchemaObject,
  parentTitle: string | undefined,
): string {
  const title = branch['title'];
  if (typeof title === 'string' && title.trim().length > 0) return title;
  if ('const' in branch) return literalLabel(branch['const'], sibling);
  const options = enumOptions(branch);
  if (options.length === 1 && options[0]) return literalLabel(options[0].value, sibling);
  const description = branch['description'];
  if (typeof description === 'string') {
    const text = description.trim();
    if (text.length > 0 && text.length <= SHORT_DESCRIPTION_LENGTH) return text;
  }
  if (isObjectBranch(branch)) return parentTitle ?? 'Custom';
  if (options.length > 1) return parentTitle ?? 'Preset';
  switch (schemaTypeOf(branch)) {
    case 'string':
      return 'Text';
    case 'number':
    case 'integer':
      return 'Number';
    case 'boolean':
      return 'Yes or no';
    default:
      return 'Other';
  }
}

function fieldKindForSchemaType(type: string | undefined): SchemaFormFieldKind | undefined {
  switch (type) {
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'array':
    case 'object':
      return type;
    default:
      return undefined;
  }
}

function baseField(
  kind: SchemaFormFieldKind,
  schema: JsonSchemaObject,
  path: string[],
  key: string,
  required: boolean,
): SchemaFormField {
  const description = schema['description'];
  return {
    kind,
    key,
    path,
    label: fieldLabel(schema, key),
    required,
    ...(typeof description === 'string' && description.length > 0 ? { description } : {}),
    schema,
    fields: [],
    options: [],
  };
}

function schemaTypeOf(schema: JsonSchemaObject): string | undefined {
  const { type } = schema;
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) {
    const supported = type.find(
      (candidate) => typeof candidate === 'string' && candidate !== 'null',
    );
    return typeof supported === 'string' ? supported : undefined;
  }
  return undefined;
}

function requiredPropertyNames(schema: JsonSchemaObject): Set<string> {
  const required = schema['required'];
  if (!Array.isArray(required)) return new Set();
  return new Set(required.filter((property): property is string => typeof property === 'string'));
}

function enumOptions(schema: JsonSchemaObject): SchemaFormOption[] {
  const values = schema['enum'];
  if (!Array.isArray(values) || values.length === 0) return [];
  if (!values.every((value): value is JsonPrimitive => isJsonPrimitive(value))) return [];
  return values.map((value) => ({
    label: String(value),
    value,
    encodedValue: encodeEnumValue(value),
  }));
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

export function encodeEnumValue(value: JsonPrimitive): string {
  return JSON.stringify(value);
}

export function decodeEnumValue(value: string): JsonPrimitive {
  const parsed: unknown = JSON.parse(value);
  if (!isJsonPrimitive(parsed)) {
    throw new Error('SchemaForm enum values must be JSON primitives.');
  }
  return parsed;
}

function fieldLabel(schema: JsonSchemaObject, key: string): string {
  const title = schema['title'];
  if (typeof title === 'string' && title.trim().length > 0) {
    return title;
  }
  // Cinder's labels are sentence case, so a property with no title is "Keep last", not "Keep Last".
  return sentenceCaseLabel(key);
}

/**
 * Whether a value of this schema must never be shown as text: a string marked `writeOnly` or
 * `x-secret`, or an array whose items are. Summaries, headers and the JSON panel mask such a value.
 */
export function isConcealedSchema(schema: JsonSchemaObject): boolean {
  if (schema['writeOnly'] === true || schema['x-secret'] === true || schema['secret'] === true) {
    return true;
  }
  const items = schema['items'];
  return isRecord(items) && (items['writeOnly'] === true || items['x-secret'] === true);
}

/** Whether any schema under `schema` is {@link isConcealedSchema}, however deeply it is nested. */
export function schemaHoldsConcealedField(schema: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (Array.isArray(schema))
    return schema.some((entry) => schemaHoldsConcealedField(entry, depth + 1));
  if (!isRecord(schema)) return false;
  if (isConcealedSchema(schema)) return true;
  return Object.keys(schema).some((key) =>
    schemaHoldsConcealedField(Object.hasOwn(schema, key) ? schema[key] : undefined, depth + 1),
  );
}

/** A string whose value is a moment: Bureau checks `date`, `time` and `date-time` as RFC 3339, so a blank is not one. */
function isTemporalStringSchema(schema: JsonSchemaObject): boolean {
  const format = schema['format'];
  return format === 'date' || format === 'time' || format === 'date-time';
}

/**
 * Whether a message for `path` has a field to appear on: the form's root, a named property, an
 * array row, or anything under a control that edits many values at once.
 */
/**
 * What a blank moment field holds. A property or array row leaves it out, because a blank is not
 * an RFC 3339 value; the form's own root cannot be left out, so it is `null` where the schema
 * allows null and the empty string (which the validator then refuses) where it does not.
 */
function blankMomentValue(field: SchemaFormField): unknown {
  if (field.path.length > 0) return undefined;
  const type = field.schema['type'];
  return Array.isArray(type) && type.includes('null') ? null : '';
}

/**
 * What a text field holds once its text is empty: `null` for a field whose schema allows it, a
 * blank moment's value for a date or time, and the empty string for any other text.
 */
export function emptyTextValue(field: SchemaFormField): unknown {
  if (field.nullable) return null;
  return isTemporalStringSchema(field.schema) ? blankMomentValue(field) : '';
}

export function fieldAtPathExists(field: SchemaFormField, path: readonly string[]): boolean {
  if (path.length === 0) return true;
  const [head, ...rest] = path;
  if (field.kind === 'object') {
    const child = field.fields.find((candidate) => candidate.key === head);
    return child !== undefined && fieldAtPathExists(child, rest);
  }
  if (field.kind === 'choice')
    return field.fields.some((branch) => fieldAtPathExists(branch, path));
  if (field.kind === 'array') {
    return (
      head !== undefined &&
      /^\d+$/.test(head) &&
      (field.item === undefined || fieldAtPathExists(field.item, rest))
    );
  }
  return field.kind === 'enumArray' || field.kind === 'tags' || field.kind === 'record';
}

/** The name of the one member a secret reference has. */
export const SECRET_REFERENCE_PROPERTY = '$secret';

/** Whether `value` is exactly `{ "$secret": key }` with a non-empty key. */
export function isSecretReference(value: unknown): value is { readonly $secret: string } {
  if (!isRecord(value)) return false;
  const names = Object.keys(value);
  const key = value[SECRET_REFERENCE_PROPERTY];
  return names.length === 1 && typeof key === 'string' && key !== '';
}

/** The key a secret field's value names, or `undefined` when it names none. */
export function secretKeyOf(value: unknown): string | undefined {
  return isSecretReference(value) ? value.$secret : undefined;
}

/**
 * What a field that allows `null` holds once it is set, where {@link defaultValueForField} is
 * `null`: an object has each of its fields at its own default.
 */
export function valueWhenSet(field: SchemaFormField): unknown {
  if (field.kind === 'object') {
    return Object.fromEntries(
      field.fields.map((child) => [child.key, defaultValueForField(child)]),
    );
  }
  const { nullable: _nullable, ...rest } = field;
  return defaultValueForField(rest);
}

export function defaultValueForField(field: SchemaFormField): unknown {
  // A secret field never starts from a value: not a default, and not a text a host seeded.
  if (field.kind === 'secret') return undefined;
  if ('default' in field.schema) return cloneJsonCompatible(field.schema['default']);
  // A field that allows `null` and names no default starts as `null`, which is a value it holds.
  if (field.nullable) return null;

  if (field.kind === 'object') {
    const value: Record<string, unknown> = {};
    for (const child of field.fields) {
      value[child.key] = defaultValueForField(child);
    }
    return value;
  }

  if (field.kind === 'array' || field.kind === 'enumArray' || field.kind === 'tags') return [];
  if (field.kind === 'record') return {};
  if (field.kind === 'choice') {
    const [literalBranch] = field.fields;
    return literalBranch ? defaultValueForField(literalBranch) : null;
  }
  if (field.kind === 'boolean') return false;
  if (field.kind === 'enum' && field.clearable) return undefined;
  if (field.kind === 'enum') return field.options.length > 0 ? field.options[0]!.value : '';
  if (field.kind === 'string')
    return isTemporalStringSchema(field.schema) ? blankMomentValue(field) : '';
  if (field.kind === 'json') return schemaTypeOf(field.schema) === 'array' ? [] : null;
  return undefined;
}

export function initialValueForField(field: SchemaFormField, value: unknown): unknown {
  if (value === undefined) return defaultValueForField(field);
  const clonedValue = cloneJsonCompatible(value);
  if (clonedValue === undefined) return defaultValueForField(field);
  return mergeInitialValueWithFieldDefaults(field, clonedValue);
}

/**
 * The draft a `SchemaForm` shows the moment it mounts: `value` merged with the defaults its
 * fields display (the first option of a choice, `false` for a switch, an empty list). A form
 * reports a draft only after an edit, so a host that saves an untouched form reads this to hold
 * what the person sees.
 */
export function initialDraftOf(
  schema: JsonSchemaObject,
  value?: unknown,
  variant?: 'default' | 'input' | 'setting-rows',
): unknown {
  const model = createSchemaFormModel(schema, modelOptionsForVariant(variant));
  return pruneUndefined(initialValueForField(model.field, value));
}

function mergeInitialValueWithFieldDefaults(field: SchemaFormField, value: unknown): unknown {
  // Only a reference is kept: a plain value a host seeded is dropped, so it is never shown or sent.
  if (field.kind === 'secret') return isSecretReference(value) ? { ...value } : undefined;
  if (field.kind === 'object' && isRecord(value)) {
    const defaultValue = defaultValueForField(field);
    const defaultRecord = isRecord(defaultValue) ? defaultValue : {};
    const result: Record<string, unknown> = { ...defaultRecord };
    const fieldKeys = new Set(field.fields.map((child) => child.key));

    for (const child of field.fields) {
      const seededValue = Object.hasOwn(value, child.key)
        ? value[child.key]
        : ownEntry(defaultRecord, child.key);
      result[child.key] =
        seededValue === undefined
          ? defaultValueForField(child)
          : mergeInitialValueWithFieldDefaults(child, seededValue);
    }

    for (const [key, extraValue] of Object.entries(value)) {
      if (!fieldKeys.has(key)) result[key] = extraValue;
    }

    return result;
  }

  if (field.kind === 'array' && Array.isArray(value) && field.item) {
    return value.map((item) => mergeInitialValueWithFieldDefaults(field.item!, item));
  }

  if (field.kind === 'choice') {
    return mergeInitialValueWithFieldDefaults(choiceBranchForValue(field, value), value);
  }

  return value;
}

/**
 * The branch of a `choice` that a value belongs to: the object branch for an object, the literal
 * branch for anything else. The branches are told apart by shape alone, so the active branch is
 * always derived from the value and never stored.
 */
export function choiceBranchForValue(field: SchemaFormField, value: unknown): SchemaFormField {
  const [literalBranch, objectBranch] = field.fields;
  if (!literalBranch || !objectBranch) {
    throw new Error('SchemaForm choice fields hold a literal branch and an object branch.');
  }
  return isRecord(value) ? objectBranch : literalBranch;
}

/** Counts the fields a person fills in: everything except the object groups that only hold them. */
export function countLeafFields(field: SchemaFormField): number {
  if (field.kind !== 'object') return 1;
  return field.fields.reduce((total, child) => total + countLeafFields(child), 0);
}

export function cloneJsonCompatible(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    const serializedValue = JSON.stringify(value, cloneJsonCompatibleReplacer);
    if (serializedValue === undefined) return undefined;
    const clonedValue: unknown = JSON.parse(serializedValue);
    return clonedValue;
  } catch {
    return undefined;
  }
}

function cloneJsonCompatibleReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('SchemaForm values must contain finite numbers.');
  }
  if (typeof value === 'bigint') {
    throw new TypeError('SchemaForm values must not contain bigint values.');
  }
  return value;
}

export function pathKey(path: readonly string[]): string {
  return path.map((segment) => segment.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
}

export function pathId(path: readonly string[]): string {
  return path.length === 0 ? 'value' : path.map(domIdSegment).join('__');
}

function domIdSegment(segment: string): string {
  let encoded = '';
  for (const character of segment) {
    if (/^[a-zA-Z0-9]$/.test(character)) {
      encoded += character;
    } else {
      encoded += `_${character.codePointAt(0)?.toString(16) ?? '0'}_`;
    }
  }
  return `${segment.length}_${encoded}`;
}

export function getValueAtPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      current = Number.isInteger(index) ? current[index] : undefined;
    } else if (isRecord(current)) {
      current = ownEntry(current, segment);
    } else {
      return undefined;
    }
  }
  return current;
}

export function setValueAtPath(value: unknown, path: readonly string[], next: unknown): unknown {
  if (path.length === 0) return next;

  const [head, ...tail] = path;
  if (head === undefined) return next;

  if (Array.isArray(value)) {
    const copy = [...value];
    const index = Number(head);
    if (!Number.isInteger(index) || index < 0) return copy;
    copy[index] = setValueAtPath(copy[index], tail, next);
    return copy;
  }

  const copy: Record<string, unknown> = isRecord(value) ? { ...value } : {};
  // Assignment would turn the property name `__proto__` into "set the prototype" and drop the value.
  Object.defineProperty(copy, head, {
    value: setValueAtPath(ownEntry(copy, head), tail, next),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return copy;
}

export function pruneUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => pruneUndefined(item));
  if (!isRecord(value)) return value;

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (child !== undefined) output[key] = pruneUndefined(child);
  }
  return output;
}

export function arrayValueAtPath(value: unknown, path: readonly string[]): unknown[] {
  const array = getValueAtPath(value, path);
  return Array.isArray(array) ? array : [];
}

export function rebaseFieldPath(field: SchemaFormField, path: string[]): SchemaFormField {
  const originalPath = field.path;

  function rebase(candidate: SchemaFormField): SchemaFormField {
    const suffix = candidate.path.slice(originalPath.length);
    return {
      ...candidate,
      path: [...path, ...suffix],
      fields: candidate.fields.map(rebase),
      ...(candidate.item ? { item: rebase(candidate.item) } : {}),
    };
  }

  return rebase(field);
}

export function collectJsonFields(field: SchemaFormField): SchemaFormField[] {
  const fields: SchemaFormField[] = [];

  function visit(candidate: SchemaFormField) {
    if (candidate.kind === 'json') fields.push(candidate);
    for (const child of candidate.fields) visit(child);
    if (candidate.item) visit(candidate.item);
  }

  visit(field);
  return fields;
}

/**
 * Projects the rows of a record field into the object they stand for. A row without a key is
 * still being typed and is left out; when two rows share a key the first one wins, and
 * {@link recordEntryIssue} tells the person before they can submit.
 */
export function recordFromEntries(
  entries: readonly { key: string; value: string }[],
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.key.trim() === '' || Object.hasOwn(record, entry.key)) continue;
    // Assignment would turn the property name `__proto__` into "set the prototype" and drop it.
    Object.defineProperty(record, entry.key, {
      value: entry.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return record;
}

/** The reason a record's rows cannot become an object, or `undefined` when they can. */
export function recordEntryIssue(
  entries: readonly { key: string; value: string }[],
): string | undefined {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.key.trim() === '') {
      if (entry.value !== '') return 'Every entry needs a key.';
      continue;
    }
    if (seen.has(entry.key)) return `Duplicate key "${entry.key}".`;
    seen.add(entry.key);
  }
  return undefined;
}
