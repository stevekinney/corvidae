/**
 * What is typed at a prompt and not read before the prompt is left, on a real terminal: the screen
 * never shows it, and whatever reads the terminal next, such as the shell, never gets it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, expect, test } from 'bun:test';

const MARKER = 'MARKER-half-typed';
const entry = fileURLToPath(import.meta.resolve('./prompt-entry.test-support.ts'));
const root = mkdtempSync(join(tmpdir(), 'terminal-prompt-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Runs the prompt, then reads the terminal as the next program on it would, between `<` and `>`. */
const shell = '"$@"; stty -icanon -echo min 0 time 0; printf "Left behind: <"; cat; printf ">\\n"';

let runs = 0;

/** Leaves the prompt in one `way` with `before` and a marker unread, and returns the whole screen. */
async function leave(way: string, before: string): Promise<string> {
  const typedPath = join(root, `typed-${(runs += 1)}`);
  const typed = Promise.withResolvers<void>();
  let screen = '';
  const child = spawnWithHangGuard(
    ['/bin/sh', '-c', shell, 'sh', process.execPath, entry, way, typedPath],
    {
      env: { PATH: '/usr/bin:/bin', HOME: root },
      terminal: {
        cols: 200,
        rows: 50,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString();
        },
        drain: () => typed.resolve(),
      },
    },
  );
  await waitUntil(() => screen.includes('Type now.') || child.exitCode !== null, {
    message: 'the prompt',
  });
  if (before !== '') child.terminal!.write(before);
  child.terminal!.write(MARKER);
  // `write` only queues a short text, and `drain` says that the terminal has it. A longer one may be
  // written at once with no `drain`, so the marker is a write of its own.
  await typed.promise;
  writeFileSync(typedPath, '');
  await child.exited;
  await waitUntil(() => screen.endsWith('>\r\n'), { message: 'the next reader' });
  child.terminal!.close();
  return screen;
}

const ways: readonly [string, string][] = [
  ['a signal', 'interrupted'],
  ['Ctrl-C', 'interrupted'],
  ['Ctrl-D', 'interrupted'],
  ['the end of input', 'interrupted'],
  ['a time out', 'timed_out'],
  ['a line that is too long', 'too_long'],
  ['an answer', 'answered'],
];
/** What is typed before the marker. */
const texts: [string, string][] = [['half a key', '']];
// Linux holds 4096 characters for a reader and what follows on the way to them, which is where text
// also waits for a moment after each write. How much another system takes has not been measured.
if (process.platform === 'linux')
  texts.push(['text the kernel has not delivered yet', 'x'.repeat(4096)]);

for (const [way, outcome] of ways)
  for (const [name, before] of texts) {
    // At module scope, where no per-test timeout applies to the process.
    const left = await outcomeOf(async () => {
      const screen = await leave(way, before);
      expect(screen).toContain(`Outcome: ${outcome}.`);
      expect(screen).toEndWith('Left behind: <>\r\n');
      expect(screen).not.toContain(MARKER);
    });
    test(`after ${way}, ${name} is neither shown nor left for the next program`, () => {
      rethrow(left);
    });
  }
