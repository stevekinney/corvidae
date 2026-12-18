/**
 * The `code` of an `*.examples.json` entry is derived from its example file, never authored.
 *
 * An example lives once, in `<component>/examples/<id>.example.svelte`. The entry's `code` is that
 * file as a consumer should copy it: the `<script module>` block (the playground's title and
 * description) removed and the page's mount-isolation harness stripped. `--fix` writes it and
 * `--check` fails when the committed value has drifted, so the two copies cannot disagree.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { stripExampleHarness } from './strip-example-harness.ts';

/** A `<script>` element that carries the `module` attribute, with the blank lines after it. */
const MODULE_SCRIPT_BLOCK = /<script\b[^>]*\bmodule\b[^>]*>[\s\S]*?<\/script>[^\S\n]*\n*/g;

/** The consumer-facing source of an example file: no module block, no harness. */
export function exampleCodeFromSource(source: string, scenarioKey: string): string {
  return stripExampleHarness(source.replace(MODULE_SCRIPT_BLOCK, ''), scenarioKey);
}

/**
 * Where a component's example files live: its own `examples/` directory when it has one, else the
 * examples workspace beside its package (`components/examples`, which holds every Cinder
 * component's examples under the same `src/components/<id>/examples/` path).
 */
export function examplesDirectory(componentDirectory: string): string {
  const own = join(componentDirectory, 'examples');
  if (existsSync(own)) return own;
  const workspaceRoot = join(componentDirectory, '..', '..', '..', '..');
  const shared = join(workspaceRoot, 'examples', 'src', 'components', basename(componentDirectory));
  return existsSync(join(shared, 'examples')) ? join(shared, 'examples') : own;
}

/** The ids of a component directory's example files, sorted. */
export function exampleFileIds(componentDirectory: string): string[] {
  const directory = examplesDirectory(componentDirectory);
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
    const file = join(examplesDirectory(componentDirectory), `${entry.id}.example.svelte`);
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
