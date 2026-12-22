import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  type Node,
  type SourceFile,
  SymbolFlags,
  SyntaxKind,
  type Type,
  type TypeNode,
} from 'ts-morph';
import type { ControlKind, ObjectShape, ValueShape } from './component-analysis-types.ts';

export function isSnippetType(type: Type): boolean {
  return (
    type.getAliasSymbol()?.getName() === 'Snippet' || type.getSymbol()?.getName() === 'Snippet'
  );
}

export const sourceDependencies = new Set<string>();
export function resetControlAnalysis(): void {
  shapeCache.clear();
  importedLiteralUnionCache.clear();
  sourceDependencies.clear();
}

export function inferControlKindFromTypeNode(
  typeNode: TypeNode | undefined,
  typeText: string,
  /**
   * How deep to expand array/object SHAPES. `0` means "describe the type, don't
   * walk it": the control still reports `kind: 'array'` and its `rawType` (which
   * is all the props table renders), but the element shape comes back opaque.
   *
   * Threaded rather than fixed because the shape has exactly one consumer —
   * seeding a REQUIRED prop with no default. Expanding it for every optional
   * array prop in the library tripled a cold manifest build (7.4s -> 26.7s),
   * paid on every dev-server start, for a value nothing reads.
   */
  shapeDepthBudget: number = MAX_SHAPE_DEPTH,
): ControlKind {
  if (typeNode === undefined) return { kind: 'unknown', rawType: typeText };

  const kind = typeNode.getKind();

  if (kind === SyntaxKind.BooleanKeyword) return { kind: 'boolean' };
  if (kind === SyntaxKind.NumberKeyword) return { kind: 'number' };
  if (kind === SyntaxKind.StringKeyword) return { kind: 'text' };

  if (kind === SyntaxKind.UnionType) {
    const union = typeNode.asKindOrThrow(SyntaxKind.UnionType);
    const members = union.getTypeNodes();
    const stringLiterals: string[] = [];
    let allStringLiterals = true;

    for (const member of members) {
      if (member.getKind() === SyntaxKind.LiteralType) {
        const literal = member.asKindOrThrow(SyntaxKind.LiteralType).getLiteral();
        if (literal.getKind() === SyntaxKind.StringLiteral) {
          // getText() includes quotes; remove them
          stringLiterals.push(literal.getText().replace(/^['"]|['"]$/g, ''));
          continue;
        }
      }
      allStringLiterals = false;
      break;
    }

    if (allStringLiterals && stringLiterals.length > 0) {
      return { kind: 'select', options: stringLiterals };
    }

    // A MIXED union (`string | Snippet`, `Date | number | string`) is not a
    // select, but it is not unclassifiable either. If one arm is a primitive the
    // reader can actually type, offer a control for THAT arm — the component
    // accepts it, so the control and the generated snippet are both valid.
    //
    // Without this, `PageHeader`'s entirely ordinary `title: string | Snippet`
    // came out `unknown`, and because it is required with no default it counted
    // as unsynthesizable and suppressed the component's whole Playground
    // section. Nullish arms are skipped: they say the prop may be omitted, not
    // what it holds.
    for (const member of members) {
      if (isNullishTypeNode(member)) continue;
      const control = inferControlKindFromTypeNode(member, member.getText(), shapeDepthBudget);
      if (control.kind !== 'unknown' && control.kind !== 'snippet') return control;
    }
    return { kind: 'unknown', rawType: typeText };
  }

  // `readonly T[]` wraps the array in a TypeOperator; unwrap and re-enter.
  if (kind === SyntaxKind.TypeOperator) {
    const operator = typeNode.asKindOrThrow(SyntaxKind.TypeOperator);
    if (operator.getOperator() === SyntaxKind.ReadonlyKeyword) {
      const inner = operator.getTypeNode();
      return inferControlKindFromTypeNode(inner, inner.getText(), shapeDepthBudget);
    }
  }

  if (kind === SyntaxKind.ArrayType) {
    const element = typeNode.asKindOrThrow(SyntaxKind.ArrayType).getElementTypeNode();
    return {
      kind: 'array',
      element: shapeFromType(element.getType(), element, MAX_SHAPE_DEPTH - shapeDepthBudget),
      rawType: typeText,
    };
  }

  if (kind === SyntaxKind.TypeLiteral) {
    return {
      kind: 'object',
      shape: objectShapeFromType(typeNode.getType(), typeNode, MAX_SHAPE_DEPTH - shapeDepthBudget),
      rawType: typeText,
    };
  }

  if (kind === SyntaxKind.TypeReference) {
    const ref = typeNode.asKindOrThrow(SyntaxKind.TypeReference);
    const name = ref.getTypeName().getText();

    // Snippet or Snippet<[...]> → snippet control
    if (name === 'Snippet') return { kind: 'snippet' };

    // `ReadonlyArray<T>` / `Array<T>` are the generic spellings of `T[]`.
    if (name === 'Array' || name === 'ReadonlyArray') {
      const argument = ref.getTypeArguments()[0];
      if (argument !== undefined) {
        return {
          kind: 'array',
          element: shapeFromType(argument.getType(), argument, MAX_SHAPE_DEPTH - shapeDepthBudget),
          rawType: typeText,
        };
      }
    }

    // Try to resolve the referenced alias in the same source file
    const sf = typeNode.getSourceFile();
    const alias = sf.getTypeAlias(name);
    if (alias !== undefined) {
      const resolvedNode = alias.getTypeNode();
      return inferControlKindFromTypeNode(
        resolvedNode,
        resolvedNode?.getText() ?? typeText,
        shapeDepthBudget,
      );
    }

    const importedControl = inferControlKindFromImportedAlias(sf, name, typeText);
    if (importedControl !== undefined) return importedControl;

    const resolvedControl = inferControlKindFromResolvedType(ref.getType());
    if (resolvedControl !== undefined) return resolvedControl;

    return { kind: 'unknown', rawType: typeText };
  }

  return { kind: 'unknown', rawType: typeText };
}

/**
 * True for the `null` / `undefined` arms of a union. They carry optionality, not
 * a value shape, so {@link inferControlKindFromTypeNode} skips them when picking
 * a typeable arm out of a mixed union.
 */
function isNullishTypeNode(typeNode: TypeNode): boolean {
  const kind = typeNode.getKind();
  if (kind === SyntaxKind.UndefinedKeyword) return true;
  if (kind !== SyntaxKind.LiteralType) return false;
  return (
    typeNode.asKindOrThrow(SyntaxKind.LiteralType).getLiteral().getKind() === SyntaxKind.NullKeyword
  );
}

// ---------------------------------------------------------------------------
// Structural shapes — what a synthesized array/object placeholder is built from
// ---------------------------------------------------------------------------

/**
 * How deep a synthesized shape may nest before fields become opaque.
 *
 * Three, because the deepest real case in the library is
 * `groups[] -> shortcuts[] -> keys[]` — each array hop costs a level, so a cap
 * of two truncated `KeyboardShortcuts.groups` to `[{ shortcuts: [{}, {}] }]`.
 * The cap is what makes recursive types terminate at all:
 * `MegaMenuItem.submenu?: MegaMenuItem[]` would otherwise expand forever.
 */
export const MAX_SHAPE_DEPTH = 3;

function isBuiltInObjectType(type: Type): boolean {
  if (!type.isObject() || type.isArray() || type.isReadonlyArray()) return false;
  return (
    type
      .getSymbol()
      ?.getDeclarations()
      .some((declaration) => {
        // Mapped utility aliases such as Record, Pick, and Partial are
        // structural even though their declarations live in TypeScript's
        // standard library. Interfaces/classes such as Date and Element are
        // genuine runtime objects that the playground cannot synthesize.
        if (
          declaration.getKind() === SyntaxKind.TypeAliasDeclaration ||
          declaration.getKind() === SyntaxKind.MappedType
        ) {
          return false;
        }
        const sourcePath = declaration.getSourceFile().getFilePath().replaceAll('\\', '/');
        return sourcePath.includes('/typescript/lib/lib.');
      }) ?? false
  );
}

/** True for a resolved type the generator cannot invent a value for. */
function isOpaqueType(type: Type): boolean {
  return type.getCallSignatures().length > 0 || isSnippetType(type) || isBuiltInObjectType(type);
}

/**
 * Describe a resolved type structurally, for value synthesis.
 *
 * Union handling is ordered by what produces a usable placeholder: an
 * all-string-literal union becomes an `enum`; a mixed union prefers a
 * synthesizable structural arm before a primitive, while opaque built-ins such
 * as `Date` are skipped so `string | number | Date` still becomes a readable
 * string. An all-object union takes its first object arm (`MegaMenuItem` and
 * `RunStepTimelineEntry` are shaped that way).
 */
/**
 * Memoizes {@link shapeFromType} by resolved type text and depth.
 *
 * The same element types recur constantly — `string`, an enum alias, a shared
 * `Item` — both within one component and across the ~194 analyzed per build.
 * Recursing into array element types without this made a cold manifest build
 * roughly five times slower (5.9s -> 26s), which is paid on every dev-server
 * start. Cleared by `resetProject()` along with the other analyzer caches,
 * because a stale entry would outlive the source it was derived from.
 */
const shapeCache = new Map<string, ValueShape | ObjectShape>();

function shapeFromType(type: Type, at: Node, depth: number): ValueShape | ObjectShape {
  const bare = type.getNonNullableType();
  const cacheKey = `${depth}:${bare.getText()}`;
  const cached = shapeCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const shape = computeShapeFromType(bare, at, depth);
  shapeCache.set(cacheKey, shape);
  return shape;
}

function computeShapeFromType(bare: Type, at: Node, depth: number): ValueShape | ObjectShape {
  if (isOpaqueType(bare)) return { kind: 'opaque', rawType: bare.getText() };
  if (bare.isString()) return { kind: 'string' };
  if (bare.isNumber()) return { kind: 'number' };
  if (bare.isBoolean() || bare.isBooleanLiteral()) return { kind: 'boolean' };

  const literalUnion = inferControlKindFromResolvedType(bare);
  if (literalUnion !== undefined && literalUnion.kind === 'select') {
    return { kind: 'enum', options: literalUnion.options };
  }

  if (bare.isUnion()) {
    const arms = bare.getUnionTypes().filter((arm) => !arm.isNull() && !arm.isUndefined());
    const structuralArm = arms.find((arm) => arm.isObject() && !isOpaqueType(arm));
    if (structuralArm !== undefined) return shapeFromType(structuralArm, at, depth);
    if (arms.some((arm) => arm.isString() || arm.isStringLiteral())) return { kind: 'string' };
    if (arms.some((arm) => arm.isNumber() || arm.isNumberLiteral())) return { kind: 'number' };
    return { kind: 'opaque', rawType: bare.getText() };
  }

  // A type PARAMETER (`Row extends DataTableRow = Record<string, unknown>`)
  // carries its shape on its default or constraint.
  if (bare.isTypeParameter()) {
    const resolved = bare.getDefault() ?? bare.getConstraint();
    if (resolved !== undefined && depth < MAX_SHAPE_DEPTH) {
      return shapeFromType(resolved, at, depth + 1);
    }
    return { kind: 'opaque', rawType: bare.getText() };
  }

  // Arrays BEFORE the object branch: an array is an object to the checker, so
  // reaching `objectShapeFromType` with `string[]` synthesizes the array's own
  // internals (`length`, `__@unscopables@…`) as if they were data fields.
  if (bare.isArray() || bare.isReadonlyArray()) {
    const element = bare.getArrayElementType();
    if (element === undefined || depth >= MAX_SHAPE_DEPTH) {
      return { kind: 'opaque', rawType: bare.getText() };
    }
    return { kind: 'array', element: shapeFromType(element, at, depth + 1) };
  }

  if (bare.isObject()) return objectShapeFromType(bare, at, depth);

  return { kind: 'opaque', rawType: bare.getText() };
}

/**
 * The required, named, synthesizable fields of an object type.
 *
 * An object with no named properties is `degenerate` — an index-signature-only
 * record such as `MatrixChartDatum = Record<string, string | number | null>`.
 * That seeds to `{}` / `[]`, never an invented member: those components' sibling
 * props name KEYS of the datum, so any datum invented here would contradict them.
 */
function objectShapeFromType(type: Type, at: Node, depth: number): ObjectShape {
  if (depth >= MAX_SHAPE_DEPTH) return { fields: [], degenerate: true };

  const fields: ObjectShape['fields'] = [];
  for (const symbol of type.getProperties()) {
    // Optional fields are dropped: the target is the MINIMAL literal.
    if (symbol.hasFlags(SymbolFlags.Optional)) continue;
    const shape = shapeFromType(symbol.getTypeAtLocation(at), at, depth + 1);
    // Never fake an opaque field — omit it and let the reader supply it.
    if ('kind' in shape && shape.kind === 'opaque') continue;
    fields.push({ name: symbol.getName(), shape });
  }

  return { fields, degenerate: fields.length === 0 };
}

const importedLiteralUnionCache = new Map<string, ControlKind | null>();

export function inferControlKindFromResolvedType(type: Type): ControlKind | undefined {
  if (type.isBoolean()) return { kind: 'boolean' };
  if (type.isNumber()) return { kind: 'number' };
  if (type.isString()) return { kind: 'text' };

  const stringLiterals: string[] = [];
  const unionTypes = type.isUnion() ? type.getUnionTypes() : [type];

  for (const unionType of unionTypes) {
    if (!unionType.isStringLiteral()) return undefined;
    const literalValue = unionType.getLiteralValue();
    if (typeof literalValue !== 'string') return undefined;
    stringLiterals.push(literalValue);
  }

  if (stringLiterals.length === 0) return undefined;
  return { kind: 'select', options: stringLiterals };
}

function inferControlKindFromImportedAlias(
  sourceFile: SourceFile,
  name: string,
  typeText: string,
): ControlKind | undefined {
  for (const declaration of sourceFile.getImportDeclarations()) {
    const moduleSpecifier = declaration.getModuleSpecifierValue();
    if (!isSourceTypeModule(moduleSpecifier)) continue;

    for (const namedImport of declaration.getNamedImports()) {
      const importedName = namedImport.getNameNode().getText();
      const localName = namedImport.getAliasNode()?.getText() ?? importedName;
      if (localName !== name) continue;

      return inferControlKindFromRelativeTypeAlias(
        sourceFile.getFilePath(),
        moduleSpecifier,
        importedName,
        typeText,
      );
    }
  }

  return undefined;
}

function inferControlKindFromRelativeTypeAlias(
  importerPath: string,
  moduleSpecifier: string,
  typeName: string,
  typeText: string,
): ControlKind {
  const importedPath = resolveRelativeTypeModule(importerPath, moduleSpecifier);
  if (importedPath === undefined) return { kind: 'unknown', rawType: typeText };

  const cacheKey = `${importedPath}:${typeName}`;
  const cached = importedLiteralUnionCache.get(cacheKey);
  if (cached !== undefined) return cached ?? { kind: 'unknown', rawType: typeText };

  sourceDependencies.add(importedPath);
  const control = controlKindFromTypeAliasSource(readFileSync(importedPath, 'utf8'), typeName);
  importedLiteralUnionCache.set(cacheKey, control);

  return control ?? { kind: 'unknown', rawType: typeText };
}

/**
 * Whether the alias is read from source: a relative module, the foundation workspace, or a Cinder
 * family's component (`@lostgradient/<family>/components/...`), whose modules were relative
 * siblings of the components before they moved there. Other packages keep resolving through the
 * compiler.
 */
export function isSourceTypeModule(moduleSpecifier: string): boolean {
  return (
    moduleSpecifier.startsWith('.') ||
    moduleSpecifier.startsWith('@lostgradient/foundation/') ||
    /^@lostgradient\/[^/]+\/components\//.test(moduleSpecifier)
  );
}

function resolveRelativeTypeModule(
  importerPath: string,
  moduleSpecifier: string,
): string | undefined {
  if (!moduleSpecifier.startsWith('.')) {
    try {
      return Bun.resolveSync(moduleSpecifier, dirname(importerPath));
    } catch {
      return undefined;
    }
  }
  const basePath = resolve(dirname(importerPath), moduleSpecifier);
  const candidates = moduleSpecifier.endsWith('.ts')
    ? [basePath]
    : [`${basePath}.ts`, join(basePath, 'index.ts')];

  return candidates.find((candidate) => existsSync(candidate));
}

function controlKindFromTypeAliasSource(source: string, typeName: string): ControlKind | null {
  const escapedTypeName = typeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:export\\s+)?type\\s+${escapedTypeName}\\s*=\\s*([\\s\\S]*?);`).exec(
    source,
  );
  if (match === null) return null;

  const options: string[] = [];
  for (const member of (match[1] ?? '').split('|')) {
    const text = member.trim();
    if (text.length === 0) continue;

    const literal = /^(['"])(.*)\1$/.exec(text);
    if (literal === null) return null;
    options.push(literal[2] ?? '');
  }

  return options.length > 0 ? { kind: 'select', options } : null;
}
