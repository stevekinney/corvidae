import {
  exampleCodeFromSource,
  readExecutableExamples,
} from '@lostgradient/component-tooling/scripts/lib/component-example-code.ts';
import {
  extractExampleMetadataFromSource,
  readExampleMetadata,
  requireExampleMetadata,
} from '@lostgradient/component-tooling/scripts/lib/example-metadata.ts';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { isJsonValue } from './component-documentation-reference.ts';
import type { JsonValue } from './component-documentation-types.ts';
import {
  documentationComponentStylesheetUrl,
  documentationExampleStylesheetUrls,
  exampleDirectory,
  examplePath,
} from './component-sources.ts';
import {
  discoverComponentDefinition,
  discoverExamples,
  discoverExamplesForDefinition,
  type DiscoveredComponent,
} from './discover.ts';
import type { ComponentChange } from './prepared-component-facts.ts';

export type LiveExamples = {
  documents: Map<string, JsonValue>;
  sources: Map<string, string>;
  metadata: Map<string, Awaited<ReturnType<typeof loadExampleMetadataUncached>>>;
};

/** A conservative proof that only unused, literal metadata changed in an example. */
function metadataIndependentSource(source: string): string | undefined {
  const scripts = [...source.matchAll(/<script\b[^>]*\bmodule\b[^>]*>([\s\S]*?)<\/script>/g)];
  if (scripts.length !== 1) return undefined;
  const match = scripts[0]!;
  const script = match[1]!;
  const offset = match.index! + match[0].indexOf(script);
  const file = ts.createSourceFile(
    'example.ts',
    script,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const fields = new Set(['title', 'description', 'featured']);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const declarations = statement.declarationList.declarations;
    const named = declarations.filter(
      (declaration) => ts.isIdentifier(declaration.name) && fields.has(declaration.name.text),
    );
    if (named.length === 0) continue;
    if (
      declarations.length !== 1 ||
      !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    )
      return undefined;
    const declaration = named[0]!;
    const initializer = declaration.initializer;
    if (
      !initializer ||
      !(
        ts.isStringLiteral(initializer) ||
        ts.isNoSubstitutionTemplateLiteral(initializer) ||
        initializer.kind === ts.SyntaxKind.TrueKeyword
      )
    )
      return undefined;
    ranges.push({ start: offset + statement.getStart(file), end: offset + statement.end });
  }
  if (ranges.length < 2) return undefined;
  let remainder = source;
  for (const range of ranges.toReversed())
    remainder = remainder.slice(0, range.start) + remainder.slice(range.end);
  // Treat even strings and comments as possible references: false negatives rebuild safely.
  if (/\b(?:title|description|featured|eval|Function)\b|\\u/i.test(remainder)) return undefined;
  return remainder;
}

export function exampleMetadataOnlyEdit(previous: string, next: string): boolean {
  const before = metadataIndependentSource(previous);
  return before !== undefined && before === metadataIndependentSource(next);
}

export async function loadExampleMetadataUncached(componentName: string) {
  const componentDefinition = await discoverComponentDefinition(componentName);
  const scenarios = await discoverExamples(componentName);
  const componentStylesheetUrl =
    componentDefinition === undefined
      ? null
      : documentationComponentStylesheetUrl(componentDefinition.source, componentName);
  // Every example lives in the shared playground tree, including extracted
  // Chat and Editor pages, so its Cinder imports need opt-in sidecars too.
  // The documented package's own stylesheet remains additive.
  const componentStylesheetUrls = [
    ...(componentDefinition === undefined
      ? []
      : documentationExampleStylesheetUrls(componentDefinition.source, componentName, scenarios)),
    ...(componentStylesheetUrl === null ? [] : [componentStylesheetUrl]),
  ].filter((stylesheetUrl, index, urls) => urls.indexOf(stylesheetUrl) === index);
  const examples =
    componentDefinition === undefined
      ? []
      : await Promise.all(
          scenarios.map(async (scenario) => {
            const filePath = examplePath(componentDefinition.source, componentName, scenario);
            const meta = await readExampleMetadata(filePath);
            return { scenario, ...meta };
          }),
        );

  return { componentStylesheetUrls, examples };
}

/** Stage example changes without mutating the last successful generation. */
export async function prepareLiveExamples(
  previous: LiveExamples,
  definitions: readonly DiscoveredComponent[],
  affected: ComponentChange,
  requiresDocumentBuild: boolean,
): Promise<LiveExamples> {
  const examples = new Map(previous.documents);
  const exampleSources = new Map(previous.sources);
  const exampleMetadata = new Map(previous.metadata);
  // Page styles follow imports through implementations and example helpers, even when
  // the page itself isn't a type dependent. Recompute only as pages are requested.
  if (
    affected.unknown ||
    (requiresDocumentBuild && affected.owners.size > 0) ||
    [...affected.other].some(
      (path) => /\.(css|ts|svelte)$/.test(path) || path.endsWith('/package.json'),
    )
  )
    exampleMetadata.clear();

  const edits = new Map(affected.examples);
  const rebuild = new Set<string>();
  if (affected.unknown) {
    // No reliable path means the file inventory, order, and cached snippets can all be stale.
    edits.clear();
    exampleSources.clear();
    for (const definition of definitions) {
      rebuild.add(definition.name);
      edits.set(definition.name, new Set(await discoverExamplesForDefinition(definition)));
    }
  } else if ([...affected.other].some((path) => path.endsWith('.meta.json'))) {
    for (const { filePath, name } of definitions) {
      if (!affected.other.has(join(dirname(filePath), `${name}.meta.json`))) continue;
      rebuild.add(name);
      if (!edits.has(name)) edits.set(name, new Set());
    }
  }
  for (const [name, scenarios] of edits) {
    const definition = definitions.find((entry) => entry.name === name);
    if (!definition) {
      throw new Error(`Unknown example owner ${name}`);
    }
    for (const scenario of scenarios) {
      const file = Bun.file(examplePath(definition.source, name, scenario));
      const key = `${name}/${scenario}`;
      if (await file.exists()) exampleSources.set(key, await file.text());
      else exampleSources.delete(key);
    }
    const previousMetadata = exampleMetadata.get(name);
    if (previousMetadata && scenarios.size > 0) {
      const allScenarios = await discoverExamplesForDefinition(definition);
      const entries = new Map(
        previousMetadata.examples.map((example) => [example.scenario, example]),
      );
      for (const scenario of scenarios) {
        if (!allScenarios.includes(scenario)) entries.delete(scenario);
        else
          entries.set(scenario, {
            scenario,
            ...extractExampleMetadataFromSource(exampleSources.get(`${name}/${scenario}`)!),
          });
      }
      const componentStylesheetUrl = documentationComponentStylesheetUrl(definition.source, name);
      const componentStylesheetUrls = [
        ...documentationExampleStylesheetUrls(definition.source, name, allScenarios),
        ...(componentStylesheetUrl === null ? [] : [componentStylesheetUrl]),
      ].filter((url, index, urls) => urls.indexOf(url) === index);
      exampleMetadata.set(name, {
        componentStylesheetUrls,
        examples: allScenarios.map((scenario) => {
          const entry = entries.get(scenario);
          if (!entry) throw new Error(`Missing example metadata for ${name}/${scenario}`);
          return entry;
        }),
      });
    }
    const path = join(dirname(definition.source.manifestPath), name, 'examples.json');
    const stored = Bun.file(path);
    const current = examples.has(name)
      ? examples.get(name)
      : (await stored.exists())
        ? await stored.json()
        : null;
    if (
      current !== null &&
      (!isJsonValue(current) ||
        !current ||
        Array.isArray(current) ||
        typeof current !== 'object' ||
        !Array.isArray(current['examples']) ||
        typeof current['$schema'] !== 'string')
    )
      throw new Error(`Invalid examples for ${name}`);
    const entries = current === null ? [] : [...current['examples']];
    let scenarioStructureChanged = current === null || rebuild.has(name);
    for (const scenario of scenarios) {
      if (scenarioStructureChanged) break;
      const source = exampleSources.get(`${name}/${scenario}`);
      const position = entries.findIndex(
        (entry) =>
          entry && typeof entry === 'object' && !Array.isArray(entry) && entry['id'] === scenario,
      );
      if (position < 0 || source === undefined) {
        scenarioStructureChanged = true;
        break;
      }
      entries[position] = {
        id: scenario,
        ...requireExampleMetadata(source, `${name}/${scenario}`),
        code: exampleCodeFromSource(source, `${name}/${scenario}`),
      };
    }
    const value = scenarioStructureChanged
      ? (readExecutableExamples(
          dirname(definition.filePath),
          name,
          definition.importPath,
          current?.['$schema'] ??
            '../../../../packages/component-tooling/src/schemas/examples.schema.json',
          exampleDirectory(definition.source, name),
        ) ?? null)
      : { ...current, examples: entries };
    if (!isJsonValue(value)) throw new Error(`Invalid examples for ${name}`);
    examples.set(name, value);
  }
  return { documents: examples, sources: exampleSources, metadata: exampleMetadata };
}
