/**
 * Cinder's settled-decisions ledger as one generated document. The `metadata` task writes it to
 * `.metadata/decisions.json`, which the package exports as `./decisions` the way it exports
 * `./guidance`, so the ledger ships inside the package and a reader takes it through that export.
 *
 * The document is the ledger's own text, `components/ui.decisions.json`, validated and never
 * re-serialized: a reader projects it (the Cinder MCP's `get_component`, `get_rule_guidance` and
 * `list_decisions` do) and never re-authors it, so a decision is served as the audit's flow wrote
 * it. An invalid ledger fails the task, so the package never ships one.
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DECISIONS_LEDGER_PATH, readDecisionsLedger } from './lib/decisions-ledger.ts';
import { decisionsMetadataPath } from './lib/metadata-files.ts';

/** Write the ledger of the repository that holds the package at `packageRoot` to its `.metadata/`. */
export async function writeDecisionsMetadata(
  packageRoot: string,
  output = decisionsMetadataPath(packageRoot),
): Promise<void> {
  const repositoryRoot = resolve(packageRoot, '..', '..');
  readDecisionsLedger(repositoryRoot);
  await Bun.write(output, readFileSync(join(repositoryRoot, DECISIONS_LEDGER_PATH), 'utf8'));
}
