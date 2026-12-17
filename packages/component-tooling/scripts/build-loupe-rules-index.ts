/**
 * Rebuilds the pinned copy of Loupe's rule index, `src/loupe-rules.index.json`, which the metadata
 * check reads to refuse a claim on a rule that does not exist. Loupe is not a dependency of this
 * repository, so the index is data kept here, with the version of Loupe it came from.
 *
 * ```sh
 * bun packages/component-tooling/scripts/build-loupe-rules-index.ts <path to a Loupe checkout or installed plugin>
 * bun packages/component-tooling/scripts/build-loupe-rules-index.ts <path> --output <file>
 * ```
 *
 * The path is a directory holding `skills/ui-rules/rules.index.json` and the version in its
 * `plugin.json`, `.claude-plugin/plugin.json` or `package.json`. Only each rule's ID, title,
 * category and tier are kept: the card path is Loupe's own.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { prettier } from './lib/node-prettier.ts';

/** The pinned index. */
export const PINNED_INDEX_PATH = join(import.meta.dir, '../src/loupe-rules.index.json');

/** The command that rebuilds it, for the messages that point at it. */
export const BUILD_LOUPE_RULES_INDEX_COMMAND =
  'bun packages/component-tooling/scripts/build-loupe-rules-index.ts';

export type LoupeRulesIndex = {
  loupeVersion: string;
  rules: Array<{ id: string; title: string; category: string; tier: string }>;
};

const RULES_INDEX_PATH = join('skills', 'ui-rules', 'rules.index.json');
const MANIFESTS = ['plugin.json', join('.claude-plugin', 'plugin.json'), 'package.json'];

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readVersion(loupePath: string): string {
  for (const manifest of MANIFESTS) {
    const file = join(loupePath, manifest);
    if (!existsSync(file)) continue;
    const value = readJson(file);
    if (isRecord(value) && typeof value['version'] === 'string' && value['version'] !== '') {
      return value['version'];
    }
  }
  throw new Error(
    `No Loupe version in ${MANIFESTS.map((name) => join(loupePath, name)).join(', ')}.`,
  );
}

/** The rule index of the Loupe at `loupePath`, with the version of that Loupe. */
export function buildLoupeRulesIndex(loupePath: string): LoupeRulesIndex {
  const file = join(loupePath, RULES_INDEX_PATH);
  if (!existsSync(file)) {
    throw new Error(`${file} does not exist: pass a Loupe checkout or an installed Loupe plugin.`);
  }
  const listed = readJson(file);
  if (!Array.isArray(listed) || listed.length === 0) {
    throw new Error(`${file} must hold a non-empty array of rules.`);
  }
  const seen = new Set<string>();
  const rules = listed.map((rule: unknown, position) => {
    if (!isRecord(rule)) throw new Error(`${file}: rule ${position} is not an object.`);
    const { id, title, category, tier } = rule;
    if (typeof id !== 'string' || !/^UI-[0-9]{3}$/.test(id)) {
      throw new Error(`${file}: rule ${position} has the id ${JSON.stringify(id)}, not UI-NNN.`);
    }
    if (seen.has(id)) throw new Error(`${file}: the rule ${id} is listed twice.`);
    seen.add(id);
    for (const [field, value] of Object.entries({ title, category, tier })) {
      if (typeof value !== 'string' || value === '') {
        throw new Error(`${file}: ${id} has no ${field}.`);
      }
    }
    return { id, title: title as string, category: category as string, tier: tier as string };
  });
  return {
    loupeVersion: readVersion(loupePath),
    rules: rules.toSorted((left, right) => left.id.localeCompare(right.id)),
  };
}

/** Write the index at `output`, formatted as the repository formats JSON. */
export async function writeLoupeRulesIndex(
  loupePath: string,
  output: string = PINNED_INDEX_PATH,
): Promise<LoupeRulesIndex> {
  const index = buildLoupeRulesIndex(loupePath);
  const options = await prettier.resolveConfig(output);
  writeFileSync(
    output,
    await prettier.format(JSON.stringify(index), { ...options, filepath: output }),
  );
  return index;
}

if (import.meta.main) {
  const [loupePath, flag, output] = process.argv.slice(2);
  if (
    loupePath === undefined ||
    (flag !== undefined && (flag !== '--output' || output === undefined))
  ) {
    process.stderr.write(
      `Usage: ${BUILD_LOUPE_RULES_INDEX_COMMAND} <Loupe path> [--output <file>]\n`,
    );
    process.exit(2);
  }
  try {
    const index = await writeLoupeRulesIndex(loupePath, output);
    process.stdout.write(
      `Loupe ${index.loupeVersion}: ${index.rules.length} rules written to ${output ?? PINNED_INDEX_PATH}\n`,
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
