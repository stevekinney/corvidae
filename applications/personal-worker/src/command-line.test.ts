import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import manifest from '../package.json' with { type: 'json' };
import type { CommandExtension, StatusReport } from './command-line.ts';
import { acquireGuard } from './instance-guard.ts';
import {
  freshDirectory,
  invoke,
  processTable,
  removeFreshDirectories,
  snapshot,
} from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const table = processTable(new Map([[process.pid, 'mine']]));
const guard = { processTable: table };

async function installed() {
  const home = join(freshDirectory('command'), 'home');
  const { code } = await invoke(['init', '--home', home]);
  expect(code).toBe(0);
  const { installationId } = JSON.parse(readFileSync(join(home, 'installation.json'), 'utf8')) as {
    installationId: string;
  };
  return { home, installationId };
}

describe('help and version', () => {
  test.each([
    [['help']],
    [['--help']],
    [['-h']],
    [['init', '--help']],
    [['version']],
    [['--version']],
    [['init', '--version']],
  ])('%j succeeds without creating or requesting anything', async (argumentList) => {
    const userHome = freshDirectory('help');
    const result = await invoke(argumentList, { userHome });

    expect(result.code).toBe(0);
    expect(result.errors).toBe('');
    expect(result.requests).toEqual([]);
    expect(snapshot(userHome)).toEqual({});
  });

  test('help lists only the commands that work, and version names the package version', async () => {
    const help = await invoke(['help']);
    const listed = help.output.split('Commands:\n')[1]!.split('\n\n')[0]!.split('\n');
    expect(listed.map((line) => line.trim().split(/ {2,}/)[0])).toEqual([
      'help',
      'version',
      'init',
      'status',
      'doctor',
      'pair',
      'pairing status',
      'unpair',
      'connect',
      'connections',
      'models',
      'refresh',
      'disconnect',
      'capability',
      'run',
      'service install',
      'service status',
      'service stop',
      'service restart',
      'service remove',
    ]);
    const version = await invoke(['version']);
    expect(version.output).toBe(`corvidae-worker ${manifest.version}\n`);
  });
});

describe('usage errors', () => {
  test.each([
    [[], 'A command is required'],
    [['--nope'], 'Unknown flag --nope'],
    [['status', '--token=SECRET-MARKER'], 'Unknown flag --token'],
    [['status', '-SECRET_MARKER'], 'Unknown flag'],
    [['SECRET-MARKER'], 'Unknown command'],
    [['login'], 'Unknown command'],
    [['connect', '--key', 'SECRET-MARKER'], 'never taken from an argument'],
    [['connect', '--api-key=SECRET-MARKER'], 'never taken from an argument'],
    [['connect', 'SECRET-MARKER'], 'Too many arguments'],
    [['connect', '--key-stdin', '--key-fd', '3'], 'Use one of --key-stdin and --key-fd'],
    [['capability', '--share', '--withdraw'], 'Use one of --share and --withdraw'],
    [['start'], 'Unknown command'],
    [['status', 'SECRET-MARKER'], 'Too many arguments'],
    [['status', '--home'], '--home needs a path'],
    [['status', '--home', '--json'], '--home needs a path'],
    [['status', '--home='], '--home needs a path'],
    [['status', '--home', 'a', '--home=b'], '--home was given twice'],
    [['init', '--json'], '--json applies only to status'],
    [['--nope=value'], 'Unknown flag --nope.'],
    [['--nope=SECRET-MARKER'], 'Unknown flag --nope.'],
    [['--token', 'SECRET-MARKER'], 'Unknown flag --token.'],
    [['-x'], 'Unknown flag -x.'],
    [['-pSECRET-MARKER'], 'Unknown flag.'],
    [['-psecretvalue'], 'Unknown flag.'],
  ])('%j exits 64 and repeats no value', async (argumentList, message) => {
    const userHome = freshDirectory('usage');
    const result = await invoke(argumentList, { userHome });

    expect(result.code).toBe(64);
    expect(result.errors).toContain(message);
    expect(result.errors).not.toContain('SECRET');
    expect(result.errors).not.toContain('value');
    expect(result.output).toBe('');
    expect(snapshot(userHome)).toEqual({});
  });
});

describe('the arguments of run', () => {
  const engine = 'wss://engine.example.test/v1/tasks/default/stream';
  const model = ['--model', 'model-one'];
  const provider = ['--provider', 'openai'];
  const complete = ['run', '--engine', engine, ...provider, ...model];

  test.each([
    [['run'], 'run needs --provider'],
    [['run', ...provider], 'run needs --model'],
    [['run', ...provider, ...model, '--key-stdin'], 'which only --engine needs'],
    [['run', ...provider, ...model, '--key-fd', '3'], 'which only --engine needs'],
    [['run', ...provider, ...model, '--timeout', '5'], 'which only --engine needs'],
    [['run', '--engine', '', ...provider, ...model], '--engine needs'],
    [['run', '--engine', engine, ...model, '--key-stdin'], 'run needs --provider'],
    [
      ['run', '--engine', engine, '--provider', 'SECRET', ...model, '--key-stdin'],
      'run needs --provider',
    ],
    [['run', '--engine', engine, ...provider, '--key-stdin'], '--model'],
    [
      ['run', '--engine', engine, ...provider, '--model', 'SECRET\n', '--key-stdin'],
      'one model identifier',
    ],
    [[...complete, '--timeout', '0', '--key-stdin'], '--timeout'],
    [[...complete, '--key-fd', '0'], '--key-fd'],
    [[...complete, '--key-stdin', '--key-fd', '3'], 'Use one of'],
    [[...complete, '--key', 'SECRET'], 'never taken from an argument'],
    [complete, 'no terminal'],
  ])('%j exits 64 and repeats no value', async (argumentList, message) => {
    const result = await invoke(argumentList);

    expect(result).toMatchObject({ code: 64, output: '' });
    expect(result.errors).toContain(message);
    expect(result.errors).not.toContain('SECRET');
  });

  test.each([
    'SECRET',
    'https://SECRET.example.test/v1/tasks/default/stream',
    'ws://SECRET.example.test/v1/tasks/default/stream',
    'ws://127.0.0.2/v1/tasks/SECRET/stream',
    'ws://localhost.SECRET.test/v1/tasks/default/stream',
    'wss://SECRET@engine.example.test/v1/tasks/default/stream',
    'wss://user:SECRET@engine.example.test/v1/tasks/default/stream',
    'wss://@engine.example.test/v1/tasks/SECRET/stream',
    'wss://engine.example.test/v1/tasks/default/stream?key=SECRET',
    'wss://engine.example.test/v1/tasks/SECRET/stream?',
    'wss://engine.example.test/v1/tasks/default/stream#SECRET',
    'wss://engine.example.test/v1/tasks/SECRET/stream#',
    'wss://engine.example.test/SECRET',
    'wss://engine.example.test/v1/tasks/SECRET/stream/',
    'wss://engine.example.test/v1/tasks/SECRET%2Fother/stream',
    'wss://engine.example.test/api/v1/tasks/SECRET/stream',
  ])('--engine %s exits 64 without repeating it', async (address) => {
    const result = await invoke(['run', '--engine', address, ...provider, ...model, '--key-stdin']);

    expect(result).toMatchObject({ code: 64, output: '' });
    expect(result.errors).toContain('--engine must be a worker stream address');
    expect(result.errors).not.toContain('SECRET');
  });

  // Accepted, so the command goes on to look for an installation and finds none.
  test.each([
    engine,
    'ws://localhost:7000/v1/tasks/default/stream',
    'ws://127.0.0.1:7000/v1/tasks/my-queue_1/stream',
    'ws://[::1]:7000/v1/tasks/default/stream',
  ])('--engine %s is accepted', async (address) => {
    const result = await invoke(['run', '--engine', address, ...provider, ...model, '--key-stdin']);

    expect(result).toMatchObject({ code: 1, output: '' });
  });

  test('without --engine no key is needed, with no terminal to ask for one', async () => {
    const result = await invoke(['run', ...provider, ...model]);

    expect(result).toMatchObject({ code: 1, output: '' });
    expect(result.errors).toContain('not installed or enrolled');
  });
});

describe('status', () => {
  test('exits 1 and prints no object when nothing is installed', async () => {
    const userHome = freshDirectory('absent');
    const empty = freshDirectory('empty');
    for (const argumentList of [
      ['status', '--json'],
      ['status'],
      ['status', '--json', '--home', empty],
      ['status', '--home', join(empty, 'missing')],
    ]) {
      const result = await invoke(argumentList, { userHome });
      expect(result.code).toBe(1);
      expect(result.output).toBe('');
      expect(result.errors).toContain('not installed or enrolled');
      expect(result.errors).toContain('corvidae-worker init');
    }
    expect(snapshot(userHome)).toEqual({});
    expect(snapshot(empty)).toEqual({});
  });

  test('reports a stopped installation that is not enrolled', async () => {
    const { home, installationId } = await installed();
    const before = snapshot(home);

    const json = await invoke(['status', '--json', '--home', home], { guard });
    const text = await invoke(['status', '--home', home], { guard });

    expect(json.code).toBe(0);
    const report = { version: 1, installationId, state: 'stopped' } satisfies StatusReport;
    expect(json.output).toBe(`${JSON.stringify(report)}\n`);
    expect(text.output).toBe(
      `Installation: ${installationId}\nHome: ${home}\nWorker: stopped\nEnrollment: run corvidae-worker pairing status\n`,
    );
    expect(snapshot(home)).toEqual(before);
  });

  test('reports a running Worker with its process identifier', async () => {
    const { home, installationId } = await installed();
    const held = await acquireGuard(join(home, 'instance.lock'), guard);
    try {
      const result = await invoke(['status', '--json', '--home', home], { guard });
      const report = {
        version: 1,
        installationId,
        state: 'running',
        pid: process.pid,
      } satisfies StatusReport;
      expect(result.code).toBe(0);
      expect(result.output).toBe(`${JSON.stringify(report)}\n`);
    } finally {
      await held.release();
    }
  });

  test('exits 2 for a stale guard and does not clear it', async () => {
    const { home, installationId } = await installed();
    writeFileSync(
      join(home, 'instance.lock'),
      '{"version":1,"pid":999,"startedAt":"then","token":"t"}\n',
    );
    const before = snapshot(home);

    const result = await invoke(['status', '--json', '--home', home], { guard });

    const report = { version: 1, installationId, state: 'stale', pid: 999 } satisfies StatusReport;
    expect(result.code).toBe(2);
    expect(result.output).toBe(`${JSON.stringify(report)}\n`);
    expect(snapshot(home)).toEqual(before);
  });

  test('exits 3 for a newer installation and leaves it unchanged', async () => {
    const { home } = await installed();
    writeFileSync(join(home, 'installation.json'), '{"version":2}\n');
    const before = snapshot(home);

    for (const command of ['status', 'init']) {
      const result = await invoke([command, '--home', home], { guard });
      expect(result.code).toBe(3);
      expect(result.errors).toContain('newer version');
    }
    expect(snapshot(home)).toEqual(before);
  });

  test('exits 3, never 1, on a failure it did not expect', async () => {
    const result = await invoke(['status'], {
      userHomeDirectory: () => {
        throw new Error('SECRET-MARKER');
      },
      environment: {},
    });

    expect(result.code).toBe(3);
    expect(result.errors).toBe('corvidae-worker: unexpected failure (no error code).\n');
  });
});

describe('choosing a home', () => {
  test('prefers --home, then CORVIDAE_WORKER_HOME, then the default root', async () => {
    const userHome = freshDirectory('precedence');
    const flag = join(userHome, 'flag');
    const variable = join(userHome, 'variable');
    const environment = { HOME: userHome, CORVIDAE_WORKER_HOME: variable };

    await invoke(['init', '--home', 'flag'], { userHome, environment });
    await invoke(['init'], { userHome, environment });
    await invoke(['init'], {
      userHome,
      environment: { HOME: userHome, CORVIDAE_WORKER_HOME: '' },
      guard,
    });

    const listing = Object.keys(snapshot(userHome));
    expect(listing).toContain('flag/installation.json');
    expect(listing).toContain('variable/installation.json');
    expect(
      listing.filter((path) => /^\.corvidae\/worker\/[^/]+\/installation\.json$/.test(path)),
    ).toHaveLength(1);
    const byFlag = await invoke(['status', '--home', flag], { userHome, environment });
    const byVariable = await invoke(['status'], { userHome, environment });
    expect(byFlag.output).toContain(`Home: ${flag}\n`);
    expect(byVariable.output).toContain(`Home: ${variable}\n`);
  });

  test('ignores files and empty directories beside a default installation', async () => {
    const userHome = freshDirectory('clutter');
    const root = join(userHome, '.corvidae', 'worker');
    mkdirSync(join(root, 'abandoned'), { recursive: true });
    writeFileSync(join(root, '.DS_Store'), '');
    await invoke(['init', '--home', join(root, 'one')]);

    const result = await invoke(['status'], { userHome, guard });

    expect(result.code).toBe(0);
    expect(result.output).toContain(`Home: ${join(root, 'one')}\n`);
  });

  test('refuses to guess between several default installations', async () => {
    const userHome = freshDirectory('several');
    const root = join(userHome, '.corvidae', 'worker');
    mkdirSync(root, { recursive: true });
    await invoke(['init', '--home', join(root, 'one')]);
    await invoke(['init', '--home', join(root, 'two')]);
    const before = snapshot(userHome);

    for (const command of ['status', 'init']) {
      const result = await invoke([command], { userHome, guard });
      expect(result.code).toBe(64);
      expect(result.errors).toContain('holds 2 installations; name one with --home <path>');
      expect(result.output).toBe('');
    }
    expect(snapshot(userHome)).toEqual(before);
  });

  test('refuses first-time initialization while another holds the default root', async () => {
    const userHome = freshDirectory('root-held');
    const root = join(userHome, '.corvidae', 'worker');
    mkdirSync(root, { recursive: true });
    const held = await acquireGuard(join(root, 'initialization.lock'), guard);
    try {
      const result = await invoke(['init'], { userHome, guard });
      expect(result.code).toBe(3);
      expect(result.errors).toContain('is held by running process');
    } finally {
      await held.release();
    }
  });
});

describe('extensions', () => {
  const extension = (
    access: CommandExtension['access'],
    run: CommandExtension['run'],
  ): CommandExtension => ({ name: 'probe', summary: 'Probe.', access, run });

  test('receive the installation and the transport, and appear in help', async () => {
    const { home, installationId } = await installed();
    const result = await invoke(['probe', '--home', home], {
      extensions: [
        extension('read', async ({ installation, transport, writeOutput }) => {
          writeOutput(installation.installationId);
          await transport(new Request('https://example.invalid/')).catch(() => undefined);
          return 0;
        }),
      ],
    });

    expect(result.output).toBe(installationId);
    expect(result.requests).toHaveLength(1);
    const help = await invoke(['help'], {
      extensions: [extension('read', () => Promise.resolve(0))],
    });
    expect(help.output).toContain('probe');
  });

  test('hold the instance guard only when they change the installation', async () => {
    const { home } = await installed();
    const lock = join(home, 'instance.lock');
    const seen: boolean[] = [];
    const probe = (access: CommandExtension['access']) =>
      extension(access, async () => {
        seen.push(await Bun.file(lock).exists());
        return 0;
      });

    for (const access of ['mutate', 'read'] as const)
      await invoke(['probe', '--home', home], { extensions: [probe(access)], guard });

    expect(seen).toEqual([true, false]);
    expect(await Bun.file(lock).exists()).toBe(false);
  });

  test('that change the installation are refused while its Worker runs', async () => {
    const { home } = await installed();
    const held = await acquireGuard(join(home, 'instance.lock'), guard);
    let ran = false;
    try {
      const result = await invoke(['probe', '--home', home], {
        extensions: [
          extension('mutate', () => {
            ran = true;
            return Promise.resolve(0);
          }),
        ],
        guard,
      });
      expect(result.code).toBe(3);
      expect(ran).toBe(false);
    } finally {
      await held.release();
    }
  });
});
