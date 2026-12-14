#!/usr/bin/env bun
// A file whose content is byte-identical to a file removed at the merge base is not a changed
// interface path (owner decision, 2026-12-13): a pure move is proven by the full `main.yml` run
// and by structural comparison, not by a pixel comparison. Every site that decides which interface
// paths need a design verdict subtracts this set, so the hosted scope and the landing gate agree.
//
// This module reads only `git`, imports no package and only the type of the runner, so the hosted
// workflow can run it from a one-file checkout of the dispatching revision beside an older candidate.
//
//   bun identical-moves.ts hosted-scope --base <sha> --head <sha> --output <file>
//     writes the sorted JSON list of the hosted interface pathspecs' changed paths, moves excluded.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import type { Runner } from './process-runner.ts';

/**
 * Both sides of every exact rename (`R100`) between `base` and `head`. `threeDot` diffs from the
 * merge base, as `git diff base...head` does; otherwise `base` is itself the merge base. Exact
 * detection pairs identical blobs by hash, so a rename limit never skips it; `-l0` keeps the
 * inexact phase, which a 100% threshold could not satisfy anyway, from warning about it. A copy is
 * not a move: its source survives, so the new file is new interface. A problem string when git fails.
 */
export function identicalMoves(
  runner: Runner,
  cwd: string,
  base: string,
  head: string,
  threeDot = false,
): Set<string> | string {
  const revisions = threeDot ? [`${base}...${head}`] : [base, head];
  const result = runner(
    [
      'git',
      'diff',
      '--name-status',
      '-z',
      '--find-renames=100%',
      '-l0',
      '--diff-filter=R',
      ...revisions,
    ],
    { cwd },
  );
  if (result.code !== 0)
    return `the exact renames of ${revisions.join(' ')} could not be read (git exit ${result.code})`;
  const fields = result.stdout.split('\0');
  if (fields.at(-1) === '') fields.pop();
  const moved = new Set<string>();
  for (let index = 0; index < fields.length; index += 3) {
    const [status, source, destination] = fields.slice(index, index + 3);
    if (
      status === undefined ||
      source === undefined ||
      destination === undefined ||
      status[0] !== 'R'
    )
      return `the exact renames of ${revisions.join(' ')} could not be parsed`;
    if (status === 'R100') {
      moved.add(source);
      moved.add(destination);
    }
  }
  return moved;
}

/** The interface test with identical moves left out. */
export function withoutMoves(
  isInterfacePath: (path: string) => boolean,
  moves: ReadonlySet<string>,
): (path: string) => boolean {
  return (path) => isInterfacePath(path) && !moves.has(path);
}

/** The pathspecs the hosted design comparison selects its changed interface paths with. */
const hostedPathspecs = [
  'applications/interborough/src/application',
  'applications/interborough/src/routes',
  'applications/interborough/src/styles',
  ':(glob)components/*/src/**',
];

/** The hosted changed interface paths from `base` (the merge base) to `head`: sorted, moves left out. */
export function hostedInterfacePaths(
  runner: Runner,
  cwd: string,
  base: string,
  head: string,
): string[] | string {
  const moves = identicalMoves(runner, cwd, base, head);
  if (typeof moves === 'string') return moves;
  const result = runner(
    ['git', 'diff', '--name-only', '-z', '--no-renames', base, head, '--', ...hostedPathspecs],
    { cwd },
  );
  if (result.code !== 0)
    return `the changed interface paths of ${base} ${head} could not be read (git exit ${result.code})`;
  return result.stdout
    .split('\0')
    .filter((path) => path !== '' && !moves.has(path))
    .toSorted();
}

if (import.meta.main) {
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
  if (command !== 'hosted-scope' || !base || !head || !output) {
    console.error(
      'Usage: identical-moves.ts hosted-scope --base <sha> --head <sha> --output <file>',
    );
    process.exit(2);
  }
  const paths = hostedInterfacePaths(runner, process.cwd(), base, head);
  if (typeof paths === 'string') {
    console.error(paths);
    process.exit(1);
  }
  writeFileSync(output, `${JSON.stringify(paths)}\n`);
}
