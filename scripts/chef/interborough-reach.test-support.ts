// A fake Git tree for `interborough-reach.ts`: it answers the listings, reads and searches that
// module makes over a table of files, so a test states the tree and not the commands.
import type { Runner, RunnerResult } from './process-runner.ts';

const reply = (stdout = '', code = 0, stderr = ''): RunnerResult => ({ code, stdout, stderr });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The entries `git ls-tree --name-only -z [-d] <head> <path>` prints for `files`. */
function listing(files: readonly string[], path: string, directoriesOnly: boolean): string {
  if (!path.endsWith('/')) {
    const found = files.some((file) => file === path || file.startsWith(`${path}/`));
    return found ? `${path}\0` : '';
  }
  const entries = new Set<string>();
  for (const file of files) {
    if (!file.startsWith(path)) continue;
    const rest = file.slice(path.length);
    const slash = rest.indexOf('/');
    if (slash < 0 && directoriesOnly) continue;
    entries.add(`${path}${slash < 0 ? rest : rest.slice(0, slash)}`);
  }
  return [...entries].map((entry) => `${entry}\0`).join('');
}

/** The `-- <pathspec>` list of a search: files it may read, as a predicate. */
function searched(pathspecs: readonly string[]): (file: string) => boolean {
  const roots: { root: string; extension: string }[] = [];
  const excluded: RegExp[] = [];
  for (const spec of pathspecs) {
    const include = /^:\(glob\)(.+)\/\*\*\/\*\.(\w+)$/.exec(spec);
    if (include?.[1] !== undefined && include[2] !== undefined)
      roots.push({ root: include[1], extension: include[2] });
    const exclude = /^:\(exclude,glob\)\*\*\/\*\.([\w-]+)\.\*$/.exec(spec);
    if (exclude?.[1] !== undefined) excluded.push(new RegExp(`\\.${escape(exclude[1])}\\.[^/]+$`));
  }
  return (file) =>
    roots.some(
      ({ root, extension }) => file.startsWith(`${root}/`) && file.endsWith(`.${extension}`),
    ) && !excluded.some((pattern) => pattern.test(file));
}

export interface TreeRunner {
  runner: Runner;
  /** Every command the runner answered, with its standard input. */
  commands: { text: string; input: string }[];
}

/** Whether a command is one of the reads `interborough-reach.ts` makes, which `treeRunner` answers. */
export function isReachCommand(command: readonly string[]): boolean {
  const [, subcommand, ...args] = command;
  if (subcommand === 'grep') return args.includes('-o') && args.includes('-f');
  if (subcommand === 'ls-tree') return !args.includes('-r');
  return subcommand === 'show' && /:components\/[^/]+\/src\/index\.ts$/.test(args[0] ?? '');
}

/**
 * A runner over `files`, whatever commit a command names: `ls-tree`, `show` and
 * `grep -o -F -f -` behave as Git does for them, and any other command fails. `fail` makes the
 * commands whose text starts with it exit 128.
 */
export function treeRunner(files: Readonly<Record<string, string>>, fail?: string): TreeRunner {
  const names = Object.keys(files).toSorted();
  const commands: TreeRunner['commands'] = [];
  const runner: Runner = (command, options) => {
    const text = command.slice(1).join(' ');
    commands.push({ text, input: options?.input ?? '' });
    if (fail !== undefined && text.startsWith(fail)) return reply('', 128, 'fatal');
    const [subcommand, ...args] = command.slice(1);
    if (subcommand === 'ls-tree') {
      const operands = args.filter((argument) => !argument.startsWith('-'));
      if (operands[1] === undefined) return reply('', 128, 'fatal');
      return reply(listing(names, operands[1], args.includes('-d')));
    }
    if (subcommand === 'show') {
      const text = files[args[0]?.slice(args[0].indexOf(':') + 1) ?? ''];
      return text === undefined ? reply('', 128, 'fatal: path does not exist') : reply(text);
    }
    if (subcommand === 'grep' && args.includes('-o') && args.includes('-f')) {
      const head = args[args.indexOf('-f') + 2] ?? '';
      const words = args.includes('-w');
      const allowed = searched(args.slice(args.indexOf('--') + 1));
      const patterns = (options?.input ?? '').split('\n').filter((pattern) => pattern !== '');
      if (patterns.length === 0) return reply('', 1);
      const lines: string[] = [];
      for (const file of names) {
        if (!allowed(file)) continue;
        const matches = (files[file] ?? '').matchAll(
          new RegExp(
            patterns
              .map((pattern) => (words ? `(?<!\\w)${escape(pattern)}(?!\\w)` : escape(pattern)))
              .join('|'),
            'g',
          ),
        );
        for (const match of matches) lines.push(`${head}:${file}:${match[0]}`);
      }
      return lines.length === 0 ? reply('', 1) : reply(`${lines.join('\n')}\n`);
    }
    return reply('', 128, `unexpected command: ${text}`);
  };
  return { runner, commands };
}
