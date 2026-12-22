import { describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';

import manifest from '../package.json' with { type: 'json' };
import { freshDirectory, removeFreshDirectories, snapshot } from './worker.test-support.ts';

const main = join(import.meta.dir, 'main.ts');
const holderScript = join(import.meta.dir, 'guard-holder.test-support.ts');
const holders: ReturnType<typeof spawnHolder>[] = [];

async function cleanUp(): Promise<void> {
  for (const holder of holders.splice(0)) {
    holder.kill('SIGKILL');
    await holder.exited;
  }
  removeFreshDirectories();
}

/** Only what `ps` and Bun need: no credentials, and a home that is not the real one. */
function environment(userHome: string, extra: Record<string, string> = {}) {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: userHome, ...extra };
}

async function run(
  argumentList: readonly string[],
  userHome: string,
  options: { extra?: Record<string, string>; input?: string } = {},
) {
  // Run as the installed executable is, through its own first line.
  const child = spawnWithHangGuard([main, ...argumentList], {
    cwd: userHome,
    env: environment(userHome, options.extra),
    stdin: options.input === undefined ? 'ignore' : new Blob([options.input]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output, errors };
}

function spawnHolder(lock: string, userHome: string, extra?: Record<string, string>) {
  return spawnWithHangGuard([process.execPath, holderScript, lock], {
    env: environment(userHome, extra),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

/**
 * A `PATH` whose `ps` stands in for a host set to `zone`: it applies the zone only when its caller
 * names none, as the system's zone does, and then runs the real `ps`.
 */
function pathOnHostIn(zone: string): Record<string, string> {
  const directory = freshDirectory('zone');
  writeFileSync(
    join(directory, 'ps'),
    `#!/bin/sh\n: "\${TZ:=${zone}}"\nexport TZ\nexec ${Bun.which('ps')} "$@"\n`,
    { mode: 0o755 },
  );
  return { PATH: `${directory}:${dirname(process.execPath)}:/usr/bin:/bin` };
}

/** Starts a holder and waits until it has the guard. */
async function hold(lock: string, userHome: string, extra?: Record<string, string>) {
  const holder = spawnHolder(lock, userHome, extra);
  holders.push(holder);
  const reader = holder.stdout.getReader();
  const { value } = await reader.read();
  expect(new TextDecoder().decode(value)).toBe('ready\n');
  return holder;
}

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
const fresh = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('fresh');
      const help = await run(['--help'], userHome);
      const version = await run(['version'], userHome);
      expect(help.code).toBe(0);
      expect(help.output).toContain('Usage: corvidae-worker <command>');
      expect(version).toEqual({
        code: 0,
        output: `corvidae-worker ${manifest.version}\n`,
        errors: '',
      });
      expect(snapshot(userHome)).toEqual({});
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const planted = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('planted');
      for (const [path, text] of [
        ['.interborough/instance.json', '{"url":"http://127.0.0.1:1"}'],
        ['.codex/config.toml', 'model = "x"\n'],
        ['.zshrc', 'export A=1\n'],
        ['.bashrc', 'export B=1\n'],
        ['.profile', 'export C=1\n'],
      ] as const) {
        mkdirSync(dirname(join(userHome, path)), { recursive: true });
        writeFileSync(join(userHome, path), text);
      }
      const planted = snapshot(userHome);
      const first = await run(['init'], userHome);
      const after = snapshot(userHome);
      const second = await run(['init'], userHome);
      expect(first.code).toBe(0);
      expect(second.code).toBe(0);
      const [installationId] = readdirSync(join(userHome, '.corvidae', 'worker'));
      expect(first.output).toStartWith(`Initialized installation ${installationId}\n`);
      expect(second.output).toStartWith(`Already initialized installation ${installationId}\n`);
      expect(snapshot(userHome)).toEqual(after);
      expect(
        Object.fromEntries(Object.entries(after).filter(([path]) => !path.startsWith('.corvidae'))),
      ).toEqual(planted);
      expect(Object.keys(after).filter((path) => path.startsWith('.corvidae'))).toEqual([
        '.corvidae',
        '.corvidae/worker',
        `.corvidae/worker/${installationId}`,
        `.corvidae/worker/${installationId}/installation.json`,
      ]);
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const concurrent = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('concurrent');
      const home = join(userHome, 'home');
      const results = await Promise.all(
        Array.from({ length: 4 }, () => run(['init', '--home', home], userHome)),
      );
      expect(results.map(({ code }) => code)).toEqual([0, 0, 0, 0]);
      expect(results.filter(({ output }) => output.startsWith('Initialized'))).toHaveLength(1);
      expect(readdirSync(home)).toEqual(['installation.json']);
      const { installationId } = JSON.parse(
        readFileSync(join(home, 'installation.json'), 'utf8'),
      ) as {
        installationId: string;
      };
      for (const { output } of results) expect(output).toContain(installationId);
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const holder = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('holder');
      const home = join(userHome, 'home');
      const lock = join(home, 'instance.lock');
      const initialized = await run(['init', '--home', home], userHome);
      expect(initialized.code).toBe(0);
      const { installationId } = JSON.parse(
        readFileSync(join(home, 'installation.json'), 'utf8'),
      ) as {
        installationId: string;
      };
      const first = await hold(lock, userHome);
      const held = readFileSync(lock, 'utf8');
      const second = spawnHolder(lock, userHome);
      holders.push(second);
      const [refusedCode, refusal] = await Promise.all([
        second.exited,
        new Response(second.stderr).text(),
      ]);
      expect(refusedCode).not.toBe(0);
      expect(refusal).toContain('is held by running process');
      expect(readFileSync(lock, 'utf8')).toBe(held);
      const running = await run(['status', '--json', '--home', home], userHome);
      expect(running).toEqual({
        code: 0,
        output: `{"version":1,"installationId":"${installationId}","state":"running","pid":${first.pid}}\n`,
        errors: '',
      });
      first.kill('SIGKILL');
      await first.exited;
      const stale = await run(['status', '--json', '--home', home], userHome);
      expect(stale.code).toBe(2);
      expect(stale.output).toBe(
        `{"version":1,"installationId":"${installationId}","state":"stale","pid":${first.pid}}\n`,
      );
      expect(readFileSync(lock, 'utf8')).toBe(held);
      const third = await hold(lock, userHome);
      expect(readFileSync(lock, 'utf8')).toContain(`"pid":${third.pid},`);
      void third.stdin.end();
      expect(await third.exited).toBe(0);
      await waitUntil(() => !readdirSync(home).includes('instance.lock'));
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const zoneChange = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('zone-change');
      const home = join(userHome, 'home');
      const lock = join(home, 'instance.lock');
      const initialized = await run(['init', '--home', home], userHome);
      expect(initialized.code).toBe(0);
      const before = pathOnHostIn('Pacific/Auckland');
      const after = pathOnHostIn('Pacific/Honolulu');
      const first = await hold(lock, userHome, before);
      const held = readFileSync(lock, 'utf8');

      const status = await run(['status', '--json', '--home', home], userHome, { extra: after });
      expect(status.code).toBe(0);
      expect(status.output).toContain(`"state":"running","pid":${first.pid}`);

      const second = spawnHolder(lock, userHome, after);
      holders.push(second);
      const reader = second.stdout.getReader();
      // It reports `ready` if it took the guard, and closes its output when it is refused.
      const { done } = await reader.read();
      expect(done).toBe(true);
      expect(await new Response(second.stderr).text()).toContain('is held by running process');
      expect(readFileSync(lock, 'utf8')).toBe(held);
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const invalid = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('invalid');
      const home = join(userHome, 'home');
      mkdirSync(home, { mode: 0o700 });
      const file = join(home, 'installation.json');
      for (const [text, reason] of [
        ['SECRET-MARKER {', 'is not valid JSON'],
        ['{"version":2}\n', 'was written by a newer version'],
      ] as const) {
        writeFileSync(file, text);
        const planted = snapshot(userHome);
        for (const argumentList of [['status', '--json'], ['init']]) {
          const result = await run([...argumentList, '--home', home], userHome);
          expect(result.code).toBe(3);
          expect(result.output).toBe('');
          expect(result.errors).toContain(reason);
          expect(result.errors).not.toContain('SECRET');
        }
        expect(snapshot(userHome)).toEqual(planted);
      }
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

const noninteractive = await outcomeOf(
  async () => {
    try {
      const userHome = freshDirectory('noninteractive');
      const extra = {
        ANTHROPIC_API_KEY: 'SECRET-MARKER-ENVIRONMENT',
        CORVIDAE_TOKEN: 'SECRET-MARKER-TOKEN',
      };
      const options = { extra, input: 'SECRET-MARKER-INPUT\n' };
      const results = [
        await run(['status', '--home'], userHome, options),
        await run(['--token=SECRET-MARKER-FLAG'], userHome, options),
        await run(['status', '--json'], userHome, options),
        await run(['init'], userHome, options),
        await run(['status', '--json'], userHome, options),
        await run(['status'], userHome, options),
      ];
      expect(results.map(({ code }) => code)).toEqual([64, 64, 1, 0, 0, 0]);
      for (const { output, errors } of results) expect(output + errors).not.toContain('SECRET');
      expect(JSON.stringify(snapshot(userHome))).not.toContain('SECRET');
    } finally {
      await cleanUp();
    }
  },
  undefined,
  cleanUp,
);

describe('corvidae-worker', () => {
  test('runs help and version in a fresh directory with nothing to authenticate with', () =>
    rethrow(fresh));
  test("initializes once under the default root and touches no other tool's files", () =>
    rethrow(planted));
  test('leaves one installation after concurrent starts on one home', () => rethrow(concurrent));
  test('keeps one live holder, reports it, and takes over once it is killed', () =>
    rethrow(holder));
  test("keeps a live holder's guard when the host's time zone changes", () => rethrow(zoneChange));
  test('refuses malformed and newer installations and leaves their bytes', () => rethrow(invalid));
  test('never prompts and never prints a credential it was handed', () => rethrow(noninteractive));
});
