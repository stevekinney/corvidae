import {
  type Node,
  type PropertySignature,
  SymbolFlags,
  SyntaxKind,
  type Symbol as TsSymbol,
  type Type,
  type TypeNode,
} from 'ts-morph';
import type { ControlKind } from './component-analysis-types.ts';
import {
  inferControlKindFromResolvedType,
  inferControlKindFromTypeNode,
  isSnippetType,
  MAX_SHAPE_DEPTH,
} from './component-control-analysis.ts';

export function collectPropertiesFromTypeNode(
  typeNode: TypeNode,
  map: Map<string, PropertySignature>,
): void {
  const kind = typeNode.getKind();

  if (kind === SyntaxKind.TypeLiteral) {
    for (const member of typeNode.asKindOrThrow(SyntaxKind.TypeLiteral).getMembers()) {
      if (member.getKind() === SyntaxKind.PropertySignature) {
        const prop = member.asKindOrThrow(SyntaxKind.PropertySignature);
        const name = prop.getName();
        if (!map.has(name)) {
          map.set(name, prop);
        }
      }
    }
    return;
  }

  if (kind === SyntaxKind.IntersectionType) {
    for (const arm of typeNode.asKindOrThrow(SyntaxKind.IntersectionType).getTypeNodes()) {
      collectPropertiesFromTypeNode(arm, map);
    }
    return;
  }

  if (kind === SyntaxKind.TypeReference) {
    const ref = typeNode.asKindOrThrow(SyntaxKind.TypeReference);
    const name = ref.getTypeName().getText();
    const sf = typeNode.getSourceFile();
    const alias = sf.getTypeAlias(name);
    if (alias !== undefined) {
      const resolved = alias.getTypeNode();
      if (resolved !== undefined) collectPropertiesFromTypeNode(resolved, map);
    }
    return;
  }

  if (kind === SyntaxKind.ParenthesizedType) {
    collectPropertiesFromTypeNode(
      typeNode.asKindOrThrow(SyntaxKind.ParenthesizedType).getTypeNode(),
      map,
    );
    return;
  }
}

export type TypeInfo = {
  control: ControlKind;
  optional: boolean;
  description: string | undefined;
};

// ---------------------------------------------------------------------------
// Semantic fallback — filling the gaps the syntactic walk cannot reach
// ---------------------------------------------------------------------------
//
// `collectPropertiesFromTypeNode` walks type NODES: TypeLiteral, Intersection,
// a same-file TypeAlias, Parenthesized. That is fast and preserves source-order
// detail (a string-literal union keeps its authored option order), but it is
// blind to anything the TypeScript CHECKER would have to resolve:
//
//   - properties inherited from an IMPORTED base (`ChartSharedProps & { … }`),
//   - properties behind a mapped type (`Omit<HTMLAttributes<HTMLElement>, …>`),
//   - properties inside a UNION nested in an intersection
//     (`SharedBase & (WithLabel | WithChildren | WithIconOnly)` — the node walker
//     has no UnionType branch at this level, so every arm's props vanish).
//
// A prop missing from the type map got `{ kind: 'unknown', rawType: '?' }` AND
// `optional: false` (see `analyzeComponent`), i.e. "we could not type it" was
// reported as "it is required". That single default is what blocked Button — the
// most-visited page in the library — along with ~20 others whose only "required"
// props were optional DOM handlers all along.
//
// So: after the syntactic pass, ask the checker about the props it missed. The
// syntactic result always wins where it exists; this only fills gaps.

/**
 * One type text for a prop whose union arms type it differently: Chip's `mode` is
 * `'display'`, `'toggle'` or `'removable'` by arm, and reads as all three.
 * `undefined` and `never` only say an arm can omit the prop, so they are dropped.
 */
export function mergeTypeTexts(texts: readonly string[]): string {
  // Only a plain list of names and literals is split. Anything else keeps its own shape.
  const member = /'[^']*'|"[^"]*"|\w+/g;
  const plainList = /^\|?\s*(?:'[^']*'|"[^"]*"|\w+)(?:\s*\|\s*(?:'[^']*'|"[^"]*"|\w+))*$/;
  // The last `undefined` of `() => string | undefined` belongs to what the function returns.
  const omittable = /^([^=]*|\(\(.*\))\s*\|\s*undefined$/s;
  const members = new Set(
    texts.flatMap((text): string[] =>
      plainList.test(text) ? (text.match(member) ?? []) : [text.replace(omittable, '$1').trim()],
    ),
  );
  members.delete('undefined');
  members.delete('never');
  if (members.has('boolean') || (members.has('true') && members.has('false'))) {
    members.delete('true');
    members.delete('false');
    members.add('boolean');
  }
  const [only, ...others] = members;
  if (only === undefined) return '?';
  if (others.length === 0) return only;
  return [only, ...others]
    .map((text) => (text.includes('=>') && !text.startsWith('((') ? `(${text})` : text))
    .join(' | ');
}

/** How a control reads as a type, for a prop that has no single control. */
function typeTextOfControl(control: ControlKind): string {
  switch (control.kind) {
    case 'select':
      return control.options.map((option) => `'${option}'`).join(' | ');
    case 'text':
      return 'string';
    case 'snippet':
      return 'Snippet';
    case 'number':
    case 'boolean':
      return control.kind;
    default:
      return control.rawType;
  }
}

/** One arm's view of a prop, as both the syntactic and semantic paths report it. */
type ArmMembership = { never: boolean; optional: boolean };

/**
 * Decide whether a union expresses "exactly one of these props", and if so which
 * alternative the playground should commit to.
 *
 * The idiom is `{ a: string; b?: never } | { a?: never; b: string }`. Merged
 * naively both `a` and `b` come out optional — each is absent-or-`never` in one
 * arm — so the playground seeded both to `''` and supplied either both or
 * neither. DropdownGroup, which enforces "exactly one accessible naming
 * strategy", threw on its own generated preview.
 *
 * Two guards keep this narrow:
 *
 *  - Only a `?: never` member marks an exclusive alternative. `href?: undefined`
 *    on Button's non-link arm is not one — `href` is genuinely omittable, and
 *    treating it as exclusive reported a plain `<Button label="…" />` as missing
 *    a required prop.
 *  - If ANY arm requires none of the exclusive props, that arm is a legal
 *    "neither" and nothing is committed. Card's basic variant is exactly this:
 *    it needs no `header` and no `title`, so committing to the header arm would
 *    have turned a component that previews fine into one blocked on a required
 *    Snippet.
 *
 * @returns The chosen arm index (`-1` for "do not commit") and, per prop, the
 *   first arm that requires it.
 */
export function chooseExclusiveArm(arms: ReadonlyArray<ReadonlyMap<string, ArmMembership>>): {
  requiredInArm: ReadonlyMap<string, number>;
  chosenArm: number;
} {
  const exclusive = new Set<string>();
  for (const arm of arms) {
    for (const [name, membership] of arm) {
      if (membership.never) exclusive.add(name);
    }
  }

  const requiredInArm = new Map<string, number>();
  const armRequiresOne = arms.map((arm, armIndex) => {
    let requiresOne = false;
    for (const name of exclusive) {
      const membership = arm.get(name);
      if (membership === undefined || membership.never || membership.optional) continue;
      requiresOne = true;
      if (!requiredInArm.has(name)) requiredInArm.set(name, armIndex);
    }
    return requiresOne;
  });

  if (arms.length === 0 || !armRequiresOne.every(Boolean) || requiredInArm.size === 0) {
    return { requiredInArm: new Map(), chosenArm: -1 };
  }
  return { requiredInArm, chosenArm: Math.min(...requiredInArm.values()) };
}

/**
 * True for the `prop?: never` member an exclusive-union arm uses to say "not
 * this alternative". Semantically the prop is ABSENT from that arm.
 */
export function isNeverProperty(prop: PropertySignature): boolean {
  return prop.getTypeNode()?.getKind() === SyntaxKind.NeverKeyword;
}

/**
 * Classify a checker-resolved property type. `null`/`undefined` arms are
 * stripped first: an optional `string` prop resolves to `string | undefined`,
 * which would otherwise fall through every branch and land back on `unknown`.
 */
function controlKindFromResolvedPropertyType(type: Type): ControlKind {
  const bare = type.getNonNullableType();
  if (isSnippetType(bare)) return { kind: 'snippet' };
  return inferControlKindFromResolvedType(bare) ?? { kind: 'unknown', rawType: bare.getText() };
}

/**
 * True for the `prop?: never` member an exclusive-union arm uses to say "not
 * this alternative".
 */
export function isNeverSymbol(symbol: TsSymbol): boolean {
  const declaration = propertySignatureOf(symbol);
  return declaration?.getTypeNode()?.getKind() === SyntaxKind.NeverKeyword;
}

/** The `PropertySignature` a resolved symbol was declared by, if it has one. */
function propertySignatureOf(symbol: TsSymbol): PropertySignature | undefined {
  for (const declaration of symbol.getDeclarations()) {
    if (declaration.getKind() === SyntaxKind.PropertySignature) {
      return declaration.asKindOrThrow(SyntaxKind.PropertySignature);
    }
  }
  return undefined;
}

/** The JSDoc description attached to a resolved property's declaration. */
function descriptionFromSymbol(symbol: TsSymbol): string | undefined {
  const text =
    propertySignatureOf(symbol)
      ?.getJsDocs()
      .map((doc) => doc.getDescription().trim())
      .join('') ?? '';
  return text === '' ? undefined : text;
}

/**
 * Classify a resolved property, preferring its DECLARATION's type node over
 * asking the checker for the property's type.
 *
 * Both give the same answer, but `getTypeAtLocation` instantiates the type,
 * which for props inherited from `HTMLAttributes<…>` is the expensive path and
 * is paid once per prop per union arm. The node walk is also higher fidelity: a
 * string-literal union keeps its authored option order, which the checker does
 * not promise.
 */
function controlKindFromResolvedSymbol(symbol: TsSymbol, at: Node): ControlKind {
  const typeNode = propertySignatureOf(symbol)?.getTypeNode();
  if (typeNode?.getKind() === SyntaxKind.ImportType) {
    // A mapped union can expose `Snippet` as `import('svelte').Snippet`
    // rather than a TypeReference. Resolve only this rare node through the
    // checker; instantiating every HTML attribute here is prohibitively costly.
    return controlKindFromResolvedPropertyType(symbol.getTypeAtLocation(at));
  }
  if (typeNode !== undefined) {
    return inferControlKindFromTypeNode(
      typeNode,
      typeNode.getText(),
      symbol.hasFlags(SymbolFlags.Optional) ? 0 : MAX_SHAPE_DEPTH,
    );
  }
  // No declaration node (a mapped or synthesized property) — the checker is the
  // only way to see it. Deliberately NOT used as a fallback when the node walk
  // returns `unknown`: instantiating these types is the expensive path, and
  // paying it to re-derive the same `unknown` roughly doubled the cost of a cold
  // manifest build. What this pass exists to recover is OPTIONALITY, which is
  // read off the symbol either way.
  return controlKindFromResolvedPropertyType(symbol.getTypeAtLocation(at));
}

/**
 * Resolve one prop against the checker, merging across the arms of a top-level
 * union.
 *
 * Optionality merges the SAME way the syntactic union path does: a prop that is
 * absent from any arm, or optional in any arm, is optional overall. That is the
 * conservative direction — a prop the caller may legally omit must never be
 * reported as required, because "required" is what suppresses the generated
 * preview.
 *
 * Returns `undefined` when no arm declares the prop, leaving it to the existing
 * `{ kind: 'unknown', rawType: '?' }` default.
 */
export function resolvePropTypeInfo(
  armProperties: ReadonlyArray<ReadonlyMap<string, TsSymbol>>,
  at: Node,
  name: string,
  chosenArm: number,
  requiredInArm: ReadonlyMap<string, number>,
): TypeInfo | undefined {
  let found = false;
  let optional = false;
  let description: string | undefined;
  const controls: ControlKind[] = [];

  for (const properties of armProperties) {
    const symbol = properties.get(name);
    // A `never`-typed member is how an exclusive arm says "not this
    // alternative" — semantically absent, exactly like a missing symbol. Without
    // this, arm B's `label?: never` contributed an `unknown` control that
    // disagreed with arm A's `string`, and the merged result was `unknown`.
    if (symbol === undefined || isNeverSymbol(symbol)) {
      // Absent from this arm — a caller picking this arm omits it.
      optional = true;
      continue;
    }
    found = true;
    if (symbol.hasFlags(SymbolFlags.Optional)) optional = true;
    description ??= descriptionFromSymbol(symbol);
    controls.push(controlKindFromResolvedSymbol(symbol, at));
  }

  if (!found) return undefined;

  // Arms that disagree on the control kind can't drive one control, so the type
  // text lists what each accepts. Keep the resolved optionality though — that is
  // the half that unblocks the preview.
  const first = controls[0] ?? { kind: 'unknown', rawType: '?' };
  const allAgree =
    first.kind !== 'unknown' && controls.every((control) => control.kind === first.kind);

  return {
    control: allAgree
      ? first
      : { kind: 'unknown', rawType: mergeTypeTexts(controls.map(typeTextOfControl)) },
    // Exclusive alternatives (`{ a: string } | { b: string }`) are each optional
    // across the union as a whole, so seeding every one of them to `''` supplies
    // either all or none — and a component enforcing "exactly one" rejects both.
    // Commit to the first arm's required props; the rest stay optional, seed to
    // `''`, and are dropped from the snippet and the mount alike.
    optional: requiredInArm.get(name) === chosenArm ? false : optional,
    description,
  };
}
