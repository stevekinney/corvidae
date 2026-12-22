import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import ts from 'typescript';

/** A facade is emitted into the original graph so replacement modules share its instances. */
export type ExampleFacade = {
  path: string;
  importer: string;
  specifier: string;
  names: Set<string>;
  namespace: boolean;
  defaultExport: boolean;
};

export type DevelopmentFacades = {
  target: 'browser' | 'server';
  facades: Map<string, ExampleFacade>;
  examples: Map<string, Map<string, ExampleFacade>>;
};

/** Collect only syntactically static imports; unsupported forms force a later full build. */
export function exampleImports(
  source: string,
): Map<string, { names: Set<string>; namespace: boolean; defaultExport: boolean }> | null {
  if (/\b(?:import\s*\(|require\s*\()/.test(source)) return null;
  const imports = new Map<
    string,
    { names: Set<string>; namespace: boolean; defaultExport: boolean }
  >();
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const file = ts.createSourceFile(
      'example.ts',
      match[1]!,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    for (const statement of file.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) return null;
      if (!ts.isImportDeclaration(statement)) continue;
      if (
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !statement.importClause ||
        statement.attributes
      )
        return null;
      const clause = statement.importClause;
      if (clause.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      const entry = imports.get(specifier) ?? {
        names: new Set<string>(),
        namespace: false,
        defaultExport: false,
      };
      if (clause.name) entry.defaultExport = true;
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) entry.namespace = true;
      else if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) {
          const name = element.propertyName ?? element.name;
          if (!ts.isIdentifier(name)) return null;
          if (!element.isTypeOnly) entry.names.add(name.text);
        }
      if (!entry.defaultExport && !entry.namespace && entry.names.size === 0) return null;
      imports.set(specifier, entry);
    }
  }
  return imports;
}

/** Group imports resolving to the same dependency; target-specific equality is checked after build. */
export function registerExampleFacade(
  facades: Map<string, ExampleFacade>,
  importer: string,
  specifier: string,
  imported: { names: Set<string>; namespace: boolean; defaultExport: boolean },
): ExampleFacade | undefined {
  let resolved: string;
  try {
    resolved = Bun.resolveSync(specifier, dirname(importer));
  } catch {
    return undefined;
  }
  const key = `${specifier}\0${resolved}`;
  let facade = facades.get(key);
  if (!facade) {
    const id = createHash('sha256').update(key).digest('hex').slice(0, 24);
    facade = {
      path: join(dirname(importer), `.example-facade-${id}.js`),
      importer,
      specifier,
      names: new Set(),
      namespace: false,
      defaultExport: false,
    };
    facades.set(key, facade);
  }
  for (const name of imported.names) facade.names.add(name);
  facade.namespace ||= imported.namespace;
  facade.defaultExport ||= imported.defaultExport;
  return facade;
}

export function exampleFacadeSource(facade: ExampleFacade): string {
  const specifier = JSON.stringify(facade.specifier);
  const statements = facade.namespace ? [`export * from ${specifier};`] : [];
  const exports = new Set(facade.names);
  if (facade.defaultExport) exports.add('default');
  const names = [...exports].toSorted();
  if (names.length > 0) statements.push(`export { ${names.join(', ')} } from ${specifier};`);
  return statements.join('\n');
}
