import { lstatSync } from 'node:fs';
import { basename } from 'node:path';

const formatterInputs = new Set([
  '.editorconfig',
  '.gitignore',
  '.prettierignore',
  'package.json',
  'bun.lock',
  'bun.lockb',
]);

/** Chooses a format check against the merge checkout and its changed paths. */
export function formatCommand(
  changed: readonly string[],
  isFile: (path: string) => boolean,
): string[] | undefined {
  if (
    changed.some((path) => {
      const name = basename(path);
      return formatterInputs.has(name) || /^(?:\.prettierrc(?:\.|$)|prettier\.config\.)/.test(name);
    })
  ) {
    return ['bun', 'run', 'format:check'];
  }
  const paths = changed.filter(isFile).map((path) => `./${path}`);
  return paths.length === 0
    ? undefined
    : ['bunx', 'prettier', '--check', '--ignore-unknown', ...paths];
}

if (import.meta.main) {
  // The first parent of GitHub's pull-request merge commit is the base it actually tested.
  // Disable rename detection so a moved or deleted configuration still expands the check.
  const diff = Bun.spawnSync(
    ['git', 'diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD', '--'],
    {
      stderr: 'inherit',
    },
  );
  if (!diff.success) {
    process.exitCode = diff.exitCode || 1;
  } else {
    const changed = diff.stdout.toString().split('\0').filter(Boolean);
    const command = formatCommand(
      changed,
      (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
    );
    if (command === undefined) {
      console.log('Changed-file formatting: no changed regular files to check.');
    } else {
      const result = Bun.spawnSync(command, { stdout: 'inherit', stderr: 'inherit' });
      process.exitCode = result.success ? 0 : result.exitCode || 1;
    }
  }
}
