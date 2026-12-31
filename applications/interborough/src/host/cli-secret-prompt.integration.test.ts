/**
 * `providers connect` asking for a secret on a real terminal. The compiled program answers what it
 * makes of each key and signal, as the release does; the source, which can be held at the prompt,
 * answers what becomes of text it never read.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, expect, test } from 'bun:test';

const directory = mkdtempSync(join(tmpdir(), 'interborough-secret-prompt-'));
const executable = join(directory, 'interborough');
const source = join(import.meta.dir, 'cli.ts');
const hold = fileURLToPath(import.meta.resolve('./cli-secret-prompt-hold.test-support.ts'));

/** The secrets the host was sent. */
const received: unknown[] = [];
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    if (request.method === 'PUT') {
      received.push(((await request.json()) as { apiKey?: unknown }).apiKey);
      return Response.json({ providers: [], catalogRevision: 2 });
    }
    if (new URL(request.url).pathname === '/bureau/jsonrpc')
      return Response.json({
        result: {
          providers: [{ plugin: 'openai', name: 'openai', configuration: { type: 'object' } }],
        },
      });
    return Response.json({ configurationRevision: 'r1', providers: [], models: [] });
  },
});
afterAll(async () => {
  await server.stop(true);
  rmSync(directory, { recursive: true, force: true });
});

const connect = [
  'providers',
  'connect',
  'openai',
  '--url',
  `http://127.0.0.1:${server.port}`,
] as const;

/** Runs a command on a terminal of its own. */
function onTerminal(command: string[], cwd = directory) {
  let screen = '';
  let drained = Promise.withResolvers<void>();
  const child = spawnWithHangGuard(command, {
    cwd,
    env: { PATH: '/usr/bin:/bin', HOME: directory },
    terminal: {
      cols: 200,
      rows: 50,
      data: (_terminal, data) => {
        screen += Buffer.from(data).toString();
      },
      drain: () => drained.resolve(),
    },
  });
  const terminal = child.terminal!;
  return {
    child,
    terminal,
    screen: () => screen,
    /** Types a short text and waits until the terminal has it. */
    async type(text: string): Promise<void> {
      drained = Promise.withResolvers();
      terminal.write(text);
      await drained.promise;
    },
    async shows(text: string): Promise<void> {
      await waitUntil(() => screen.includes(text) || child.exitCode !== null, { message: text });
    },
  };
}
type OnTerminal = ReturnType<typeof onTerminal>;

const build = await outcomeOf(async () => {
  const result = await runWithHangGuard([
    process.execPath,
    'build',
    '--compile',
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--compile-exec-argv=--no-install',
    '--define',
    'INTERBOROUGH_RELEASE_VERSION="0.0.0-test"',
    '--loader',
    '.md:text',
    '--outfile',
    executable,
    source,
  ]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
});
test('the program compiles', () => rethrow(build));

/** How a run ends: its exit code or the signal it died of, and the secret the host was sent. */
type Ending = {
  readonly exit: number | NodeJS.Signals;
  readonly secret?: string;
  readonly says?: string;
};

const typed = (text: string) => (run: OnTerminal) => run.type(text);
const sent = (signal: NodeJS.Signals) => (run: OnTerminal) => run.child.kill(signal);

const endings: [string, (run: OnTerminal) => Promise<void> | void, Ending][] = [
  ['text outside ASCII', typed('pä߀🔑x\r'), { exit: 0, secret: 'pä߀🔑x' }],
  ['Backspace and Ctrl-H', typed('ab🔑\u007fx\bc\r'), { exit: 0, secret: 'abc' }],
  // A terminal in raw mode holds about 4,000 characters for its reader, so a long paste arrives in
  // pieces and needs no `drain` of its own: the program reads until the line ends.
  [
    'a secret of 10,000 characters',
    (run) => void run.terminal.write(`${'k'.repeat(10_000)}\r`),
    { exit: 0, secret: 'k'.repeat(10_000) },
  ],
  ['Ctrl-C', typed('half\u0003'), { exit: 6, says: 'Aborted' }],
  ['Ctrl-D', typed('half\u0004'), { exit: 6, says: 'Aborted' }],
  ['Ctrl-\\', typed('half\u001c'), { exit: 6, says: 'Aborted' }],
  ['SIGINT', sent('SIGINT'), { exit: 130, says: 'Aborted' }],
  ['SIGTERM', sent('SIGTERM'), { exit: 'SIGTERM' }],
  ['SIGHUP', sent('SIGHUP'), { exit: 'SIGHUP' }],
  ['SIGQUIT', sent('SIGQUIT'), { exit: 'SIGQUIT' }],
];

for (const [name, act, ending] of endings) {
  const ended = await outcomeOf(async () => {
    received.length = 0;
    const run = onTerminal([executable, ...connect]);
    const { localFlags } = run.terminal;
    expect(localFlags).not.toBe(0);
    await run.shows('Secret: ');
    expect(run.terminal.localFlags).not.toBe(localFlags);
    await act(run);
    await run.child.exited;
    expect(run.child.signalCode ?? run.child.exitCode, run.screen()).toBe(ending.exit);
    expect(run.terminal.localFlags).toBe(localFlags);
    const { says } = ending;
    if (says !== undefined)
      await waitUntil(() => run.screen().includes(says), { message: 'what the command says' });
    run.terminal.close();
    expect(received).toEqual(ending.secret === undefined ? [] : [ending.secret]);
    for (const part of ['half', 'abc', 'pä', 'kkk']) expect(run.screen()).not.toContain(part);
  });
  test(`${name} at the prompt`, () => rethrow(ended));
}

const closed = await outcomeOf(async () => {
  received.length = 0;
  const run = onTerminal([executable, ...connect]);
  await run.shows('Secret: ');
  run.terminal.close();
  await run.child.exited;
  expect(run.child.signalCode).toBe('SIGHUP');
  expect(received).toEqual([]);
});
test('the program ends when its terminal closes at the prompt', () => rethrow(closed));

const early = await outcomeOf(async () => {
  const cwd = mkdtempSync(join(directory, 'early-'));
  writeFileSync(join(cwd, 'leave-by'), 'SIGINT before the question');
  const run = onTerminal([process.execPath, '--preload', hold, source, ...connect], cwd);
  await run.child.exited;
  // The command answers the signal itself, so it does not die of it.
  expect(run.child.signalCode ?? run.child.exitCode, run.screen()).toBe(130);
  await waitUntil(() => run.screen().includes('Aborted'), { message: 'what the command says' });
  run.terminal.close();
});
test('SIGINT before the question is asked ends the command as it does at the prompt', () => {
  rethrow(early);
});

/** macOS sets this flag itself when a program enters raw mode, and clears it at the next read. */
const PENDIN = 0x20000000;

/** Half a secret is typed, the command is stopped from elsewhere and continued with `fg`. */
const continued = await outcomeOf(async () => {
  received.length = 0;
  const cwd = mkdtempSync(join(directory, 'stopped-'));
  writeFileSync(join(cwd, 'leave-by'), 'a stop');
  const command = [process.execPath, '--preload', hold, source, ...connect];
  writeFileSync(
    join(cwd, 'connect.sh'),
    `echo "pid=$$."\nexec ${command.map((part) => `'${part}'`).join(' ')}\n`,
  );
  const run = onTerminal(
    ['/usr/bin/env', 'PS1=shell> ', '/bin/bash', '--noprofile', '--norc', '-i'],
    cwd,
  );
  const shellAsks = (times: number) =>
    waitUntil(() => run.screen().split('shell> ').length > times || run.child.exitCode !== null, {
      message: `the shell's prompt, ${times} times`,
    });
  await shellAsks(1);
  await run.type('sh connect.sh\r');
  await run.shows('Secret: ');
  await run.type('MARKER-first');
  await run.shows('Read.');
  const atPrompt = run.terminal.localFlags;
  process.kill(Number(/pid=(\d+)\./.exec(run.screen())![1]), 'SIGTSTP');
  await shellAsks(2);
  await run.type('fg\r');
  await run.shows('Continued.');
  expect(run.terminal.localFlags & ~PENDIN).toBe(atPrompt);
  const reads = run.screen().split('Read.').length;
  await run.type('MARKER-');
  await waitUntil(() => run.screen().split('Read.').length > reads || run.child.exitCode !== null, {
    message: 'the command reading on',
  });
  expect(run.terminal.localFlags).toBe(atPrompt);
  await run.type('second\r');
  await shellAsks(3);
  await run.type('stty -a; exit\r');
  await run.child.exited;
  run.terminal.close();
  expect(received).toEqual(['MARKER-firstMARKER-second']);
  expect(run.screen()).not.toContain('MARKER');
  expect(run.screen()).toMatch(/\secho\s/);
});
test('a secret typed around a stop and `fg` arrives whole and is never shown', () => {
  rethrow(continued);
});

const MARKER = 'MARKER-unread';
/** Runs the command, then reads the terminal as the next program on it would, between `<` and `>`. */
const shell = '"$@"; stty -icanon -echo min 0 time 0; printf "Left behind: <"; cat; printf ">\\n"';

for (const way of ['an answer', 'Ctrl-C', 'an abort'])
  for (const [name, text] of [
    ['half a secret', MARKER],
    ['a paste of two lines', `${MARKER} one\recho ${MARKER} two\r`],
  ] as const) {
    const left = await outcomeOf(async () => {
      const cwd = mkdtempSync(join(directory, 'held-'));
      writeFileSync(join(cwd, 'leave-by'), way);
      const run = onTerminal(
        ['/bin/sh', '-c', shell, 'sh', process.execPath, '--preload', hold, source, ...connect],
        cwd,
      );
      await run.shows('Type now.');
      await run.type(text);
      writeFileSync(join(cwd, 'typed'), '');
      await run.child.exited;
      await waitUntil(() => run.screen().endsWith('>\r\n'), { message: 'the next reader' });
      run.terminal.close();
      expect(run.screen()).toEndWith('Left behind: <>\r\n');
      expect(run.screen()).not.toContain(MARKER);
    });
    test(`after ${way}, ${name} is neither shown nor left for the next program`, () => {
      rethrow(left);
    });
  }
