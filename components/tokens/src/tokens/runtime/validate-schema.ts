/**
 * First-pass structural validation against the official DTCG 2025.10 JSON
 * Schemas (vendored under `scripts/tokens/schemas`, see that directory's README.md).
 *
 * This layer catches shape violations JSON Schema can express directly:
 * required composite members, enum membership, value types, and pattern
 * constraints. It intentionally runs *before* the hand-rolled semantic
 * checks in `validate.ts`, which cover rules JSON Schema structurally
 * cannot express -- `$type` inheritance from an ancestor group, alias and
 * `$extends` cycle detection, resolver axis ordering, and Cinder's own
 * token-name restrictions.
 *
 * The official schema's per-type value discriminator keys off a token's
 * *own* `$type` property. The private validation projection below supplies
 * effective inherited types, including `$extends` group references, so valid
 * lossless source documents do not need authored discriminator properties.
 */
import { ownEntry } from '../../_internal/own-entry.ts';
import validateFormat from './format-validator.generated.js';
import { hasGroupExtension } from './resolve-shared.ts';
import { mergeAndExpandExtends } from './resolve.ts';
import validateResolver from './resolver-validator.generated.js';
import {
  TOKEN_TYPES,
  TokenValidationError,
  type TokenDocument,
  type ValidationIssue,
} from './types.ts';

/**
 * The validators are standalone modules generated from the vendored schemas
 * (`scripts/tokens/schemas`) by `tokens:generate`, so this module needs no
 * filesystem access and no runtime code generation. They are CSP-safe and run
 * in the browser unchanged.
 */
type SchemaError = {
  readonly instancePath: string;
  readonly keyword: string;
  readonly message?: string;
  readonly params: SchemaErrorParams;
};

type SchemaValidator = ((data: unknown) => boolean) & { errors?: SchemaError[] | null };

function isJsonSchemaDocument(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTokenDocument(value: unknown): value is TokenDocument {
  return isJsonSchemaDocument(value);
}

function decodeJsonPointerSegment(segment: string): string {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~');
}

function instancePathToTokenPath(source: string, instancePath: string): string {
  if (!instancePath) return source;
  const segments = instancePath.slice(1).split('/').map(decodeJsonPointerSegment);
  return [source, ...segments].join('.');
}

type SchemaErrorParams = {
  readonly additionalProperty?: string;
  readonly missingProperty?: string;
  readonly allowedValues?: unknown[];
  readonly allowedValue?: unknown;
};

function describeAjvError(error: SchemaError): string {
  switch (error.keyword) {
    case 'additionalProperties': {
      const propertyName = error.params.additionalProperty;
      return `must NOT have additional property '${propertyName}'`;
    }
    case 'required': {
      const propertyName = error.params.missingProperty;
      return `must have required property '${propertyName}'`;
    }
    case 'enum': {
      const allowedValues = error.params.allowedValues ?? [];
      return `must be one of ${JSON.stringify(allowedValues)}`;
    }
    case 'const': {
      const allowedValue = error.params.allowedValue;
      return `must equal ${JSON.stringify(allowedValue)}`;
    }
    default:
      return error.message ?? 'failed schema validation';
  }
}

/** Longer JSON Pointers are more specific; surfacing those first keeps sibling `oneOf` noise last. */
function bySpecificity(left: SchemaError, right: SchemaError): number {
  return right.instancePath.length - left.instancePath.length;
}

function isTokenType(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_TYPES.some((type) => type === value);
}

function isTokenNode(value: Record<string, unknown>): boolean {
  return '$value' in value || '$ref' in value;
}

type Layers = readonly Record<string, unknown>[];

/** Follow just the authored branch. Crossing a token/group boundary replaces the earlier
 * subtree, whereas two groups or two tokens inherit an omitted type from the earlier layer. */
function childLayers(layers: Layers, key: string): Layers {
  const children: Record<string, unknown>[] = [];
  for (const layer of layers) {
    if (!Object.hasOwn(layer, key)) continue;
    const child = ownEntry(layer, key);
    if (!isJsonSchemaDocument(child)) {
      children.length = 0;
      continue;
    }
    const previous = children.at(-1);
    if (previous && isTokenNode(previous) !== isTokenNode(child)) children.length = 0;
    children.push(child);
  }
  return children;
}

export function assertSafeExtensionMetadata(value: unknown, path: string, source: string): void {
  if (!isJsonSchemaDocument(value)) return;
  const extension = value['$extends'];
  if (
    extension !== undefined &&
    !(
      (typeof extension === 'string' && /^\{[^{}]+\}$/.test(extension)) ||
      (typeof extension === 'string' && extension.startsWith('#/'))
    )
  ) {
    throw new TokenValidationError([
      {
        path: `${source}${path ? `.${path}` : ''}.$extends`,
        reason: '$extends must be a token reference',
      },
    ]);
  }
  for (const [name, child] of Object.entries(value)) {
    if (!name.startsWith('$'))
      assertSafeExtensionMetadata(child, path ? `${path}.${name}` : name, source);
  }
}

function projectTokenDocumentForValidation(
  value: unknown,
  lookupDocuments: readonly unknown[] = [],
  source = '$',
  sourceByDocument?: ReadonlyMap<object, string>,
): unknown {
  let layers: Layers = [];
  if (isTokenDocument(value)) {
    assertSafeExtensionMetadata(value, '', source);
    const contextDocuments = lookupDocuments.filter(isTokenDocument);
    const candidatePosition = contextDocuments.indexOf(value);
    // The loaded corpus validates each document's own extension metadata at
    // its owning path before entering this projection. Direct callers do not
    // have that ownership record, so retain the historical lookup check when
    // the candidate is not one of the ordered context documents.
    if (candidatePosition < 0)
      for (const contextDocument of contextDocuments)
        assertSafeExtensionMetadata(contextDocument, '', source);
    try {
      // Type metadata belongs to the ordered prefix through the authored
      // source. Later ordinary overrides must not change how an earlier value
      // is validated. The complete context remains the lookup scope so a
      // source may refer forward through `$extends`.
      const documents =
        candidatePosition >= 0 ? contextDocuments.slice(0, candidatePosition + 1) : [value];
      const lookup = contextDocuments.length > 0 ? contextDocuments : documents;
      // Only extensions need a materialized lookup tree. For ordinary prefixes the
      // schema needs the nearest type at each authored node, never other tokens' values.
      if (candidatePosition >= 0 && !documents.some(hasGroupExtension)) {
        // Lookup failures must surface even if no inheritance needs source locations.
        if (sourceByDocument) {
          for (const document of new Set(lookup)) sourceByDocument.get(document);
        }
        layers = documents;
      } else {
        layers = [mergeAndExpandExtends(documents, lookup, sourceByDocument)];
      }
    } catch (error) {
      // A failed composition cannot be replaced with raw groups: a later
      // partial group would hide inherited extension edges and their cycles.
      if (error instanceof TokenValidationError)
        throw new TokenValidationError(
          error.issues.map(({ path, reason }) => ({
            path: error.sourceOwned ? path : path ? `${source}.${path}` : source,
            reason,
          })),
          error.sourceOwned,
        );
      throw error;
    }
  }
  function project(node: unknown, stack: Layers, inheritedType?: string): unknown {
    if (Array.isArray(node)) return node.slice();
    if (!isJsonSchemaDocument(node)) return node;
    const token = isTokenNode(node);
    const ownType = stack.findLast((layer) => layer['$type'] !== undefined)?.['$type'];
    const effectiveType = isTokenType(ownType) ? ownType : inheritedType;
    const projected: Record<string, unknown> = {};
    const defineProjectedProperty = (key: string, entry: unknown): void => {
      Object.defineProperty(projected, key, {
        configurable: true,
        enumerable: true,
        value: entry,
        writable: true,
      });
    };
    for (const [key, entry] of Object.entries(node)) {
      if ((key === '$root' && isJsonSchemaDocument(entry)) || (!key.startsWith('$') && !token))
        defineProjectedProperty(key, project(entry, childLayers(stack, key), effectiveType));
      else defineProjectedProperty(key, entry);
    }
    // `$ref` has no value discriminator. Leaving it untouched ensures that
    // unresolved or cyclic aliases cannot gain acceptance through the copy.
    if (token && '$value' in node && node['$type'] === undefined && effectiveType)
      defineProjectedProperty('$type', effectiveType);
    return projected;
  }

  return project(value, layers);
}

function runSchemaValidation(
  validator: SchemaValidator,
  document: unknown,
  source: string,
  lookupDocuments: readonly unknown[] = [],
  sourceByDocument?: ReadonlyMap<object, string>,
): unknown {
  const schemaDocument =
    validator === validateFormat
      ? projectTokenDocumentForValidation(document, lookupDocuments, source, sourceByDocument)
      : document;
  if (validator(schemaDocument)) return schemaDocument;
  const errors = [...(validator.errors ?? [])].toSorted(bySpecificity);
  const issues: ValidationIssue[] = errors.map((error) => ({
    path: instancePathToTokenPath(source, error.instancePath),
    reason: describeAjvError(error),
  }));
  throw new TokenValidationError(issues);
}

/** Validates a token document against the official DTCG 2025.10 format JSON Schema. */
export function validateTokenDocumentSchema(
  document: unknown,
  source = '$',
  lookupDocuments: readonly unknown[] = [],
  sourceByDocument?: ReadonlyMap<object, string>,
): unknown {
  return runSchemaValidation(validateFormat, document, source, lookupDocuments, sourceByDocument);
}

/**
 * Validates a document against the official DTCG 2025.10 resolver JSON Schema.
 *
 * Wired into `assertValidResolverDocument` as its first-pass gate, alongside
 * the token-document equivalent above.
 *
 * `cinder.resolver.json` previously used an array-of-`{name, source}` shape
 * for `sets`/`modifiers` and a plain string array for `resolutionOrder`, while
 * declaring the official schema's `$schema` URI. Those are genuinely different
 * document models, not a naming quibble: the official schema keys `sets` and
 * `modifiers` by name (`{ sources: [...] }` / `{ contexts: { [value]: sources[] } }`)
 * and requires `resolutionOrder` entries to be `{ "$ref": "#/sets/..." }`
 * reference objects -- see the `resolver/set.json`, `resolver/modifier.json`,
 * and `resolver/resolutionOrder.json` definitions embedded in the vendored
 * file. The document was migrated to the conformant shape rather than leaving
 * this validator unwired, and a regression test pins the old shape as
 * rejected so it cannot come back.
 */
export function validateResolverDocumentSchema(document: unknown, source = '$'): void {
  runSchemaValidation(validateResolver, document, source);
}
