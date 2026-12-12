/**
 * Regenerates the checked-in protocol types from the installed Codex binary, or with `--check`
 * verifies that they are what the binary generates now. Run it by hand, and when the pinned release
 * (`PINNED_CODEX_VERSION` in `src/version.ts`) is raised; no package script, `bun run check`,
 * `bun run validate` or `lint:guards` runs it.
 *
 *   bun packages/codex-app-server/scripts/protocol.ts           regenerate src/protocol
 *   bun packages/codex-app-server/scripts/protocol.ts --check   fail when they differ
 *
 * Exit status: 0 when the types match (or were written), 1 when they differ, 2 when the binary is
 * absent or is not the pinned release.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { PINNED_CODEX_VERSION } from '../src/version.ts';

const PROTOCOL_DIRECTORY = join(import.meta.dirname, '..', 'src', 'protocol');
const BINARY = process.env['CODEX_BINARY'] ?? 'codex';

function installedVersion(): string | undefined {
  try {
    const output = execFileSync(BINARY, ['--version'], { encoding: 'utf8' });
    return /(\d+\.\d+\.\d+)/.exec(output)?.[1];
  } catch {
    return undefined;
  }
}

function filesUnder(directory: string): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else files.set(relative(directory, path), readFileSync(path, 'utf8'));
    }
  };
  visit(directory);
  return files;
}

function differences(expected: Map<string, string>, actual: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [path, content] of actual) {
    if (!expected.has(path)) found.push(`missing from the checked-in types: ${path}`);
    else if (expected.get(path) !== content) found.push(`changed: ${path}`);
  }
  for (const path of expected.keys()) {
    if (!actual.has(path)) found.push(`no longer generated: ${path}`);
  }
  return found;
}

async function main(): Promise<number> {
  const check = process.argv.includes('--check');
  const version = installedVersion();
  if (version === undefined) {
    console.error(`The Codex binary "${BINARY}" is absent. Install Codex ${PINNED_CODEX_VERSION}.`);
    return 2;
  }
  if (version !== PINNED_CODEX_VERSION) {
    console.error(
      `Codex ${version} is installed but the pinned release is ${PINNED_CODEX_VERSION}. Install ${PINNED_CODEX_VERSION}, or raise the pin in src/version.ts and regenerate.`,
    );
    return 2;
  }
  const generated = mkdtempSync(join(tmpdir(), 'codex-protocol-'));
  try {
    execFileSync(BINARY, ['app-server', 'generate-ts', '--out', generated], { stdio: 'pipe' });
    if (!check) {
      await rm(PROTOCOL_DIRECTORY, { recursive: true, force: true });
      await cp(generated, PROTOCOL_DIRECTORY, { recursive: true });
      console.log(`Wrote the Codex ${version} protocol types to ${PROTOCOL_DIRECTORY}.`);
      return 0;
    }
    const found = differences(filesUnder(PROTOCOL_DIRECTORY), filesUnder(generated));
    if (found.length === 0) {
      console.log(`The checked-in protocol types match what Codex ${version} generates.`);
      return 0;
    }
    console.error(`The checked-in protocol types differ from what Codex ${version} generates:`);
    for (const line of found.slice(0, 50)) console.error(`  ${line}`);
    if (found.length > 50) console.error(`  and ${found.length - 50} more`);
    return 1;
  } finally {
    rmSync(generated, { recursive: true, force: true });
  }
}

process.exitCode = await main();
