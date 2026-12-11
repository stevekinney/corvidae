#!/usr/bin/env bun
/**
 * Make a new checkout usable: confirm it is this repository and install its locked dependencies.
 * Every way a Corvidae worktree is created runs this one step: Worktrunk's `pre-start` hook
 * (`.config/wt.toml`), `scripts/worktree/lifecycle.ts` for Claude Code's `WorktreeCreate` hook,
 * and chef's `scripts/chef/worktree.ts create`.
 *
 *   bun scripts/worktree/bootstrap.ts [<checkout>]
 *
 * It is finite and repeatable: it starts no server (`scripts/worktree/dev.ts start` does that on
 * request), copies nothing from another checkout, and a second run only re-checks the install.
 * Exit codes: 0 ready, 1 not this repository or the install failed, 2 invalid usage.
 *
 * @module bootstrap
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_CONFIGURATION_PATH, loadRepositoryConfig } from '../chef/repository-config.ts';

/** Why `checkout` is not a checkout of the repository `manifestName` names, or `undefined`. */
export function manifestProblem(checkout: string, manifestName: string): string | undefined {
  const path = join(checkout, 'package.json');
  let name: unknown;
  try {
    name = (JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown } | null)?.name;
  } catch (error) {
    return `could not read ${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
  return name === manifestName
    ? undefined
    : `${path} names ${JSON.stringify(name)}, not "${manifestName}"`;
}

/** The install command, split into its words; the configured one is a shell string. */
export function bootstrapCommand(installCommand: string): string[] {
  return ['sh', '-c', installCommand];
}

if (import.meta.main) {
  const [target, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || target?.startsWith('--') === true) {
    process.stderr.write('Usage: bun scripts/worktree/bootstrap.ts [<checkout>]\n');
    process.exitCode = 2;
  } else {
    const checkout = resolve(target ?? process.cwd());
    const config = loadRepositoryConfig(DEFAULT_CONFIGURATION_PATH);
    const problem = manifestProblem(checkout, config.manifestName);
    if (problem !== undefined) {
      process.stderr.write(`Not bootstrapping: ${problem}.\n`);
      process.exitCode = 1;
    } else {
      const install = Bun.spawnSync(bootstrapCommand(config.installCommand), {
        cwd: checkout,
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      process.exitCode = install.exitCode ?? 1;
    }
  }
}
