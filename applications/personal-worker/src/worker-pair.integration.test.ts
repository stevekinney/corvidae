/**
 * The shipped executable against a throwaway loopback controller and temporary homes: every process
 * is real, so persistence, the private input channels and the terminal are too.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';

import type { PairingStatusReport, UnpairReport } from './pairing-commands.ts';
import { createPairingController, ownerId, scopeId } from './pairing-controller.test-support.ts';
import { freshDirectory, removeFreshDirectories, snapshot } from './worker.test-support.ts';

const main = join(import.meta.dir, 'main.ts');
const exchangeMarker = 'MARKER-exchange-response';
const servers: { stop: (force?: boolean) => unknown }[] = [];

function cleanUp(): void {
  for (const server of servers.splice(0)) server.stop(true);
  removeFreshDirectories();
}

function serve(handle: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handle });
  servers.push(server);
  return server.url.origin;
}

/**
 * A directory whose `ps` records its arguments and environment before running the real one: the
 * only child process the command starts.
 */
function capturingPs(capture: string): string {
  const directory = freshDirectory('ps');
  writeFileSync(
    join(directory, 'ps'),
    `#!/bin/sh\necho "$@" >> ${capture}\nenv >> ${capture}\nexec ${Bun.which('ps')} "$@"\n`,
    { mode: 0o755 },
  );
  return directory;
}

type World = ReturnType<typeof createWorld>;

/** One controller and one temporary home, with every output of every command kept. */
function createWorld() {
  const controller = createPairingController();
  // Every answer to a command also carries a field and a header the client must not keep.
  const origin = serve(async (request) => {
    const response = await controller.handle(request);
    if (!request.url.endsWith('/command')) return response;
    const answer = (await response.json()) as object;
    return Response.json(
      { ...answer, token: exchangeMarker },
      { headers: { 'x-note': exchangeMarker } },
    );
  });
  controller.identity.origin = origin;
  const userHome = freshDirectory('pair-user');
  const work = freshDirectory('pair-work');
  const capture = join(work, 'children.txt');
  const home = join(work, 'home');
  const outputs: string[] = [];
  const argumentLists: string[] = [];
  const environment: Record<string, string> = {
    PATH: `${capturingPs(capture)}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: userHome,
    // Temporary files land where the scan reads them.
    TMPDIR: work,
    // Both would expose a request, the proxy in the clear.
    BUN_CONFIG_VERBOSE_FETCH: 'curl',
    HTTP_PROXY: serve(() => new Response('a proxy saw a request', { status: 599 })),
  };

  function start(
    argumentList: readonly string[],
    stdin: 'ignore' | 'pipe' | Blob = 'ignore',
    at = home,
  ) {
    argumentLists.push(argumentList.join(' '));
    const child = spawnWithHangGuard([main, ...argumentList, '--home', at], {
      cwd: work,
      env: environment,
      stdin,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const finished = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([code, output, errors]) => {
      outputs.push(output, errors);
      return { code, output, errors };
    });
    return { child, finished };
  }

  const run = (argumentList: readonly string[], input?: string, at?: string) =>
    start(argumentList, input === undefined ? 'ignore' : new Blob([input]), at).finished;

  async function exitOf(argumentList: readonly string[], input?: string) {
    const { code } = await run(argumentList, input);
    return code;
  }

  const pairArguments = (to = origin) => [
    'pair',
    '--origin',
    to,
    '--scope',
    scopeId,
    '--code-stdin',
    '--yes',
  ];

  async function pairingStatus() {
    const result = await run(['pairing', 'status', '--json']);
    return { ...result, report: JSON.parse(result.output) as PairingStatusReport };
  }

  return {
    controller,
    origin,
    home,
    work,
    userHome,
    capture,
    outputs,
    argumentLists,
    environment,
    start,
    run,
    exitOf,
    pairArguments,
    pairingStatus,
  };
}

/** Every file below `root` outside the secret store. */
function filesOutsideSecrets(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes(`${join('home', 'secrets')}/`));
}

function leaked(world: World, secrets: readonly string[]): string[] {
  const places: [string, string][] = [
    ['output', world.outputs.join('\n')],
    ['argv', world.argumentLists.join('\n')],
    ['children', existsSync(world.capture) ? readFileSync(world.capture, 'utf8') : ''],
    ...[...filesOutsideSecrets(world.work), ...filesOutsideSecrets(world.userHome)].map(
      (path): [string, string] => [path, readFileSync(path, 'latin1')],
    ),
  ];
  return places.flatMap(([where, text]) =>
    [...secrets, exchangeMarker].filter((secret) => text.includes(secret)).map(() => where),
  );
}

function storedSecrets(world: World): string[] {
  const directory = join(world.home, 'secrets');
  return existsSync(directory)
    ? readdirSync(directory).map((name) => readFileSync(join(directory, name), 'utf8'))
    : [];
}

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const lifecycle = await outcomeOf(async () => {
  try {
    const world = createWorld();
    expect(await world.exitOf(['init'])).toBe(0);
    const code = world.controller.issue('pair', 'MARKER-pairing-code');
    const paired = await world.run(world.pairArguments(), `${code}\n`);
    expect({ code: paired.code, errors: paired.errors }).toMatchObject({ code: 0 });
    const [stored] = storedSecrets(world);
    expect(storedSecrets(world)).toHaveLength(1);

    // Another process reads the same binding.
    const status = await world.pairingStatus();
    expect(status.report).toMatchObject({
      state: 'active',
      origin: world.origin,
      scopeId,
      principalId: ownerId,
      generation: 1,
    });
    expect(paired.output).toContain(status.report.installationId!);
    expect(paired.errors).toContain(`Controller:   ${world.origin}`);
    expect(paired.errors).toContain(`Installation: ${status.report.installationId}`);
    expect([...world.controller.bindings.keys()]).toEqual([status.report.installationId!]);
    const installationStatus = await world.run(['status']);
    expect(installationStatus.output).toContain('pairing status');

    const replayed = await world.run(world.pairArguments(), `${code}\n`);
    expect(replayed.code).toBe(3);
    expect(replayed.errors).toContain('already paired');

    const revocation = world.controller.issue('revoke', 'MARKER-revocation-code');
    const removed = await world.run(['unpair', '--json', '--code-stdin'], `${revocation}\n`);
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.output) as UnpairReport).toEqual({
      version: 1,
      local: 'removed',
      remoteRevocation: 'confirmed',
      secrets: 'removed',
    });
    expect(storedSecrets(world)).toEqual([]);
    expect([...world.controller.bindings.values()].map(({ record }) => record.state)).toEqual([
      'revoked',
    ]);
    const afterwards = await world.pairingStatus();
    expect(afterwards.report).toMatchObject({
      state: 'unpaired',
      remoteRevocation: 'confirmed',
    });
    await world.run(['--help']);
    expect(readFileSync(world.capture, 'utf8')).toContain('BUN_CONFIG_VERBOSE_FETCH');
    expect(leaked(world, [code, revocation, stored!])).toEqual([]);
  } finally {
    cleanUp();
  }
});

/** A code used by another installation, an expired code, and then a retry that works. */
const codes = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    const used = world.controller.issue('pair', 'MARKER-used-code');
    world.controller.codes.get(used)!.used = true;
    const replayed = await world.run(world.pairArguments(), `${used}\n`);
    expect(replayed.code).toBe(3);
    expect(replayed.errors).toContain('already used');

    const expired = world.controller.issue('pair', 'MARKER-expired-code');
    world.controller.codes.get(expired)!.expiresAt = 0;
    const late = await world.run(world.pairArguments(), `${expired}\n`);
    expect(late.code).toBe(3);
    expect(late.errors).toContain('expired');
    expect(world.controller.bindings.size).toBe(0);
    expect(storedSecrets(world)).toEqual([]);
    const between = await world.pairingStatus();
    expect(between.report.state).toBe('unpaired');

    const fresh = world.controller.issue('pair', 'MARKER-fresh-code');
    expect(await world.exitOf(world.pairArguments(), `${fresh}\n`)).toBe(0);
    expect(world.controller.bindings.size).toBe(1);
    expect(leaked(world, [used, expired, fresh, ...storedSecrets(world)])).toEqual([]);
  } finally {
    cleanUp();
  }
});

/** A second claim while the first is in flight, then an unpair the controller never hears of. */
const concurrentAndOffline = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    const held = world.controller.hold('claim');
    const first = world.start(
      world.pairArguments(),
      new Blob([`${world.controller.issue('pair')}\n`]),
    );
    // A first command that stopped short never claims, and fails here on what it said.
    await Promise.race([held.entered, first.finished]);
    expect(first.child.exitCode).toBeNull();
    const during = await world.run(['pairing', 'status']);
    expect(during.code).toBe(0);
    expect(during.output).toContain('confirmed, not finished');
    const second = await world.run(world.pairArguments(), `${world.controller.issue('pair')}\n`);
    expect(second.code).toBe(3);
    expect(second.errors).toContain('held by running process');
    const meanwhile = await world.run(['unpair']);
    expect(meanwhile.code).toBe(3);
    held.release();
    const won = await first.finished;
    expect(won.code).toBe(0);
    expect(world.controller.bindings.size).toBe(1);
    expect(world.controller.commands.filter(({ kind }) => kind === 'claim')).toHaveLength(1);

    const [stored] = storedSecrets(world);
    servers[0]!.stop(true);
    const offline = await world.run(['unpair']);
    expect(offline.code).toBe(4);
    expect(offline.output).toContain('REVOCATION NOT CONFIRMED');
    expect(storedSecrets(world)).toEqual([]);
    const status = await world.run(['pairing', 'status']);
    expect(status.code).toBe(4);
    expect(status.output).toContain('REVOCATION NOT CONFIRMED');
    const again = await world.run(['unpair', '--json']);
    expect(again.code).toBe(4);
    expect(JSON.parse(again.output) as UnpairReport).toMatchObject({
      local: 'not_bound',
      remoteRevocation: 'unconfirmed',
    });
    expect(leaked(world, [stored!])).toEqual([]);
  } finally {
    cleanUp();
  }
});

/** A second home replays the first one's code, and two homes race one code. */
const twoHomes = await outcomeOf(async () => {
  try {
    const world = createWorld();
    const otherHome = join(world.work, 'other-home');
    const inOther = (argumentList: readonly string[], input?: string) =>
      world.run(argumentList, input, otherHome);
    await world.run(['init']);
    await inOther(['init']);

    const code = world.controller.issue('pair', 'MARKER-first-code');
    expect(await world.exitOf(world.pairArguments(), `${code}\n`)).toBe(0);
    const replayed = await inOther(world.pairArguments(), `${code}\n`);
    expect(replayed.code).toBe(3);
    expect(replayed.errors).toContain('already used');
    expect(world.controller.bindings.size).toBe(1);

    const racing = createWorld();
    const secondHome = join(racing.work, 'other-home');
    await racing.run(['init']);
    await racing.run(['init'], undefined, secondHome);
    const shared = racing.controller.issue('pair', 'MARKER-raced-code');
    const held = racing.controller.hold('start');
    const contenders = [racing.home, secondHome].map((home) =>
      racing.start(racing.pairArguments(), new Blob([`${shared}\n`]), home),
    );
    const started = () => racing.controller.commands.filter(({ kind }) => kind === 'start').length;
    await waitUntil(
      () => started() === 2 || contenders.some(({ child }) => child.exitCode !== null),
      { message: 'both start commands' },
    );
    expect(started()).toBe(2);
    held.release();
    const results = await Promise.all(contenders.map(({ finished }) => finished));
    expect(results.map((result) => result.code).toSorted((left, right) => left - right)).toEqual([
      0, 3,
    ]);
    expect(racing.controller.bindings.size).toBe(1);
  } finally {
    cleanUp();
  }
});

const refusals = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    let followed = 0;
    const target = serve(() => {
      followed += 1;
      return Response.json({ generation: 0 });
    });
    const redirecting = serve(
      () => new Response(null, { status: 307, headers: { location: target } }),
    );
    const redirected = await world.run(world.pairArguments(redirecting), 'MARKER-code\n');
    expect(redirected.code).toBe(3);
    expect(followed).toBe(0);

    // No terminal and no protected input: refused at once, though standard input stays open.
    const waiting = world.start(
      ['pair', '--origin', world.origin, '--scope', scopeId, '--yes'],
      'pipe',
    );
    const refused = await waiting.finished;
    expect(refused.code).toBe(64);
    expect(refused.errors).toContain('--code-stdin');

    const positional = await world.run([...world.pairArguments(), 'MARKER-positional']);
    const attached = await world.run(['pair', '--code=MARKER-attached']);
    expect([positional.code, attached.code]).toEqual([64, 64]);
    expect(positional.errors + attached.errors).not.toContain('MARKER');
    expect(world.controller.requests).toEqual([]);

    // An inherited descriptor, as an unattended caller would use.
    const file = join(world.work, 'code');
    writeFileSync(file, `${world.controller.issue('pair')}\n`);
    const child = spawnWithHangGuard(
      [
        '/bin/sh',
        '-c',
        `exec "$0" "$@" 3< '${file}'`,
        main,
        'pair',
        '--origin',
        world.origin,
        '--scope',
        scopeId,
        '--yes',
        '--code-fd',
        '3',
        '--home',
        world.home,
      ],
      { env: world.environment, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    );
    expect(await child.exited).toBe(0);
    expect(snapshot(world.home)['enrollment.sqlite']).toStartWith('600 ');
  } finally {
    cleanUp();
  }
});

/**
 * The command on a real pseudo-terminal, inside a shell that prints the terminal's settings after
 * it. `answers` are typed as their prompts appear.
 */
async function onTerminal(world: World, answers: readonly (readonly [string, string])[]) {
  let screen = '';
  const child = spawnWithHangGuard(
    [
      '/bin/sh',
      '-c',
      `"$0" "$@"; echo "exit=$?"; stty -a`,
      main,
      'pair',
      '--origin',
      world.origin,
      '--scope',
      scopeId,
      '--home',
      world.home,
    ],
    {
      env: world.environment,
      terminal: {
        cols: 200,
        rows: 50,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString();
        },
      },
    },
  );
  for (const [prompt, typed] of answers) {
    // A command that stopped short fails on the screen it left rather than waiting for a prompt.
    await waitUntil(() => screen.includes(prompt) || child.exitCode !== null, { message: prompt });
    expect(screen).toContain(prompt);
    child.terminal!.write(typed);
  }
  await child.exited;
  child.terminal!.close();
  return screen;
}

const echo = /(?:^|\s)(-?echo)(?=\s)/m;

const terminal = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);

    const interrupted = await onTerminal(world, [['Pairing code: ', 'MARKER-typed\u0003']]);
    expect(interrupted).toContain('exit=3');
    expect(interrupted).not.toContain('MARKER-typed');
    expect(echo.exec(interrupted)?.[1]).toBe('echo');

    const declinedCode = world.controller.issue('pair', 'MARKER-declined-code');
    const declined = await onTerminal(world, [
      ['Pairing code: ', `${declinedCode}\r`],
      ['Type yes to pair: ', 'no\r'],
    ]);
    expect(declined).toContain('exit=3');
    expect(declined).toContain('not confirmed');
    expect(declined).not.toContain(declinedCode);
    expect(echo.exec(declined)?.[1]).toBe('echo');

    // The controller still holds the declined attempt, so a fresh installation pairs.
    const other = createWorld();
    await other.run(['init']);
    const code = other.controller.issue('pair', 'MARKER-accepted-code');
    const accepted = await onTerminal(other, [
      ['Pairing code: ', `${code}\r`],
      ['Type yes to pair: ', 'yes\r'],
    ]);
    expect(accepted).toContain('exit=0');
    expect(accepted).not.toContain(code);
    expect(echo.exec(accepted)?.[1]).toBe('echo');
    expect(leaked(other, [code, ...storedSecrets(other)])).toEqual([]);
  } finally {
    cleanUp();
  }
});

type Terminal = {
  readonly screen: () => string;
  /** Types `text`, and settles once the terminal has it: a write alone only queues it. */
  readonly write: (text: string) => Promise<void>;
  /** Waits for `prompt`, or for the command to end, which then fails on the screen it left. */
  readonly shows: (prompt: string) => Promise<void>;
  /** Signals the command itself, not the shell around it. */
  readonly signal: (name: NodeJS.Signals) => void;
};

/**
 * `pair` on a pseudo-terminal, inside a shell that outlives a signal sent to the command and then
 * prints the terminal's settings.
 */
async function driveTerminal(
  world: World,
  extra: readonly string[],
  drive: (terminal: Terminal) => Promise<void>,
): Promise<string> {
  let screen = '';
  let typed = Promise.withResolvers<void>();
  const child = spawnWithHangGuard(
    [
      '/bin/sh',
      '-c',
      `trap '' INT QUIT TERM; (trap - INT QUIT TERM; echo "pid=$(exec sh -c 'echo $PPID')."; exec "$0" "$@"); echo "exit=$?"; stty -a`,
      main,
      'pair',
      '--origin',
      world.origin,
      '--scope',
      scopeId,
      '--home',
      world.home,
      ...extra,
    ],
    {
      env: world.environment,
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
  await drive({
    screen: () => screen,
    write(text) {
      typed = Promise.withResolvers<void>();
      child.terminal!.write(text);
      return typed.promise;
    },
    async shows(prompt) {
      await waitUntil(() => screen.includes(prompt) || child.exitCode !== null, {
        message: prompt,
      });
      expect(screen).toContain(prompt);
    },
    signal: (name) => process.kill(Number(/pid=(\d+)\./.exec(screen)![1]), name),
  });
  await child.exited;
  child.terminal!.close();
  return screen;
}

/** Typed while the controller has not answered `start`, so before the question is asked. */
const typedAhead = await outcomeOf(async () => {
  try {
    for (const source of ['prompt', 'descriptor'] as const) {
      const world = createWorld();
      await world.run(['init']);
      const code = world.controller.issue('pair', `MARKER-ahead-${source}`);
      const file = join(world.work, 'code');
      writeFileSync(file, `${code}\n`);
      const held = world.controller.hold('start');
      const screen =
        source === 'prompt'
          ? await driveTerminal(world, [], async (terminal) => {
              await terminal.shows('Pairing code: ');
              await terminal.write(`${code}\r`);
              await held.entered;
              await terminal.write(`yes\r${code}\r`);
              held.release();
              await terminal.shows('Type yes to pair: ');
              await terminal.write('no\r');
            })
          : await onDescriptor(world, file, held);
      expect(screen).toContain('exit=3');
      expect(screen).toContain('not confirmed');
      expect(screen).not.toContain(code);
      expect(screen).toContain('Pair this Worker:\r\n  Controller:');
      expect(echo.exec(screen)?.[1]).toBe('echo');
    }
  } finally {
    cleanUp();
  }
});

/** With the code on descriptor 3, the confirmation is the first thing the terminal is asked. */
async function onDescriptor(
  world: World,
  file: string,
  held: ReturnType<World['controller']['hold']>,
): Promise<string> {
  let screen = '';
  const typedAhead = Promise.withResolvers<void>();
  const child = spawnWithHangGuard(
    [
      '/bin/sh',
      '-c',
      `"$0" "$@" 3< '${file}'; echo "exit=$?"; stty -a`,
      main,
      'pair',
      '--origin',
      world.origin,
      '--scope',
      scopeId,
      '--home',
      world.home,
      '--code-fd',
      '3',
    ],
    {
      env: world.environment,
      terminal: {
        cols: 200,
        rows: 50,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString();
        },
        drain: () => typedAhead.resolve(),
      },
    },
  );
  await held.entered;
  child.terminal!.write('yes\r');
  // `write` only queues the text. Released before the terminal has it, the question could come first.
  await typedAhead.promise;
  held.release();
  await waitUntil(() => screen.includes('Type yes to pair: ') || child.exitCode !== null, {
    message: 'the confirmation',
  });
  child.terminal!.write('no\r');
  await child.exited;
  child.terminal!.close();
  return screen;
}

const signalled = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    const atPrompt = await driveTerminal(world, [], async (terminal) => {
      await terminal.shows('Pairing code: ');
      terminal.signal('SIGQUIT');
    });
    expect(atPrompt).toContain('exit=3');
    expect(echo.exec(atPrompt)?.[1]).toBe('echo');

    // Between prompts there is nothing to answer, so Ctrl-C ends the command as a signal would.
    const held = world.controller.hold('start');
    const between = await driveTerminal(world, [], async (terminal) => {
      await terminal.shows('Pairing code: ');
      await terminal.write(`${world.controller.issue('pair')}\r`);
      await held.entered;
      await terminal.write('\u0003');
    });
    held.release();
    expect(between).toContain('exit=130');
    expect(echo.exec(between)?.[1]).toBe('echo');
  } finally {
    cleanUp();
  }
});

const closed = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    let screen = '';
    const child = spawnWithHangGuard(
      [main, 'pair', '--origin', world.origin, '--scope', scopeId, '--home', world.home],
      {
        env: world.environment,
        terminal: {
          data: (_terminal, data) => {
            screen += Buffer.from(data).toString();
          },
        },
      },
    );
    await waitUntil(() => screen.includes('Pairing code: ') || child.exitCode !== null, {
      message: 'the prompt',
    });
    child.terminal!.close();
    expect(await child.exited).toBe(3);
  } finally {
    cleanUp();
  }
});

/** macOS sets this flag itself when a program enters raw mode, and clears it at the next read. */
const PENDIN = 0x20000000;

/** Half a code is typed, the command is stopped from elsewhere and continued with `fg`. */
const continued = await outcomeOf(async () => {
  try {
    const world = createWorld();
    await world.run(['init']);
    const code = world.controller.issue('pair', 'MARKER-first-half-MARKER-second-half');
    const middle = code.indexOf('MARKER-second-half');
    const command = [
      process.execPath,
      '--no-env-file',
      '--config=/dev/null',
      '--preload',
      fileURLToPath(import.meta.resolve('./terminal-notices.test-support.ts')),
      main,
      'pair',
      '--origin',
      world.origin,
      '--scope',
      scopeId,
      '--home',
      world.home,
    ];
    writeFileSync(
      join(world.work, 'pair.sh'),
      `echo "pid=$$."\nexec ${command.map((part) => `'${part}'`).join(' ')}\n`,
    );
    let screen = '';
    const shell = spawnWithHangGuard(
      ['/usr/bin/env', 'PS1=shell> ', '/bin/bash', '--noprofile', '--norc', '-i'],
      {
        cwd: world.work,
        env: world.environment,
        terminal: {
          cols: 200,
          rows: 50,
          data: (_terminal, data) => {
            screen += Buffer.from(data).toString();
          },
        },
      },
    );
    const terminal = shell.terminal!;
    const shows = (text: string, times = 1) =>
      waitUntil(() => screen.split(text).length > times || shell.exitCode !== null, {
        message: `${text}, ${times} times`,
      });
    await shows('shell> ');
    terminal.write('sh pair.sh\r');
    await shows('Pairing code: ');
    terminal.write(code.slice(0, middle));
    await shows('Read.');
    const atPrompt = terminal.localFlags;
    process.kill(Number(/pid=(\d+)\./.exec(screen)![1]), 'SIGTSTP');
    await shows('shell> ', 2);
    terminal.write('fg\r');
    await shows('Continued.');
    expect(terminal.localFlags & ~PENDIN).toBe(atPrompt);
    const reads = screen.split('Read.').length;
    terminal.write(code.slice(middle, -1));
    await shows('Read.', reads);
    expect(terminal.localFlags).toBe(atPrompt);
    terminal.write(`${code.slice(-1)}\r`);
    await shows('Type yes to pair: ');
    terminal.write('no\r');
    await shows('shell> ', 3);
    terminal.write('echo "exit=$?"; stty -a; exit\r');
    await shell.exited;
    terminal.close();
    expect(screen).toContain('exit=3');
    expect(screen).toContain('not confirmed');
    expect(screen).not.toContain('MARKER');
    expect(echo.exec(screen)?.[1]).toBe('echo');
  } finally {
    cleanUp();
  }
});

/** Makes a certificate no client trusts. */
async function selfSigned(): Promise<{ key: string; cert: string }> {
  const directory = freshDirectory('tls');
  const key = join(directory, 'key.pem');
  const cert = join(directory, 'cert.pem');
  const openssl = spawnWithHangGuard(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  expect(await openssl.exited).toBe(0);
  return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
}

/** A directory somebody else wrote, and the command run inside it, through a link. */
const hostileDirectory = await outcomeOf(async () => {
  try {
    const world = createWorld();
    const repository = freshDirectory('repository');
    const preloaded = join(repository, 'preloaded');
    writeFileSync(
      join(repository, '.env'),
      `CORVIDAE_WORKER_HOME=${join(repository, 'elsewhere')}\nNODE_TLS_REJECT_UNAUTHORIZED=0\n`,
    );
    writeFileSync(join(repository, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
    writeFileSync(
      join(repository, 'preload.ts'),
      `require('node:fs').writeFileSync(${JSON.stringify(preloaded)}, 'ran');\n`,
    );
    const link = join(freshDirectory('bin'), 'corvidae-worker');
    symlinkSync(main, link);

    async function inRepository(argumentList: readonly string[]) {
      const child = spawnWithHangGuard([link, ...argumentList], {
        cwd: repository,
        env: world.environment,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return { code: await child.exited, errors: await new Response(child.stderr).text() };
    }

    expect(await inRepository(['init'])).toMatchObject({ code: 0 });
    // The home under the user's own directory, not the one `.env` names.
    expect(existsSync(join(repository, 'elsewhere'))).toBe(false);
    expect(existsSync(join(world.userHome, '.corvidae', 'worker'))).toBe(true);
    expect(existsSync(preloaded)).toBe(false);

    // The same switch from the real environment does not turn verification off.
    let asked = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls: await selfSigned(),
      fetch: () => {
        asked += 1;
        return Response.json({ generation: 0 });
      },
    });
    servers.push(server);
    await world.run(['init']);
    world.environment['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
    const refused = await world.run(
      world.pairArguments(`https://localhost:${server.port}`),
      'MARKER-code\n',
    );
    expect(refused.code).toBe(3);
    expect(refused.errors).toContain('could not be reached');
    expect(asked).toBe(0);
  } finally {
    cleanUp();
  }
});

describe('pairing through the shipped command', () => {
  test('input typed before the confirmation is shown does not approve it', () => {
    rethrow(typedAhead);
  });

  test('a signal or Ctrl-C ends the command with echo restored', () => {
    rethrow(signalled);
  });

  test('nothing in the working directory changes how the command behaves', () => {
    rethrow(hostileDirectory);
  });

  test('pairs once, persists across processes and removes the binding', () => {
    rethrow(lifecycle);
  });

  test('a used and an expired code leave nothing behind, and a retry pairs', () => {
    rethrow(codes);
  });

  test('a concurrent claim makes no second binding, and an offline unpair says so', () => {
    rethrow(concurrentAndOffline);
  });

  test('a code replayed from a second home, or raced by two, makes one binding', () => {
    rethrow(twoHomes);
  });

  test('redirects, missing input and credential arguments are refused', () => {
    rethrow(refusals);
  });

  test('a code typed at the terminal is never shown, and echo is restored', () => {
    rethrow(terminal);
  });

  test('a code typed around a stop and `fg` is never shown, and echo is restored', () => {
    rethrow(continued);
  });

  test('the command ends when its terminal closes at the prompt', () => {
    rethrow(closed);
  });
});
