import {
  type Project,
  type PropertySignature,
  SymbolFlags,
  SyntaxKind,
  type TypeNode,
} from 'ts-morph';
import type { ControlKind } from './component-analysis-types.ts';
import { inferControlKindFromTypeNode, MAX_SHAPE_DEPTH } from './component-control-analysis.ts';
import {
  chooseExclusiveArm,
  collectPropertiesFromTypeNode,
  isNeverProperty,
  isNeverSymbol,
  mergeTypeTexts,
  resolvePropTypeInfo,
  type TypeInfo,
} from './component-type-helpers.ts';

export function extractTypeInfo(
  sf: ReturnType<Project['createSourceFile']>,
  componentName: string,
  propNames: readonly string[],
): Map<string, TypeInfo> {
  const propsAliasName = `${componentName}Props`;
  const propsAlias = sf.getTypeAlias(propsAliasName);

  if (propsAlias === undefined) return new Map();

  const typeNode = propsAlias.getTypeNode();
  if (typeNode === undefined) return new Map();

  const result = new Map<string, TypeInfo>();

  function processTypeNode(node: TypeNode): void {
    const nodeKind = node.getKind();

    // Discriminated union at the top level: walk all arms and merge
    if (nodeKind === SyntaxKind.UnionType) {
      const union = node.asKindOrThrow(SyntaxKind.UnionType);
      const perArmMaps: Array<Map<string, PropertySignature>> = [];

      for (const arm of union.getTypeNodes()) {
        const armMap = new Map<string, PropertySignature>();
        collectPropertiesFromTypeNode(arm, armMap);
        perArmMaps.push(armMap);
      }

      // Merge: collect all unique prop names across arms
      const allNames = new Set<string>();
      for (const armMap of perArmMaps) {
        for (const name of armMap.keys()) allNames.add(name);
      }

      // Commit to one alternative of an `exactly one of` union — see
      // `chooseExclusiveArm` for the idiom and the two guards that keep it from
      // firing on ordinary unions.
      const { requiredInArm, chosenArm } = chooseExclusiveArm(
        perArmMaps.map(
          (armMap) =>
            new Map(
              [...armMap].map(([name, prop]) => [
                name,
                { never: isNeverProperty(prop), optional: prop.hasQuestionToken() },
              ]),
            ),
        ),
      );

      for (const name of allNames) {
        // Gather all type texts from arms that have this prop
        const typeTexts: string[] = [];
        let firstProp: PropertySignature | undefined;
        let description: string | undefined;
        let optional = false;

        for (const armMap of perArmMaps) {
          const prop = armMap.get(name);
          // `b?: never` is how an arm says "not this alternative" — semantically
          // the prop is ABSENT from that arm, not present with type `never`.
          if (prop !== undefined && !isNeverProperty(prop)) {
            const tn = prop.getTypeNode();
            typeTexts.push(tn?.getText() ?? '?');
            if (firstProp === undefined) {
              firstProp = prop;
              description =
                prop
                  .getJsDocs()
                  .map((d) => d.getDescription().trim())
                  .join('') || undefined;
            }
            if (prop.hasQuestionToken()) optional = true;
          } else {
            // Prop missing from this arm → it's optional overall
            optional = true;
          }
        }

        if (firstProp === undefined) continue;

        // …except the chosen arm's own required prop: the playground commits to
        // that alternative so exactly one of the group is supplied.
        if (requiredInArm.get(name) === chosenArm) optional = false;

        // If all arms agree on type text, use that; otherwise list what each accepts
        const uniqueTexts = [...new Set(typeTexts)];
        let control: ControlKind;
        if (uniqueTexts.length === 1 && firstProp !== undefined) {
          control = inferControlKindFromTypeNode(
            firstProp.getTypeNode(),
            uniqueTexts[0] ?? '?',
            optional ? 0 : MAX_SHAPE_DEPTH,
          );
        } else {
          control = { kind: 'unknown', rawType: mergeTypeTexts(typeTexts) };
        }

        result.set(name, { control, optional, description });
      }

      return;
    }

    // TypeLiteral, IntersectionType, TypeReference — collect all properties
    const propMap = new Map<string, PropertySignature>();
    collectPropertiesFromTypeNode(node, propMap);

    for (const [name, prop] of propMap) {
      const typeNodeForProp = prop.getTypeNode();
      const typeText = typeNodeForProp?.getText() ?? '?';
      const optional = prop.hasQuestionToken();
      const control = inferControlKindFromTypeNode(
        typeNodeForProp,
        typeText,
        optional ? 0 : MAX_SHAPE_DEPTH,
      );
      const description =
        prop
          .getJsDocs()
          .map((d) => d.getDescription().trim())
          .join('') || undefined;

      result.set(name, { control, optional, description });
    }
  }

  processTypeNode(typeNode);

  // Gap-fill from the checker. Only props the syntactic walk MISSED are looked
  // up — where it produced an answer, that answer stands.
  //
  // The checker work is gated on there BEING a gap, and each arm's property list
  // is materialized once rather than per prop name. Both matter: resolving these
  // types pulls in the whole of `svelte/elements`, and doing it per name per arm
  // made a cold manifest build several times slower.
  const missing = propNames.filter((name) => !result.has(name));
  if (missing.length > 0) {
    const aliasType = propsAlias.getType();
    const arms = aliasType.isUnion() ? aliasType.getUnionTypes() : [aliasType];
    const armProperties = arms.map(
      (arm) => new Map(arm.getProperties().map((symbol) => [symbol.getName(), symbol])),
    );
    // Which arm first REQUIRES each missing prop — see the exclusive-union note
    // in `resolvePropTypeInfo`. Computed once over the whole missing set so the
    // choice is consistent across the alternatives of one group.
    const { requiredInArm, chosenArm } = chooseExclusiveArm(
      armProperties.map(
        (properties) =>
          new Map(
            missing.flatMap((name) => {
              const symbol = properties.get(name);
              if (symbol === undefined) return [];
              return [
                [
                  name,
                  { never: isNeverSymbol(symbol), optional: symbol.hasFlags(SymbolFlags.Optional) },
                ] as const,
              ];
            }),
          ),
      ),
    );

    for (const name of missing) {
      const resolved = resolvePropTypeInfo(
        armProperties,
        propsAlias,
        name,
        chosenArm,
        requiredInArm,
      );
      if (resolved !== undefined) result.set(name, resolved);
    }
  }

  return result;
}
