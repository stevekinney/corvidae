/**
 * The `code` of an `*.examples.json` entry is derived from its example file, never authored.
 *
 * An example lives once, in `<component>/examples/<id>.example.svelte` (a Cinder component's lives in
 * the examples workspace, `components/examples/src/components/<component>/examples/`). The entry's `code` is that
 * file as a consumer should copy it: the `<script module>` block (the playground's title and
 * description) removed and the page's mount-isolation harness stripped. `--fix` writes it and
 * `--check` fails when the committed value has drifted, so the two copies cannot disagree.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CORE_ROOT, examplesPackageRoot } from './component-families.ts';
import { readComponentMeta } from './component-meta.ts';
import { requireExampleMetadata } from './example-metadata.ts';
import { stripExampleHarness } from './strip-example-harness.ts';

/** A `<script>` element that carries the `module` attribute, with the blank lines after it. */
const MODULE_SCRIPT_BLOCK = /<script\b[^>]*\bmodule\b[^>]*>[\s\S]*?<\/script>[^\S\n]*\n*/g;

/** The consumer-facing source of an example file: no module block, no harness. */
export function exampleCodeFromSource(source: string, scenarioKey: string): string {
  return stripExampleHarness(source.replace(MODULE_SCRIPT_BLOCK, ''), scenarioKey);
}

/**
 * The directory holding a component's example files: its own `examples/` folder, else, for a Cinder
 * component, the examples workspace's `src/components/<component>/examples/`.
 */
export function exampleDirectory(componentDirectory: string, componentId: string): string {
  const own = join(componentDirectory, 'examples');
  if (existsSync(own)) return own;
  const workspace = examplesPackageRoot(CORE_ROOT);
  if (workspace === undefined) return own;
  const shared = join(workspace, 'src', 'components', componentId, 'examples');
  return existsSync(shared) ? shared : own;
}

/** Read each executable scenario once and build the public examples document. */
export function readExecutableExamples(
  componentDirectory: string,
  componentId: string,
  publicImport: string,
  schema: string,
  directory = exampleDirectory(componentDirectory, componentId),
) {
  const ids = existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name.endsWith('.example.svelte'))
        .map((name) => name.slice(0, -'.example.svelte'.length))
        .toSorted()
    : [];
  const result = readComponentMeta(componentDirectory, componentId);
  if (!result.ok) throw new Error(result.error.reason);
  const order = result.metadata.exampleOrder ?? ids;
  if (order.length !== ids.length || order.some((id) => !ids.includes(id))) {
    throw new Error(`${componentId}: exampleOrder must list every scenario exactly once`);
  }
  if (ids.length === 0) return undefined;
  return {
    $schema: schema,
    component: componentId,
    import: publicImport,
    examples: order.map((id) => {
      const source = readFileSync(join(directory, `${id}.example.svelte`), 'utf8');
      const metadata = requireExampleMetadata(source, `${componentId}/${id}`);
      return { id, ...metadata, code: exampleCodeFromSource(source, `${componentId}/${id}`) };
    }),
  };
}

/** The ids of a component's example files, sorted. */
export function exampleFileIds(componentDirectory: string, componentId: string): string[] {
  const directory = exampleDirectory(componentDirectory, componentId);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.example.svelte'))
    .map((name) => name.slice(0, -'.example.svelte'.length))
    .toSorted();
}

/** The path of a component's authored examples file. */
function examplesJsonPath(componentDirectory: string, componentId: string): string {
  return join(componentDirectory, `${componentId}.examples.json`);
}

type ExampleEntry = { id: string; code: string } & Record<string, unknown>;
type ExamplesDocument = { examples: ExampleEntry[] } & Record<string, unknown>;

/**
 * Compare every entry's `code` with its example file; with `write`, rewrite the drifted ones.
 * Entries with no file are left to the check. Returns the ids whose code was out of date.
 */
export function syncExampleCode(
  componentDirectory: string,
  componentId: string,
  write: boolean,
): { drifted: string[]; failures: string[] } {
  const path = examplesJsonPath(componentDirectory, componentId);
  const drifted: string[] = [];
  const failures: string[] = [];
  if (!existsSync(path)) return { drifted, failures };
  const document = JSON.parse(readFileSync(path, 'utf8')) as ExamplesDocument;
  for (const entry of document.examples) {
    const file = join(
      exampleDirectory(componentDirectory, componentId),
      `${entry.id}.example.svelte`,
    );
    if (!existsSync(file)) continue;
    let code: string;
    try {
      code = exampleCodeFromSource(readFileSync(file, 'utf8'), `${componentId}/${entry.id}`);
    } catch (error) {
      failures.push(`${entry.id}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (entry.code === code) continue;
    drifted.push(entry.id);
    entry.code = code;
  }
  if (write && drifted.length > 0) {
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
  }
  return { drifted, failures };
}
