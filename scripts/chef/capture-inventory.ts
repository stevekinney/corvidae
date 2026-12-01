// The hosted design-review capture registry, read from committed source without importing it.
//
// `applications/interborough/scripts/design-review-capture.ts` decides which specifications the
// hosted capture and comparison workflows can run for each data mode. Both the landing verifier and
// the visual evidence planner read that registry here, so a planned comparison can name only a
// specification the workflow accepts. A test file that merely calls a capture helper is not in it.
import ts from 'typescript';

import { specificationPath } from './comparison-capture-scope.ts';

export const applicationPath = 'applications/interborough';
export const captureProducer = `${applicationPath}/scripts/design-review-capture.ts`;

function containsSyntaxError(node: ts.Node): boolean {
  return (
    (node.flags & ts.NodeFlags.ThisNodeHasError) !== 0 ||
    ts.forEachChild(node, (child) => containsSyntaxError(child) || undefined) === true
  );
}

function literalInventory(source: ts.SourceFile, name: string): ts.Expression {
  const declarations = source.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
  );
  const matches = declarations.filter(
    (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name,
  );
  const declaration = matches[0];
  if (
    matches.length !== 1 ||
    declaration?.initializer === undefined ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  )
    throw new Error(`expected one literal const ${name} in the capture producer inventory`);
  const value = declaration.initializer;
  return ts.isAsExpression(value) && value.type.getText(source) === 'const'
    ? value.expression
    : value;
}

function literalSpecification(value: ts.Expression): string {
  if (
    !ts.isStringLiteral(value) ||
    !specificationPath.safeParse(`${applicationPath}/${value.text}`).success
  )
    throw new Error('expected a literal specification path in the capture producer inventory');
  return value.text;
}

/** Read the hosted producer's unsharded mode lists from committed source without importing it. */
export function captureInventory(text: string) {
  const source = ts.createSourceFile(captureProducer, text, ts.ScriptTarget.Latest, true);
  if (containsSyntaxError(source))
    throw new Error('invalid TypeScript in the capture producer inventory');
  const showcase = literalInventory(source, 'SHOWCASE_SPECIFICATIONS');
  const stress = literalInventory(source, 'SPECIFICATIONS');
  if (!ts.isArrayLiteralExpression(showcase) || !ts.isObjectLiteralExpression(stress))
    throw new Error('expected a literal array and object in the capture producer inventory');
  const showcasePaths = [...new Set(showcase.elements.map(literalSpecification))];
  const keys = new Set<string>();
  const stressPaths = [
    ...new Set(
      stress.properties.map((property) => {
        // The producer uses Object.values, so accept its literal named properties in source order.
        if (
          !ts.isPropertyAssignment(property) ||
          !ts.isIdentifier(property.name) ||
          property.name.text === '__proto__' ||
          keys.has(property.name.text)
        )
          throw new Error(
            'expected distinct literal stress properties in the capture producer inventory',
          );
        keys.add(property.name.text);
        return literalSpecification(property.initializer);
      }),
    ),
  ];
  if (showcasePaths.length === 0 || stressPaths.length === 0)
    throw new Error('empty capture producer inventory');
  return {
    showcase: showcasePaths,
    stress: stressPaths,
    both: [...new Set([...showcasePaths, ...stressPaths])],
  };
}

/**
 * The listed specifications the workflow can select: the file exists and its name is unique among
 * the list, because the workflow takes a bare name and refuses an ambiguous one.
 */
export function selectableSpecifications(
  specifications: readonly string[],
  paths: ReadonlySet<string>,
) {
  const byBasename = new Map<string, string[]>();
  for (const spec of specifications) {
    const name = spec.slice(spec.lastIndexOf('/') + 1);
    const matching = byBasename.get(name) ?? [];
    matching.push(`${applicationPath}/${spec}`);
    byBasename.set(name, matching);
  }
  return new Set(
    [...byBasename.values()].flatMap((matches) =>
      matches.length === 1 && matches[0] !== undefined && paths.has(matches[0]) ? matches : [],
    ),
  );
}

/** The data a registered specification is captured with: showcase wins where both lists hold it. */
export type CaptureData = 'showcase' | 'stress';

/**
 * The repository paths of every specification the hosted workflow can run, with the data that
 * holds it. An unreadable or malformed registry yields none: no comparison can then be planned.
 */
export function registeredCaptures(
  producerSource: string | undefined,
  paths: ReadonlySet<string>,
): Map<string, CaptureData> {
  const registered = new Map<string, CaptureData>();
  if (producerSource === undefined) return registered;
  let inventory: ReturnType<typeof captureInventory>;
  try {
    inventory = captureInventory(producerSource);
  } catch {
    return registered;
  }
  for (const path of selectableSpecifications(inventory.stress, paths))
    registered.set(path, 'stress');
  for (const path of selectableSpecifications(inventory.showcase, paths))
    registered.set(path, 'showcase');
  return registered;
}
