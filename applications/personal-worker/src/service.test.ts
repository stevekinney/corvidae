/**
 * COR-3287: `service`, with `launchctl` and the home folder stood in. Nothing here loads an agent
 * or reaches the person's own `LaunchAgents`: every command runs in this process, on a fresh user
 * folder and a fake manager.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import type { CredentialInput } from './credential-input.ts';
import { acquireGuard, type HeldGuard } from './instance-guard.ts';
import { createPairingController, scopeId } from './pairing-controller.test-support.ts';
import type { ServiceManager } from './service.ts';
import {
  snapshot as everything,
  freshDirectory,
  invoke,
  removeFreshDirectories,
} from './worker.test-support.ts';

afterEach(removeFreshDirectories);

/** As `snapshot`, without SQLite's `-shm`, which reading the pairing marks. */
const snapshot = (root: string) =>
  Object.fromEntries(Object.entries(everything(root)).filter(([path]) => !path.endsWith('-shm')));

const API_KEY = 'sk-synthetic-KEY-MARKER-SERVICE-0000';
const ENGINE_KEY = 'MARKER-engine-key-7b2e';
const OTHER_ENGINE_KEY = 'MARKER-engine-key-91fd';
const ENGINE = 'wss://engine.example.test/v1/tasks/default/stream';
const USER_ID = 501;

const values = ['--provider', 'openai', '--model', 'key-model'];
const withEngine = [...values, '--engine', ENGINE, '--key-stdin'];

function inputOf(line: string): CredentialInput {
  return {
    isTerminal: false,
    readTerminal: () => Promise.reject(new Error('No command should prompt.')),
    readProtected: () => Promise.resolve(`${line}\n`),
    end: () => undefined,
  };
}

/** What `launchctl` does with what it is asked, as far as these commands can tell. */
function fakeLaunchd() {
  const loaded = new Set<string>();
  const calls: string[][] = [];
  async function launchctl(argumentList: readonly string[]): Promise<number> {
    calls.push([...argumentList]);
    const [verb, target, file] = argumentList;
    if (verb === 'bootstrap') {
      const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(
        readFileSync(file!, 'utf8'),
      )![1]!;
      if (loaded.has(label)) return 37;
      loaded.add(label);
      return 0;
    }
    const label = target!.split('/')[2]!;
    if (verb === 'bootout') return loaded.delete(label) ? 0 : 3;
    if (verb === 'print') return loaded.has(label) ? 0 : 113;
    throw new Error(`Unexpected launchctl ${verb}.`);
  }
  return {
    loaded,
    calls,
    launchctl,
    /** The calls that change something. */
    changes: () => calls.filter(([verb]) => verb !== 'print').map(([verb]) => verb),
  };
}

/** An installed candidate's layout, in folders whose names need escaping. */
function installedProgram() {
  const root = join(freshDirectory('service-program'), 'a program & more');
  mkdirSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'dist', 'corvidae-worker.js'), '');
  writeFileSync(join(root, 'bin', 'corvidae-worker'), '#!/bin/sh\n', { mode: 0o755 });
  return {
    program: join(root, 'dist', 'corvidae-worker.js'),
    executable: join(root, 'bin', 'corvidae-worker'),
  };
}

type Run = { code: number; output: string; errors: string };

/** A user folder, a manager, and homes that can be paired and connected. */
function createWorld() {
  const userHome = freshDirectory('service-user');
  const launchd = fakeLaunchd();
  const installed = installedProgram();
  const printed: string[] = [];
  const hooks: { afterWrite?: () => void; wait?: () => void | Promise<void> } = {};
  const manager: ServiceManager = {
    platform: 'darwin',
    userId: USER_ID,
    accountHomeDirectory: () => userHome,
    program: installed.program,
    findBun: () => '/opt/a bun & folder/bun',
    launchctl: launchd.launchctl,
    wait: async () => hooks.wait?.(),
    afterWrite: () => hooks.afterWrite?.(),
  };
  const agents = join(userHome, 'Library', 'LaunchAgents');

  async function home({ paired = true, connected = true } = {}) {
    const path = join(freshDirectory('service-home'), 'a home & co');
    expect(await invoke(['init', '--home', path])).toMatchObject({ code: 0 });
    const controller = createPairingController();
    const code = controller.issue('pair');
    if (paired)
      expect(
        await invoke(
          [
            'pair',
            '--origin',
            controller.identity.origin,
            '--scope',
            scopeId,
            '--code-stdin',
            '--yes',
            '--home',
            path,
          ],
          { transport: (request) => controller.handle(request), input: inputOf(code) },
        ),
      ).toMatchObject({ code: 0 });
    if (connected)
      expect(
        await invoke(['connect', '--provider', 'openai', '--key-stdin', '--home', path], {
          input: inputOf(API_KEY),
        }),
      ).toMatchObject({ code: 0 });
    const { installationId } = JSON.parse(
      readFileSync(join(path, 'installation.json'), 'utf8'),
    ) as { installationId: string };
    const label = `com.lostgradient.corvidae-worker.${installationId}`;
    return {
      path,
      label,
      code,
      file: join(agents, `${label}.plist`),
      service: join(path, 'service'),
      keyFile: join(path, 'service', 'engine-key'),
    };
  }

  async function service(
    argumentList: readonly string[],
    path: string,
    options: { key?: string; manager?: Partial<ServiceManager> } = {},
  ): Promise<Run> {
    const result = await invoke(['service', ...argumentList, '--home', path], {
      userHome,
      service: { ...manager, ...options.manager },
      input: inputOf(options.key ?? ENGINE_KEY),
    });
    printed.push(result.output, result.errors);
    return result;
  }

  return { userHome, agents, launchd, installed, hooks, printed, home, service };
}

type World = ReturnType<typeof createWorld>;
type Home = Awaited<ReturnType<World['home']>>;

const decode = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The strings of one entry of the generated file. */
function entry(plist: string, key: string): string[] {
  const found = new RegExp(
    `<key>${key}</key>\\s*(<string>[^<]*</string>|<array>[\\s\\S]*?</array>|<dict>[\\s\\S]*?</dict>)`,
  ).exec(plist);
  return [...(found?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map(([, text]) =>
    decode(text!),
  );
}

const read = (path: string) => readFileSync(path, 'utf8');
const modeOf = (path: string) => statSync(path).mode & 0o777;

/** Whether anything is at `path`, a dangling link included. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The one rule: what is under `LaunchAgents` is absent or the installation's copy. */
function expectOwned(home: Home): void {
  if (present(home.file)) expect(read(home.file)).toBe(read(join(home.service, 'agent.plist')));
}

describe('AC1: install writes the agent and loads it', () => {
  test('the file names the executable and the home by absolute path, and loads by user', async () => {
    const world = createWorld();
    const home = await world.home();

    expect(await world.service(['install', ...values], home.path)).toMatchObject({
      code: 0,
      errors: '',
    });

    const plist = read(home.file);
    expect(entry(plist, 'Label')).toEqual([home.label]);
    expect(entry(plist, 'ProgramArguments')).toEqual([
      world.installed.executable,
      'run',
      '--home',
      home.path,
      ...values,
    ]);
    expect(entry(plist, 'EnvironmentVariables')).toEqual(['/opt/a bun & folder:/usr/bin:/bin']);
    expect([...plist.matchAll(/<key>([^<]+)<\/key>/g)].map(([, key]) => key)).toEqual([
      'Label',
      'ProgramArguments',
      'EnvironmentVariables',
      'PATH',
      'RunAtLoad',
      'KeepAlive',
      'Crashed',
      'ExitTimeOut',
      'Umask',
      'StandardErrorPath',
    ]);
    expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>45<\/integer>/);
    // 63 is 077: a property list takes no octal.
    expect(plist).toMatch(/<key>Umask<\/key>\s*<integer>63<\/integer>/);
    expect(plist).not.toContain('a home & co');
    expect(world.launchd.calls.at(-1)).toEqual(['bootstrap', `gui/${USER_ID}`, home.file]);
    expect([...world.launchd.loaded]).toEqual([home.label]);
  });

  test('a key flag without --engine, and arguments run would refuse, exit 64', async () => {
    const world = createWorld();
    const home = await world.home();
    const before = snapshot(home.path);
    for (const argumentList of [
      ['install', ...values, '--key-stdin'],
      ['install', ...values, '--key-fd', '3'],
      ['install', ...values, '--timeout', '5'],
      ['install', '--provider', 'openai'],
      ['install', '--model', 'key-model'],
      ['install', ...values, '--engine', 'http://engine.example.test'],
      ['status', '--dry-run'],
      ['stop', '--provider', 'openai'],
    ])
      expect(await world.service(argumentList, home.path)).toMatchObject({ code: 64 });
    expect(snapshot(home.path)).toEqual(before);
    expect(existsSync(world.agents)).toBe(false);
  });
});

describe('AC2: no secret is written or printed', () => {
  test('the file, the arguments, the output and the log hold none', async () => {
    const world = createWorld();
    const home = await world.home();
    const secrets = readdirSync(join(home.path, 'secrets')).map((name) =>
      read(join(home.path, 'secrets', name)),
    );
    expect(secrets).toHaveLength(1);
    const written: string[] = [];
    for (const argumentList of [
      ['install', ...withEngine, '--dry-run'],
      ['install', ...withEngine],
      ['status'],
      ['stop'],
      ['restart'],
    ]) {
      expect(await world.service(argumentList, home.path)).toMatchObject({ code: 0 });
    }
    written.push(read(join(home.service, 'error.log')));
    written.push(read(home.file), read(join(home.service, 'agent.plist')));
    written.push(world.launchd.calls.flat().join('\n'), world.printed.join('\n'));
    expect(await world.service(['remove'], home.path)).toMatchObject({ code: 0 });
    written.push(world.printed.join('\n'));

    for (const marker of [ENGINE_KEY, API_KEY, home.code, ...secrets])
      expect(written.filter((text) => text.includes(marker))).toEqual([]);
  });

  test('an engine key that cannot be one is not repeated', async () => {
    const world = createWorld();
    const home = await world.home();
    const result = await world.service(['install', ...withEngine], home.path, {
      key: 'MARKER with spaces',
    });
    expect(result.code).toBe(3);
    expect(result.output + result.errors).not.toContain('MARKER');
    expect(existsSync(home.service)).toBe(false);
  });
});

describe('AC3: installing again, two homes, and what install refuses', () => {
  test('the same values change nothing and restart nothing', async () => {
    const world = createWorld();
    const home = await world.home();
    for (const argumentList of [values, withEngine]) {
      expect(await world.service(['install', ...argumentList], home.path)).toMatchObject({
        code: 0,
      });
      const before = [snapshot(home.path), snapshot(world.userHome)];
      const calls = world.launchd.changes();
      let writes = 0;
      world.hooks.afterWrite = () => (writes += 1);
      // A running agent holds the guard, which does not make its own reinstall fail.
      const guard = await acquireGuard(join(home.path, 'instance.lock'));
      const again = await world.service(['install', ...argumentList], home.path);
      await guard.release();
      world.hooks.afterWrite = () => undefined;

      expect(again.code).toBe(0);
      expect(again.output).toContain('Unchanged');
      expect([snapshot(home.path), snapshot(world.userHome)]).toEqual(before);
      expect(world.launchd.changes()).toEqual(calls);
      expect(writes).toBe(0);
    }
  });

  test('new values stop the old agent, wait for its guard, then write and load', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);
    const guard = await acquireGuard(join(home.path, 'instance.lock'));
    let held: HeldGuard | undefined = guard;
    const order: string[] = [];
    let waits = 0;
    world.hooks.wait = async () => {
      waits += 1;
      if (waits === 3) {
        await held?.release();
        held = undefined;
        order.push('released');
      }
    };
    const first = read(home.file);
    world.hooks.afterWrite = () => {
      const last = world.launchd.changes().at(-1);
      order.push(present(home.file) && read(home.file) !== first ? 'new file' : (last ?? ''));
    };

    const changed = await world.service(
      ['install', '--provider', 'openai', '--model', 'other-model'],
      home.path,
    );

    expect(changed.code).toBe(0);
    expect(order[0]).toBe('bootout');
    expect(order.indexOf('released')).toBeLessThan(order.indexOf('new file'));
    expect(world.launchd.changes()).toEqual(['bootstrap', 'bootout', 'bootstrap']);
    expect(entry(read(home.file), 'ProgramArguments')).toContain('other-model');
    expectOwned(home);
  });

  test('a new engine key alone restarts the agent', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...withEngine], home.path);
    await world.service(['install', ...withEngine], home.path, { key: OTHER_ENGINE_KEY });
    expect(read(home.keyFile)).toBe(`${OTHER_ENGINE_KEY}\n`);
    expect(world.launchd.changes()).toEqual(['bootstrap', 'bootout', 'bootstrap']);
  });

  test('two homes give two labels and two files', async () => {
    const world = createWorld();
    const first = await world.home();
    const second = await world.home();
    expect(await world.service(['install', ...values], first.path)).toMatchObject({ code: 0 });
    expect(await world.service(['install', ...values], second.path)).toMatchObject({ code: 0 });
    expect(first.label).not.toBe(second.label);
    expect(readdirSync(world.agents).toSorted()).toEqual(
      [`${first.label}.plist`, `${second.label}.plist`].toSorted(),
    );
    expect(await world.service(['remove'], first.path)).toMatchObject({ code: 0 });
    expect(readdirSync(world.agents)).toEqual([`${second.label}.plist`]);
    expect([...world.launchd.loaded]).toEqual([second.label]);
  });

  async function refused(
    world: World,
    home: Home,
    options: { code: number; says: string; manager?: Partial<ServiceManager> },
  ) {
    const before = snapshot(home.path);
    const result = await world.service(['install', ...values], home.path, options);
    expect(result).toMatchObject({ code: options.code });
    expect(result.errors).toContain(options.says);
    expect(snapshot(home.path)).toEqual(before);
    expect(existsSync(world.agents)).toBe(false);
    expect(world.launchd.changes()).toEqual([]);
  }

  test('a home that is not paired', async () => {
    const world = createWorld();
    await refused(world, await world.home({ paired: false }), { code: 3, says: 'not paired' });
  });

  test('a provider that is not connected', async () => {
    const world = createWorld();
    await refused(world, await world.home({ connected: false }), {
      code: 5,
      says: 'not_connected',
    });
  });

  test('a program that is not the installed one', async () => {
    const world = createWorld();
    const home = await world.home();
    const source = join(import.meta.dir, 'main.ts');
    await refused(world, home, { code: 3, says: 'installed', manager: { program: source } });
    unlinkSync(world.installed.executable);
    await refused(world, home, { code: 3, says: 'installed' });
  });

  test('a Bun that cannot be found', async () => {
    const world = createWorld();
    await refused(world, await world.home(), {
      code: 3,
      says: 'bun',
      manager: { findBun: () => null },
    });
  });

  test('a guard another process holds', async () => {
    const world = createWorld();
    const home = await world.home();
    const guard = await acquireGuard(join(home.path, 'instance.lock'));
    await refused(world, home, { code: 3, says: `held by process ${process.pid}` });
    await guard.release();
  });

  test('a guard still held once the old agent is unloaded leaves it as it was', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);
    const before = read(home.file);
    const guard = await acquireGuard(join(home.path, 'instance.lock'));
    const result = await world.service(
      ['install', '--provider', 'openai', '--model', 'other-model'],
      home.path,
    );
    await guard.release();
    expect(result.code).toBe(3);
    expect(read(home.file)).toBe(before);
    expectOwned(home);
    expect([...world.launchd.loaded]).toEqual([home.label]);
  });

  test('an agent that does not unload is reported, and nothing is written', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);
    const before = [snapshot(home.path), snapshot(world.userHome)];
    const launchctl = async (argumentList: readonly string[]) =>
      argumentList[0] === 'bootout' ? 36 : world.launchd.launchctl(argumentList);
    for (const argumentList of [['stop'], ['restart'], ['remove']]) {
      const result = await world.service(argumentList, home.path, { manager: { launchctl } });
      expect(result.code).toBe(3);
      expect(result.errors).toContain('bootout exited 36');
      expect([snapshot(home.path), snapshot(world.userHome)]).toEqual(before);
    }
  });

  test('a launchctl that fails to load is reported', async () => {
    const world = createWorld();
    const home = await world.home();
    const launchctl = async (argumentList: readonly string[]) =>
      argumentList[0] === 'bootstrap' ? 5 : world.launchd.launchctl(argumentList);
    const result = await world.service(['install', ...values], home.path, {
      manager: { launchctl },
    });
    expect(result.code).toBe(3);
    expect(result.errors).toContain('bootstrap exited 5');
    expectOwned(home);
  });

  test('a HOME that is not the account’s, which launchd does not read', async () => {
    const world = createWorld();
    const home = await world.home();
    await refused(world, home, {
      code: 3,
      says: 'HOME',
      manager: { accountHomeDirectory: () => '/Users/someone-else' },
    });
  });
});

describe('AC4: only the file that equals the copy is touched', () => {
  const changing = [['install', ...values], ['stop'], ['restart'], ['remove']];

  const spoil = [
    ['a stranger’s file', false, (home: Home) => writeFileSync(home.file, '<plist/>\n')],
    ['an edited file', true, (home: Home) => writeFileSync(home.file, `${read(home.file)} `)],
    [
      'a symbolic link',
      true,
      (home: Home) => {
        const target = join(dirname(home.path), 'elsewhere.plist');
        writeFileSync(target, read(home.file));
        unlinkSync(home.file);
        symlinkSync(target, home.file);
      },
    ],
    [
      'a dangling link',
      false,
      (home: Home) => symlinkSync(join(dirname(home.path), 'nowhere'), home.file),
    ],
    ['a folder', false, (home: Home) => mkdirSync(home.file)],
  ] as const;

  test.each(spoil)(
    '%s is left alone and named, with nothing touched',
    async (_name, installedFirst, spoiled) => {
      const world = createWorld();
      const home = await world.home();
      if (installedFirst) await world.service(['install', ...values], home.path);
      else mkdirSync(world.agents, { recursive: true });
      spoiled(home);
      const state = () => [
        snapshot(home.path),
        lstatSync(home.file).isDirectory() ? 'folder' : snapshot(world.userHome),
      ];
      const before = state();
      const calls = world.launchd.changes();

      for (const argumentList of changing) {
        for (const dry of [[], ['--dry-run']]) {
          const result = await world.service([...argumentList, ...dry], home.path);
          expect(result.code).toBe(3);
          expect(result.errors).toContain(home.file);
          expect(state()).toEqual(before);
        }
      }
      expect(world.launchd.changes()).toEqual(calls);
      const status = await world.service(['status'], home.path);
      expect(status.output).toContain('changed by someone else');
    },
  );
});

describe('AC4: a file changed while the old agent drains', () => {
  test.each([
    ['install', ['install', '--provider', 'openai', '--model', 'other-model']],
    ['restart', ['restart']],
    ['remove', ['remove']],
  ])('%s leaves it alone and loads nothing', async (_name, argumentList) => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);
    const launchctl = async (call: readonly string[]) => {
      if (call[0] === 'bootout') writeFileSync(home.file, '<plist/>\n');
      return world.launchd.launchctl(call);
    };

    const result = await world.service(argumentList, home.path, { manager: { launchctl } });

    expect(result.code).toBe(3);
    expect(result.errors).toContain(home.file);
    expect(read(home.file)).toBe('<plist/>\n');
    expect(world.launchd.changes()).toEqual(['bootstrap', 'bootout']);
  });
});

describe('AC6: status, stop, restart and remove', () => {
  test('status says what is there, whether the home is held and where the log is', async () => {
    const world = createWorld();
    const home = await world.home();
    const status = async () => {
      const result = await world.service(['status'], home.path);
      expect(result).toMatchObject({ code: 0, errors: '' });
      return result.output;
    };

    expect(await status()).toContain('State: absent');
    expect(await status()).toContain('Home: not held');
    expect(await status()).toContain(`Error log: ${join(home.service, 'error.log')}`);
    await world.service(['install', ...values], home.path);
    expect(await status()).toContain('State: loaded');
    const guard = await acquireGuard(join(home.path, 'instance.lock'));
    expect(await status()).toContain(`Home: held by process ${process.pid}`);
    await guard.release();
    world.launchd.loaded.clear();
    expect(await status()).toContain('State: installed, not loaded');
  });

  test('stop unloads, restart loads again, and both can be repeated', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);

    const stopped = await world.service(['stop'], home.path);
    expect(stopped).toMatchObject({ code: 0 });
    expect(stopped.output).toContain('next sign-in');
    expect(world.launchd.loaded.size).toBe(0);
    expect(present(home.file)).toBe(true);
    expect(await world.service(['stop'], home.path)).toMatchObject({ code: 0 });

    for (const _ of [1, 2]) {
      expect(await world.service(['restart'], home.path)).toMatchObject({ code: 0 });
      expect([...world.launchd.loaded]).toEqual([home.label]);
    }
    expect(world.launchd.changes()).toEqual([
      'bootstrap',
      'bootout',
      'bootstrap',
      'bootout',
      'bootstrap',
    ]);
  });

  test('restart without an installed service says to install one', async () => {
    const world = createWorld();
    const home = await world.home();
    const result = await world.service(['restart'], home.path);
    expect(result.code).toBe(3);
    expect(result.errors).toContain('service install');
  });

  test('restart is refused while another process holds a home whose agent is stopped', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...values], home.path);
    await world.service(['stop'], home.path);
    const guard = await acquireGuard(join(home.path, 'instance.lock'));
    const result = await world.service(['restart'], home.path);
    await guard.release();
    expect(result.code).toBe(3);
    expect(world.launchd.loaded.size).toBe(0);
  });

  test('remove deletes what it owns and leaves the rest byte for byte', async () => {
    const world = createWorld();
    const home = await world.home();
    writeFileSync(join(home.path, 'receipts.jsonl'), '{"kept":true}\n');
    const kept = () =>
      Object.fromEntries(
        Object.entries(snapshot(home.path)).filter(([path]) => !path.startsWith('service')),
      );
    const before = kept();
    await world.service(['install', ...withEngine], home.path);

    for (const _ of [1, 2]) {
      expect(await world.service(['remove'], home.path)).toMatchObject({ code: 0, errors: '' });
      expect(present(home.file)).toBe(false);
      expect(present(home.service)).toBe(false);
      expect(world.launchd.loaded.size).toBe(0);
      expect(kept()).toEqual(before);
    }
  });

  test('a lock a killed command left does not stop the next one', async () => {
    const world = createWorld();
    const home = await world.home();
    const gone = { version: 1, pid: 999_999_999, startedAt: 'long ago', token: 'gone' };
    writeFileSync(join(home.path, 'service.lock'), `${JSON.stringify(gone)}\n`, { mode: 0o600 });
    expect(await world.service(['install', ...values], home.path)).toMatchObject({ code: 0 });
    expect(present(join(home.path, 'service.lock'))).toBe(false);
  });

  test('a second command on the same home waits its turn by being refused', async () => {
    const world = createWorld();
    const home = await world.home();
    const lock = await acquireGuard(join(home.path, 'service.lock'));
    const result = await world.service(['install', ...values], home.path);
    await lock.release();
    expect(result.code).toBe(3);
    expect(present(home.file)).toBe(false);
  });

  test.each([
    ['install', ['install', ...values]],
    ['stop', ['stop']],
    ['restart', ['restart']],
    ['remove', ['remove']],
  ])('%s --dry-run prints the file and the calls, and does neither', async (name, argumentList) => {
    const world = createWorld();
    const home = await world.home();
    if (name !== 'install') await world.service(['install', ...values], home.path);
    const before = [snapshot(home.path), snapshot(world.userHome)];
    const calls = world.launchd.calls.length;

    const result = await world.service([...argumentList, '--dry-run'], home.path);

    expect(result).toMatchObject({ code: 0, errors: '' });
    expect(result.output).toContain(`<string>${home.label}</string>`);
    expect(result.output).toContain(
      name === 'restart' || name === 'install'
        ? `launchctl bootstrap gui/${USER_ID} ${home.file}`
        : `launchctl bootout gui/${USER_ID}/${home.label}`,
    );
    expect([snapshot(home.path), snapshot(world.userHome)]).toEqual(before);
    expect(world.launchd.calls).toHaveLength(calls);
  });
});

/** What a command is killed during: where it starts, what it is asked and how it should end. */
const interrupted = [
  ['install', undefined, ['install', ...values], 'loaded'],
  ['install with an engine', undefined, ['install', ...withEngine], 'loaded'],
  ['reinstall with an engine', values, ['install', ...withEngine], 'loaded'],
  ['reinstall without the engine', withEngine, ['install', ...values], 'loaded'],
  ['stop', withEngine, ['stop'], 'stopped'],
  ['restart', values, ['restart'], 'loaded'],
  ['remove', withEngine, ['remove'], 'removed'],
] as const;

describe('AC6: killed after any single write, the next command finishes', () => {
  test.each(interrupted)('%s', async (_name, first, argumentList, ending) => {
    const world = createWorld();
    const home = await world.home();
    async function start() {
      world.hooks.afterWrite = () => undefined;
      expect(await world.service(['remove'], home.path)).toMatchObject({ code: 0 });
      if (first !== undefined)
        expect(await world.service(['install', ...first], home.path)).toMatchObject({ code: 0 });
    }
    function after(writes: number) {
      let count = 0;
      world.hooks.afterWrite = () => {
        count += 1;
        if (count === writes) throw new Error('killed');
      };
      return () => count;
    }
    function result() {
      return {
        loaded: [...world.launchd.loaded],
        file: present(home.file) ? read(home.file) : undefined,
        service: present(home.service) ? snapshot(home.service) : undefined,
        library: present(join(world.userHome, 'Library'))
          ? readdirSync(join(world.userHome, 'Library'), {
              recursive: true,
              encoding: 'utf8',
            }).toSorted((first, second) => first.localeCompare(second))
          : [],
      };
    }

    await start();
    const writes = after(Number.POSITIVE_INFINITY);
    expect(await world.service(argumentList, home.path)).toMatchObject({ code: 0 });
    const total = writes();
    const expected = result();
    expect(total).toBeGreaterThan(0);
    expect(expected.loaded).toEqual(ending === 'loaded' ? [home.label] : []);

    for (let write = 1; write <= total; write += 1) {
      for (const next of ['same command', 'remove'] as const) {
        await start();
        after(write);
        expect(await world.service(argumentList, home.path)).toMatchObject({ code: 3 });
        expectOwned(home);
        world.hooks.afterWrite = () => undefined;
        expect(await world.service(['status'], home.path)).toMatchObject({ code: 0 });
        const argument = next === 'remove' ? ['remove'] : argumentList;
        expect(await world.service(argument, home.path)).toMatchObject({ code: 0, errors: '' });
        expectOwned(home);
        if (next === 'same command') expect(result()).toEqual(expected);
        else {
          expect(result()).toMatchObject({ loaded: [], file: undefined, service: undefined });
          expect(result().library).toEqual(expected.library.length === 0 ? [] : ['LaunchAgents']);
        }
      }
    }
  });
});

describe('AC7: off macOS', () => {
  test.each([
    [['install', ...values]],
    [['status']],
    [['stop']],
    [['restart']],
    [['remove']],
    [['install', ...values, '--dry-run']],
  ])('%j exits 9, names run and writes nothing', async (argumentList) => {
    const world = createWorld();
    const home = await world.home();
    const before = [snapshot(home.path), snapshot(world.userHome)];
    const result = await world.service(argumentList, home.path, {
      manager: { platform: 'linux' },
    });
    expect(result).toMatchObject({ code: 9, output: '' });
    expect(result.errors).toContain('service_manager_unsupported');
    expect(result.errors).toContain('corvidae-worker run --provider');
    expect([snapshot(home.path), snapshot(world.userHome)]).toEqual(before);
    expect(world.launchd.calls).toEqual([]);
  });
});

describe('AC8: the engine key and what the person is told', () => {
  test('without --engine no key is asked for or stored', async () => {
    const world = createWorld();
    const home = await world.home();
    const result = await invoke(['service', 'install', ...values, '--home', home.path], {
      userHome: world.userHome,
      service: {
        platform: 'darwin',
        userId: USER_ID,
        accountHomeDirectory: () => world.userHome,
        program: world.installed.program,
        findBun: () => '/opt/bun/bun',
        launchctl: world.launchd.launchctl,
        wait: async () => undefined,
      },
    });
    expect(result).toMatchObject({ code: 0, errors: '' });
    expect(present(home.keyFile)).toBe(false);
    expect(read(home.file)).not.toContain('StandardInPath');
    expect(read(home.file)).not.toContain('--key-stdin');
  });

  test('with --engine the key is its owner’s alone, and the agent reads it as input', async () => {
    const world = createWorld();
    const home = await world.home();
    const masked = process.umask(0o022);
    try {
      await world.service(['install', ...withEngine], home.path);
    } finally {
      process.umask(masked);
    }
    expect(read(home.keyFile)).toBe(`${ENGINE_KEY}\n`);
    expect(modeOf(home.keyFile)).toBe(0o600);
    expect(modeOf(home.service)).toBe(0o700);
    expect(modeOf(join(home.service, 'error.log'))).toBe(0o600);
    const plist = read(home.file);
    expect(entry(plist, 'StandardInPath')).toEqual([home.keyFile]);
    expect(entry(plist, 'ProgramArguments').slice(-7)).toEqual([
      ...values,
      '--engine',
      ENGINE,
      '--key-stdin',
    ]);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(
      /<key>KeepAlive<\/key>\s*<dict>\s*<key>Crashed<\/key>\s*<true\/>\s*<\/dict>/,
    );
  });

  test('a key at the terminal is asked for without echo', async () => {
    const world = createWorld();
    const home = await world.home();
    const asked: [string, boolean][] = [];
    const result = await invoke(
      ['service', 'install', ...values, '--engine', ENGINE, '--home', home.path],
      {
        userHome: world.userHome,
        service: {
          platform: 'darwin',
          userId: USER_ID,
          accountHomeDirectory: () => world.userHome,
          program: world.installed.program,
          findBun: () => '/opt/bun/bun',
          launchctl: world.launchd.launchctl,
          wait: async () => undefined,
        },
        input: {
          isTerminal: true,
          readTerminal: (prompt, echo) => {
            asked.push([prompt, echo]);
            return Promise.resolve(ENGINE_KEY);
          },
          readProtected: () => Promise.reject(new Error('The key comes from the terminal.')),
          end: () => undefined,
        },
      },
    );
    expect(result).toMatchObject({ code: 0 });
    expect(asked).toEqual([['Engine key: ', false]]);
  });

  test.each([
    [values, ['openai', 'key-model', 'service remove']],
    [withEngine, ['openai', 'key-model', 'engine key', 'service remove']],
  ])('the approval is printed before anything is written (%j)', async (argumentList, says) => {
    const world = createWorld();
    const home = await world.home();
    let printedFirst: string | undefined;
    const printed = { output: '' };
    const result = await invoke(['service', 'install', ...argumentList, '--home', home.path], {
      userHome: world.userHome,
      writeOutput: (text) => {
        printed.output += text;
      },
      input: inputOf(ENGINE_KEY),
      service: {
        platform: 'darwin',
        userId: USER_ID,
        accountHomeDirectory: () => world.userHome,
        program: world.installed.program,
        findBun: () => '/opt/bun/bun',
        launchctl: world.launchd.launchctl,
        wait: async () => undefined,
        afterWrite: () => (printedFirst ??= printed.output),
      },
    });
    expect(result.code).toBe(0);
    for (const text of says) expect(printedFirst).toContain(text);
  });

  test('a readable key file left by hand is closed again', async () => {
    const world = createWorld();
    const home = await world.home();
    await world.service(['install', ...withEngine], home.path);
    chmodSync(home.keyFile, 0o644);
    await world.service(['install', ...withEngine], home.path, { key: OTHER_ENGINE_KEY });
    expect(modeOf(home.keyFile)).toBe(0o600);
  });
});
