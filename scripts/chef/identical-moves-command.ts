#!/usr/bin/env bun
// The command line of `identical-moves.ts`, for the hosted design comparison, which runs it from a
// sparse checkout of the dispatching revision (`.github/workflows/design-review-compare.yml`).
//
//   bun identical-moves-command.ts hosted-scope --base <sha> --head <sha> --output <file>
//     writes the sorted JSON list of the changed interface paths, identical moves left out.
//   bun identical-moves-command.ts moves --base <sha> --head <sha> [--three-dot] --output <file>
//     writes the sorted JSON list of both sides of every exact rename.
//
// The list goes through a file because a large list overflows a command line or an environment.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { hostedInterfacePaths, identicalMoves } from './identical-moves.ts';
import type { Runner } from './process-runner.ts';

const runner: Runner = (command, options) => {
  const [program = '', ...args] = command;
  const result = spawnSync(program, args, {
    cwd: options?.cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
  });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

const [command, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const at = rest.indexOf(name);
  return at === -1 ? undefined : rest[at + 1];
};
const base = option('--base');
const head = option('--head');
const output = option('--output');
if ((command !== 'hosted-scope' && command !== 'moves') || !base || !head || !output) {
  console.error(
    'Usage: identical-moves-command.ts hosted-scope|moves --base <sha> --head <sha> [--three-dot] --output <file>',
  );
  process.exit(2);
}
const cwd = process.cwd();
const found =
  command === 'moves'
    ? identicalMoves(runner, cwd, base, head, rest.includes('--three-dot'))
    : hostedInterfacePaths(runner, cwd, base, head);
if (typeof found === 'string') {
  console.error(found);
  process.exit(1);
}
const paths = Array.isArray(found) ? found : [...found].toSorted();
writeFileSync(output, `${JSON.stringify(paths)}\n`);
