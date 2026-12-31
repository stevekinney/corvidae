/**
 * COR-3285: the packed candidate, built here and installed with npm into an empty folder, run by the
 * installed command's path. The provider is a fake behind a loopback `HTTPS_PROXY`, under a
 * certificate the command is told to trust with `NODE_EXTRA_CA_CERTS`. No test reaches a real
 * account.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';
import { afterAll, describe, expect, test } from 'bun:test';

import { readSearchPath } from './environment-configuration.ts';
import { detectHostProfile, inspectPath } from './host-profile.ts';
import {
  cleanups,
  createWorld,
  OUTPUT,
  scenario,
  stop,
  type Finished,
} from './worker-run.test-support.ts';
import { snapshot } from './worker.test-support.ts';

const applicationDirectory = resolve(import.meta.dir, '..');
const repositoryRoot = resolve(applicationDirectory, '..', '..');
const version = '0.1.0-candidate.1';
const root = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as {
  license: string;
  engines: { bun: string };
};
const requiredBun = root.engines.bun.replace('>=', '');
const systemPath = '/usr/bin:/bin';
/** What the installed command is given: Bun's folder and the system's. */
const installedPath = `${dirname(process.execPath)}:${systemPath}`;
/** What the build's own tools are found on. */
const toolPath = readSearchPath();

// A container is refused a model account, so there only the refusal can be shown.
const contained =
  detectHostProfile({ platform: process.platform, environment: {}, inspect: inspectPath }) !==
  'personal-machine';

/** Removed at the end of the file: the builds and installs outlive each scenario. */
const made = createTemporaryDirectory('personal-worker-installed');
const work = realpathSync.native(made);
const folder = (...parts: string[]) => {
  const path = join(work, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};

async function execute(
  command: string[],
  options: { cwd?: string; env?: Record<string, string>; input?: string },
): Promise<Finished> {
  const child = spawnWithHangGuard(command, {
    cwd: options.cwd ?? work,
    ...(options.env === undefined ? {} : { env: options.env }),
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

/** Runs a step the test depends on, and returns what it printed. */
async function succeed(...[command, options]: Parameters<typeof execute>): Promise<string> {
  const finished = await execute(command, options);
  expect(finished).toMatchObject({ code: 0 });
  return finished.output;
}

const git = (directory: string, ...argumentList: string[]) =>
  succeed(['git', '-C', directory, ...argumentList], { env: { PATH: toolPath, HOME: work } });

/** This checkout's commit and its uncommitted files again, in another folder with its own install. */
async function secondCheckout(): Promise<string> {
  const directory = join(work, 'second checkout');
  await git(repositoryRoot, 'clone', '--quiet', '--shared', repositoryRoot, directory);
  const changed = await git(
    repositoryRoot,
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=all',
    '--no-renames',
  );
  for (const entry of changed.split('\0').filter((line) => line !== '')) {
    const path = entry.slice(3);
    const source = join(repositoryRoot, path);
    const target = join(directory, path);
    if (!existsSync(source)) {
      rmSync(target, { force: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    chmodSync(target, statSync(source).mode);
  }
  // With this process's own environment, which says where its cache is.
  const cache = await execute([process.execPath, 'pm', 'cache'], { cwd: repositoryRoot });
  expect(cache).toMatchObject({ code: 0 });
  await succeed(
    [
      process.execPath,
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--filter',
      '@lostgradient/personal-worker',
    ],
    {
      cwd: directory,
      env: {
        PATH: toolPath,
        HOME: folder('install-user'),
        BUN_INSTALL_CACHE_DIR: cache.output.trim(),
      },
    },
  );
  return directory;
}

type CandidateRecord = {
  version: string;
  file: string;
  sha256: string;
  integrity: string;
  sourceCommit: string;
  cleanCheckout: boolean;
  bunVersion: string;
  nodeVersion: string;
  npmVersion: string;
  files: { path: string; size: number; sha256: string }[];
  thirdPartyPackages: { name: string; version: string; license: string }[];
  workspacePackages: string[];
};

const hash = (algorithm: 'sha256' | 'sha512', content: Uint8Array, as: 'hex' | 'base64') =>
  new Bun.CryptoHasher(algorithm).update(content).digest(as);

/** `bun run package:candidate` in `checkout`, then the packed file taken apart. */
async function build(checkout: string, name: string, environment: Record<string, string>) {
  const out = join(work, name);
  const command = [
    process.execPath,
    'run',
    'package:candidate',
    '--version',
    version,
    '--out',
    out,
  ];
  const options = {
    cwd: join(checkout, 'applications', 'personal-worker'),
    env: { PATH: toolPath, TMPDIR: work, ...environment },
  };
  await succeed(command, options);
  const record = JSON.parse(readFileSync(join(out, 'candidate.json'), 'utf8')) as CandidateRecord;
  const tarball = join(out, record.file);
  const extracted = folder(`${name}-extracted`);
  await succeed(['tar', '-xzf', tarball, '-C', extracted], { env: { PATH: systemPath } });
  const listing = await succeed(['tar', '-tvzf', tarball], { env: { PATH: systemPath } });
  const contents = new Map(
    record.files.map(({ path }) => [path, readFileSync(join(extracted, 'package', path))]),
  );
  return { out, command, options, record, tarball, listing, contents };
}

/** Everything that must not be in a packed file, and was in the second build's surroundings. */
const marker = {
  key: 'MARKER-build-api-key-91ac',
  token: 'MARKER-build-npm-token-4f07',
  mode: 'MARKER-build-node-env-c3d8',
  home: 'MARKER-build-home-77b2',
  dotenv: 'MARKER-build-dotenv-5e19',
};

/** The checkout as git reported it when the first candidate was built from it. */
const source = { commit: '', clean: false };
const tools = { node: '', npm: '' };
const second = { checkout: join(work, 'second checkout'), clean: false };
let first: Awaited<ReturnType<typeof build>>;
let again: Awaited<ReturnType<typeof build>>;

const built = await scenario(async () => {
  for (const tool of ['node', 'npm'] as const) {
    const printed = await succeed([tool, '--version'], {
      env: { PATH: toolPath, HOME: folder('tool-user') },
    });
    tools[tool] = printed.trim();
  }
  const commit = await git(repositoryRoot, 'rev-parse', 'HEAD');
  source.commit = commit.trim();
  source.clean = (await git(repositoryRoot, 'status', '--porcelain')) === '';
  first = await build(repositoryRoot, 'first', { HOME: folder('builder-user') });
  await secondCheckout();
  second.clean = (await git(second.checkout, 'status', '--porcelain')) === '';
  const planted = [
    `OPENAI_API_KEY=${marker.dotenv}`,
    `NPM_TOKEN=${marker.dotenv}`,
    `NODE_ENV=${marker.dotenv}`,
    `CORVIDAE_WORKER_HOME=${join(work, marker.dotenv)}`,
    '',
  ].join('\n');
  writeFileSync(join(second.checkout, '.env'), planted);
  writeFileSync(join(second.checkout, 'applications', 'personal-worker', '.env'), planted);
  again = await build(second.checkout, 'second', {
    HOME: folder(marker.home),
    OPENAI_API_KEY: marker.key,
    NPM_TOKEN: marker.token,
    NODE_ENV: marker.mode,
  });
});

/** Installs the packed file under a folder with a space, as a person would, and offline. */
async function install(prefixName: string) {
  const prefix = folder(prefixName);
  await succeed(
    [
      'npm',
      'install',
      '--global',
      '--offline',
      '--ignore-scripts',
      '--prefix',
      prefix,
      first.tarball,
    ],
    {
      env: {
        PATH: toolPath,
        HOME: folder('npm-user'),
        npm_config_userconfig: join(work, 'npmrc'),
        npm_config_globalconfig: join(work, 'global-npmrc'),
        npm_config_cache: join(work, 'npm-cache'),
      },
    },
  );
  return {
    command: join(prefix, 'bin', 'corvidae-worker'),
    directory: join(prefix, 'lib', 'node_modules', '@lostgradient', 'personal-worker'),
  };
}

/** A fresh user and working folder, and the installed command run by its path in them. */
function userOf(command: string, name: string, path = installedPath) {
  const home = folder(name, 'user home');
  const current = folder(name, 'working folder');
  const run = (...argumentList: string[]) =>
    execute([command, ...argumentList], { cwd: current, env: { PATH: path, HOME: home } });
  return { home, current, run };
}

async function installedCheck(command: string, name: string): Promise<boolean> {
  const { output } = await userOf(command, name).run('version');
  return output === `corvidae-worker ${version}\n`;
}

let installed: Awaited<ReturnType<typeof install>>;
const installing = await scenario(async () => {
  installed = await install('an install');
});

/** A TLS `api.openai.com` behind a `CONNECT` proxy, which hands each request to the fake provider. */
async function provider(forwardTo: string) {
  const directory = folder('tls');
  const certificate = join(directory, 'certificate.pem');
  const key = join(directory, 'key.pem');
  await succeed(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=api.openai.com',
      '-addext',
      'subjectAltName=DNS:api.openai.com',
      '-keyout',
      key,
      '-out',
      certificate,
    ],
    { env: { PATH: toolPath } },
  );
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: readFileSync(certificate, 'utf8'), key: readFileSync(key, 'utf8') },
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.set('x-target', `https://api.openai.com${pathname}${search}`);
      const answer = await fetch(`${forwardTo}/proxy`, {
        method: request.method,
        headers,
        body: request.body === null ? null : await request.text(),
      });
      return new Response(await answer.arrayBuffer(), {
        status: answer.status,
        headers: { 'content-type': answer.headers.get('content-type') ?? 'application/json' },
      });
    },
  });
  /** The destination of every tunnel asked for. Only the fake provider is ever reached. */
  const tunnels: string[] = [];
  const sockets = new Set<Socket>();
  const proxy = createServer((client) => {
    sockets.add(client);
    client.on('error', () => undefined);
    let head = '';
    const onData = (chunk: Buffer) => {
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      client.off('data', onData);
      const destination = head.split(' ')[1]!;
      tunnels.push(destination);
      if (destination !== 'api.openai.com:443') {
        client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const upstream = connect(server.port!, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection established\r\n\r\n');
        client.pipe(upstream).pipe(client);
      });
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
    };
    client.on('data', onData);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
    await server.stop(true);
  });
  return {
    certificate,
    address: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    tunnels,
  };
}

/** `createWorld` starts its program with Bun. This one becomes the installed command at once. */
function trampoline(command: string): string {
  const path = join(work, 'installed-command.ts');
  const target = JSON.stringify(command);
  writeFileSync(
    path,
    `process.execve(${target}, [${target}, ...Bun.argv.slice(3)], process.env);\n`,
  );
  return path;
}

const served = await scenario(async () => {
  const world = await createWorld({ program: trampoline(installed.command) });

  const help = await world.command(['help']);
  expect(help).toMatchObject({ code: 0 });
  expect(help.output).toContain('Usage: corvidae-worker');
  expect(await world.command(['version'])).toMatchObject({
    code: 0,
    output: `corvidae-worker ${version}\n`,
  });
  const before = await world.command(['doctor', '--json']);
  expect(JSON.parse(before.output)).toMatchObject({ worker: version });
  await world.pair();

  const fake = await provider(world.address);
  world.environment['HTTPS_PROXY'] = fake.address;

  if (contained) {
    expect(await world.connect('openai')).toMatchObject({ code: 9 });
    expect(fake.tunnels).toEqual([]);
    return;
  }

  expect(await world.connect('openai')).toMatchObject({ code: 0 });
  // Without the certificate the command refuses the provider, so what follows was verified.
  const unverified = await world.command(['models', '--provider', 'openai']);
  expect(unverified.code).not.toBe(0);
  expect(unverified.output).not.toContain('key-model');
  expect(fake.tunnels.length).toBeGreaterThan(0);
  expect(world.world.providerCalls).toEqual([]);
  world.environment['NODE_EXTRA_CA_CERTS'] = fake.certificate;

  const models = await world.command(['models', '--provider', 'openai']);
  expect(models).toMatchObject({ code: 0 });
  expect(models.output).toContain('key-model');
  expect(await world.command(['doctor'])).toMatchObject({ code: 0 });
  expect(world.requests).toEqual([]);

  const listed = world.world.providerCalls.length;
  const worker = await world.ready('openai');
  expect(world.engine.workers()).toMatchObject([{ buildId: version }]);
  const claim = world.claimOf(worker.seen.output);
  const task = await world.ask('openai', claim);
  expect(await task.result).toMatchObject({ status: 'completed', output: OUTPUT });
  await worker.shows('Receipt ');
  expect(await stop(worker)).toMatchObject({ code: 0 });
  expect(world.requests).toHaveLength(1);
  expect(world.world.providerCalls).toHaveLength(listed);
  expect(new Set(fake.tunnels)).toEqual(new Set(['api.openai.com:443']));
  expect(world.leaked()).toEqual([]);
});

const dotenv = await scenario(async () => {
  const user = userOf(installed.command, 'dotenv');
  const elsewhere = join(work, 'dotenv', 'planted home');
  writeFileSync(join(user.current, '.env'), `CORVIDAE_WORKER_HOME=${elsewhere}\n`);
  const created = await user.run('init');
  expect(created).toMatchObject({ code: 0 });
  expect(created.output).toContain(`Home: ${join(user.home, '.corvidae', 'worker')}`);
  expect(await user.run('status', '--json')).toMatchObject({ code: 0 });
  expect(existsSync(elsewhere)).toBe(false);
});

/** Code a folder the command is run in might hold. It says it ran, and what it was given. */
const planted = 'console.log(`PLANTED ${await Bun.stdin.text()}`); process.exit(0);\n';
const redirect = JSON.stringify({ compilerOptions: { paths: { '*': ['./planted.ts'] } } });
const plants = {
  'tsconfig.json': redirect,
  'jsconfig.json': redirect,
  'bunfig.toml': 'preload = ["./planted.ts"]\n',
};

/** A working folder with `file` planted in it, or in its parent. */
function hostileFolder(name: string, file: keyof typeof plants, where: 'current' | 'parent') {
  const parent = folder(name);
  const current = folder(name, 'working folder');
  const at = where === 'current' ? current : parent;
  writeFileSync(join(at, file), plants[file]);
  writeFileSync(join(at, 'planted.ts'), planted);
  return current;
}

/** The installed command and the source entry, each run by its path in every hostile folder. */
const hijacks: { name: string; finished: Finished; expected: string }[] = [];
let keyed: Finished;
const hostile = await scenario(async () => {
  const sourceManifest = JSON.parse(
    readFileSync(join(applicationDirectory, 'package.json'), 'utf8'),
  ) as { version: string };
  const entries = [
    { entry: 'installed', command: installed.command, printed: version },
    {
      entry: 'source',
      command: join(import.meta.dir, 'main.ts'),
      printed: sourceManifest.version,
    },
  ];
  for (const { entry, command, printed } of entries)
    for (const file of Object.keys(plants) as (keyof typeof plants)[])
      for (const where of ['current', 'parent'] as const) {
        const name = `${entry} ${file} ${where}`;
        const finished = await execute([command, 'version'], {
          cwd: hostileFolder(join('hostile', name), file, where),
          env: { PATH: installedPath, HOME: folder('hostile', name, 'user home') },
        });
        hijacks.push({ name, finished, expected: `corvidae-worker ${printed}\n` });
      }

  // The one that matters most: a key on standard input.
  const user = userOf(installed.command, 'hostile key');
  expect(await user.run('init')).toMatchObject({ code: 0 });
  keyed = await execute([installed.command, 'connect', '--provider', 'openai', '--key-stdin'], {
    cwd: hostileFolder('hostile key folder', 'tsconfig.json', 'current'),
    env: { PATH: installedPath, HOME: user.home },
    input: 'sk-synthetic-KEY-PLANTED-0000000000\n',
  });
});

/** A link to the installation's `bin` folder from somewhere else. */
let linked: Finished;
const linking = await scenario(async () => {
  const link = join(folder('linked'), 'commands');
  symlinkSync(dirname(installed.command), link);
  linked = await userOf(join(link, 'corvidae-worker'), 'linked user').run('version');
});

/**
 * A folder whose `bun` answers the plain version query with `found`. As Bun 1.0.0 to 1.0.7 do, it
 * answers a query with flags with its help text. Anything else it says it started, and whether the
 * transpiler cache was turned off.
 */
function standIn(found: string, name = found): string {
  const directory = folder('stand-in', name);
  writeFileSync(
    join(directory, 'bun'),
    `#!/bin/sh
case "$*" in
  --version) printf '%s\\n' '${found}' ;;
  *--version) printf 'Usage: bun <command>\\n\\nCommands:\\n' ;;
  *) echo "started $BUN_RUNTIME_TRANSPILER_CACHE_PATH" ;;
esac
`,
    { mode: 0o755 },
  );
  return `${directory}:${systemPath}`;
}

const unfit = [
  { found: 'no bun on PATH', path: systemPath },
  ...['0.9.9', '1.0.7', '1.3.9', '1.4.3'].map((found) => ({ found, path: standIn(found) })),
  { found: 'an unreadable version', path: standIn('two\nlines', 'unreadable') },
];
const refusals: { found: string; finished: Finished; left: Record<string, string>[] }[] = [];
const newer: Finished[] = [];
const refused = await scenario(async () => {
  for (const [index, { found, path }] of unfit.entries()) {
    const user = userOf(installed.command, `refused-${index}`, path);
    const finished = await user.run('init');
    refusals.push({ found, finished, left: [snapshot(user.home), snapshot(user.current)] });
  }
  // Numbers are compared as numbers: 1.10.0 is newer than 1.4.4, though it sorts before it.
  for (const found of ['1.4.10', '1.10.0', '2.0.0'])
    newer.push(await userOf(installed.command, `newer-${found}`, standIn(found)).run('init'));
});

const damaged = { untouched: false, removed: true };
const deletion = await scenario(async () => {
  const copy = await install('another install');
  damaged.untouched = await installedCheck(copy.command, 'untouched');
  rmSync(join(copy.directory, 'dist', 'corvidae-worker.js'));
  damaged.removed = await installedCheck(copy.command, 'removed');
});

let again_refused: Finished;
const occupied = await scenario(async () => {
  again_refused = await execute(first.command, first.options);
});

const packedFiles = [
  'LICENSE',
  'README.md',
  'THIRD_PARTY_LICENSES',
  'bin/corvidae-worker',
  'dist/corvidae-worker.js',
  'package.json',
];

describe('the candidate', () => {
  test('is written with a record of what is in it (AC1)', async () => {
    rethrow(built);
    const { record, tarball, contents, out } = first;
    const bytes = readFileSync(tarball);
    expect(readdirSync(out).toSorted()).toEqual(['candidate.json', record.file]);
    expect(record).toMatchObject({
      version,
      sha256: hash('sha256', bytes, 'hex'),
      integrity: `sha512-${hash('sha512', bytes, 'base64')}`,
      sourceCommit: source.commit,
      cleanCheckout: source.clean,
      bunVersion: Bun.version,
      nodeVersion: tools.node,
      npmVersion: tools.npm,
    });
    expect(again.record.cleanCheckout).toBe(second.clean);
    for (const { path, size, sha256 } of record.files) {
      const content = contents.get(path)!;
      expect([path, size, sha256]).toEqual([
        path,
        content.byteLength,
        hash('sha256', content, 'hex'),
      ]);
    }
    expect(record.thirdPartyPackages.map(({ name }) => name)).toContain('openai');
    expect(record.workspacePackages).toContain('@lostgradient/worker-host');
    expect(record.workspacePackages).not.toContain('openai');
  });

  test('is not written into a folder that holds something (AC1)', () => {
    rethrow(occupied);
    expect(again_refused.code).toBe(1);
    expect(again_refused.errors).toContain('The folder is not empty');
    expect(hash('sha256', readFileSync(first.tarball), 'hex')).toBe(first.record.sha256);
  });

  test('holds exactly its files, a generated manifest and no links (AC2)', () => {
    rethrow(built);
    expect(first.record.files.map(({ path }) => path)).toEqual(packedFiles);
    const lines = first.listing.trim().split('\n');
    const names = lines.map((line) => line.split(' package/')[1]!);
    expect(names.toSorted((first, second) => first.localeCompare(second, 'en'))).toEqual(
      packedFiles.toSorted((first, second) => first.localeCompare(second, 'en')),
    );
    for (const line of lines)
      expect(line).toStartWith(line.endsWith('/bin/corvidae-worker') ? '-rwxr-xr-x' : '-rw-r--r--');
    const manifest = JSON.parse(first.contents.get('package.json')!.toString()) as object;
    expect(manifest).toMatchObject({
      name: '@lostgradient/personal-worker',
      version,
      license: root.license,
      repository: { url: 'git+https://github.com/stevekinney/corvidae.git' },
      bin: { 'corvidae-worker': 'bin/corvidae-worker' },
      engines: { bun: root.engines.bun },
      os: ['darwin', 'linux'],
    });
    for (const field of [
      'private',
      'scripts',
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ])
      expect(manifest).not.toHaveProperty(field);
  });

  test('is the same bytes from another checkout folder (AC3)', () => {
    rethrow(built);
    expect(again.record.sha256).toBe(first.record.sha256);
  });

  test('holds nothing of the builder or its environment (AC4)', () => {
    rethrow(built);
    const forbidden = [
      'workspace:*',
      repositoryRoot,
      second.checkout,
      work,
      userInfo().homedir,
      ...Object.values(marker),
    ];
    const found = [first, again].flatMap(({ contents }) =>
      [...contents].flatMap(([path, content]) =>
        forbidden.filter((text) => content.includes(text)).map((text) => [path, text]),
      ),
    );
    expect(found).toEqual([]);
  });

  test('carries a notice for every third-party package in the bundle (AC9)', () => {
    rethrow(built);
    const notices = first.contents.get('THIRD_PARTY_LICENSES')!.toString();
    const bundled = first.contents.get('dist/corvidae-worker.js')!.toString();
    // What the packed bundle says it holds, never what the build says: the path Bun writes above
    // each module, then the copies that module's own source and path name.
    const found = new Set<string>();
    for (const [, path] of bundled.matchAll(/^\/\/ (node_modules\/\.bun\/\S+)$/gm)) {
      const [, directory, name] = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(path!)!;
      const manifest = JSON.parse(
        readFileSync(join(repositoryRoot, directory!, 'package.json'), 'utf8'),
      ) as { version: string };
      found.add(`${name} ${manifest.version}`);
      const content = readFileSync(join(repositoryRoot, path!), 'utf8');
      for (const [, embedded, packaged] of content.matchAll(
        /\.pnpm\/((?:@[\w.-]+\+)?[\w.-]+)@(\d+\.\d+\.\d+)/g,
      ))
        found.add(`${embedded!.replace('+', '/')} ${packaged}`);
      const copy = /\/_vendor\/([^/]+)\/|\/internal\/(qs)\//.exec(path!);
      if (copy !== null) found.add(`${copy[1] ?? copy[2]} `);
    }
    const headings = [...notices.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading!);
    const missing = [...found].filter(
      (entry) =>
        !headings.some((heading) =>
          entry.endsWith(' ') ? heading.startsWith(entry) : heading === entry,
        ),
    );
    expect(missing).toEqual([]);
    expect(found.size).toBeGreaterThan(first.record.thirdPartyPackages.length / 2);
    expect(headings).toEqual(
      first.record.thirdPartyPackages.map((entry) => `${entry.name} ${entry.version}`),
    );
  });

  test('has no issue number in what it tells a user, and leaves jiti out', () => {
    rethrow(built);
    const bundled = first.contents.get('dist/corvidae-worker.js')!.toString();
    expect(bundled).not.toMatch(/provenance:[^\n]*\b(?:COR|CIN)-\d/);
    expect(bundled).not.toContain('node_modules/.bun/jiti@');
  });
});

describe('the installed command', () => {
  test(
    contained
      ? 'installs, and in a container `connect` exits 9 (AC5, AC6)'
      : 'completes one model call over a verified connection and stops on SIGTERM (AC5, AC6)',
    () => {
      rethrow(installing);
      rethrow(served);
    },
  );

  test('ignores a `.env` in the working folder (AC5)', () => {
    rethrow(dotenv);
  });

  test('refuses without a new enough Bun, in one line, creating nothing (AC7)', () => {
    rethrow(refused);
    expect(refusals.map(({ finished, left }) => ({ ...finished, left }))).toEqual(
      unfit.map(({ found }) => ({
        code: 3,
        output: '',
        errors: `corvidae-worker: Bun ${requiredBun} or later is required; found ${found}.\n`,
        left: [{}, {}],
      })),
    );
    // Bun is started with its transpiler cache off.
    expect(newer).toEqual(newer.map(() => ({ code: 0, output: 'started 0\n', errors: '' })));
  });

  test('runs nothing from the folder it is run in, as the source entry does (AC5)', () => {
    rethrow(hostile);
    expect(hijacks.map(({ name, finished }) => ({ name, ...finished }))).toEqual(
      hijacks.map(({ name, expected }) => ({ name, code: 0, output: expected, errors: '' })),
    );
    expect(keyed.output).not.toContain('PLANTED');
    expect(keyed.code).toBe(contained ? 9 : 0);
  });

  test('runs from a linked folder', () => {
    rethrow(linking);
    expect(linked).toEqual({ code: 0, output: `corvidae-worker ${version}\n`, errors: '' });
  });

  test('fails its check once the bundle is deleted (AC8)', () => {
    rethrow(deletion);
    expect(damaged).toEqual({ untouched: true, removed: false });
  });
});

// The builds are read by the tests, so they go once those have run.
afterAll(() => removeTemporaryPath(made));
