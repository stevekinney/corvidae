import { expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { preparePlaygroundMetadata } from '../testing/testing/src/browser/playground-metadata.ts';
import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

async function checkIsolatedRepository(remoteUrl: string, commands: string[]): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'playground-metadata-'));
  try {
    const terminal = join(root, 'packages/terminal');
    const playground = join(root, 'packages/playground');
    mkdirSync(terminal, { recursive: true });
    mkdirSync(playground, { recursive: true });
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'metadata-fixture',
        private: true,
        packageManager: `bun@${Bun.version}`,
        workspaces: ['packages/*'],
      }),
    );
    // Exercise the actual task edge. The MCP server imports each package's generated
    // manifest, so even a typecheck run by itself must prepare those dependencies.
    const { tasks } = await Bun.file(resolve(import.meta.dirname, '../turbo.json')).json();
    const { scripts } = await Bun.file(
      resolve(import.meta.dirname, '../applications/playground/package.json'),
    ).json();
    const launcher = 'testing/testing/src/browser/playground-metadata.ts';
    mkdirSync(join(root, 'testing/testing/src/browser'), { recursive: true });
    // A standalone launcher must start without loading the parent workspace’s test configuration.
    copyFileSync(resolve(import.meta.dirname, '..', launcher), join(root, launcher));
    const typecheck = tasks['@lostgradient/playground#typecheck'] ?? tasks.typecheck;
    writeFileSync(
      join(root, 'turbo.json'),
      JSON.stringify({
        tasks: {
          transit: tasks.transit,
          types: tasks.types,
          '@lostgradient/playground#typecheck': typecheck,
          '@lostgradient/playground#dev': tasks['@lostgradient/playground#dev'],
          '@lostgradient/playground#prepare:metadata':
            tasks['@lostgradient/playground#prepare:metadata'],
          metadata: {
            dependsOn: ['^metadata'],
            inputs: ['package.json', 'generate.ts'],
            outputs: ['.metadata/**'],
          },
        },
      }),
    );
    writeFileSync(
      join(terminal, 'package.json'),
      JSON.stringify({
        name: '@lostgradient/terminal',
        scripts: { metadata: 'bun generate.ts' },
      }),
    );
    writeFileSync(
      join(playground, 'package.json'),
      JSON.stringify({
        name: '@lostgradient/playground',
        scripts: {
          typecheck: 'bun scripts/verify-manifest.ts',
          dev: scripts.dev.replace(
            'bun --watch src/playground-server.ts',
            'bun scripts/verify-manifest.ts',
          ),
          'prepare:metadata': scripts['prepare:metadata'],
        },
        dependencies: { '@lostgradient/terminal': 'workspace:*' },
      }),
    );
    writeFileSync(
      join(terminal, 'generate.ts'),
      "import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs'; mkdirSync('.metadata', { recursive: true }); writeFileSync('.metadata/components.json', '{}'); appendFileSync('../../runs', 'run\\n');\n",
    );
    mkdirSync(join(playground, 'src'), { recursive: true });
    mkdirSync(join(playground, 'scripts'), { recursive: true });
    const verifyMetadata =
      "import { existsSync } from 'node:fs'; if (!existsSync('../terminal/.metadata/components.json')) throw new Error('metadata missing'); console.log('metadata ready');\n";
    writeFileSync(join(playground, 'scripts/verify-manifest.ts'), verifyMetadata);
    writeFileSync(join(playground, 'src/playground-server.ts'), verifyMetadata);
    writeFileSync(join(playground, 'scripts/static-export.ts'), verifyMetadata);
    writeFileSync(join(playground, 'scripts/static-playground-server.ts'), verifyMetadata);
    const installed = await runWithHangGuard(['bun', 'install', '--offline'], { cwd: root });
    expect(installed.exitCode, installed.stderr.toString()).toBe(0);
    // Reuse this checkout's installed Turbo, including its platform binary, without a network install.
    mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
    symlinkSync(
      realpathSync(resolve(import.meta.dirname, '../node_modules/turbo')),
      join(root, 'node_modules/turbo'),
    );
    symlinkSync('../turbo/bin/turbo', join(root, 'node_modules/.bin/turbo'));
    const manifest = join(terminal, '.metadata/components.json');
    const environment = {
      ...process.env,
      // The CI job's limit of one task is for the outer run. Turbo refuses a persistent task under it.
      TURBO_CONCURRENCY: undefined,
      TURBO_API: remoteUrl,
      TURBO_TOKEN: 'fixture-cache-token',
      TURBO_TEAM: 'team_fixture',
      TURBO_CACHE: 'local:rw',
      TURBO_CACHE_DIR: join(root, '.turbo/cache'),
    };
    expect(existsSync(manifest)).toBe(false);
    for (const command of [
      'bun run dev',
      '../../node_modules/.bin/turbo run dev --filter=@lostgradient/playground',
      '../../node_modules/.bin/turbo run typecheck --filter=@lostgradient/playground',
      ...commands,
    ]) {
      const launched = await runWithHangGuard(['sh', '-c', command], {
        cwd: playground,
        env: environment,
        outputIsProgress: true,
      });
      expect(launched.exitCode, launched.stderr.toString()).toBe(0);
      expect(launched.stdout.toString()).toContain('metadata ready');
      expect(existsSync(manifest)).toBe(true);
      rmSync(join(terminal, '.metadata'), { recursive: true });
    }
    const standalonePreparation = await runWithHangGuard(
      [
        '../../node_modules/.bin/turbo',
        'run',
        'prepare:metadata',
        '--filter=@lostgradient/playground',
      ],
      { cwd: playground, env: environment, outputIsProgress: true },
    );
    expect(standalonePreparation.exitCode, standalonePreparation.stderr.toString()).toBe(0);
    expect(existsSync(manifest)).toBe(true);
    rmSync(join(terminal, '.metadata'), { recursive: true });
    await preparePlaygroundMetadata(root, environment);
    expect(existsSync(manifest)).toBe(true);
    rmSync(join(terminal, '.metadata'), { recursive: true });
    await preparePlaygroundMetadata(root, environment);
    expect(existsSync(manifest)).toBe(true);
    // The standalone benchmark must also recover dependencies outside Cinder before
    // starting the server. Exercise its real launcher without starting a browser.
    rmSync(join(terminal, '.metadata'), { recursive: true });
    writeFileSync(
      join(playground, 'src/playground-server.ts'),
      verifyMetadata +
        "Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response('ready') });\n",
    );
    const benchmark = await runWithHangGuard(
      [
        process.execPath,
        '-e',
        "const { startPlayground } = await import('./scripts/benchmarks/theme-builder-input-to-render.bench.ts'); const server = await startPlayground(process.argv[1]); await server.stop();",
        playground,
      ],
      {
        cwd: resolve(import.meta.dirname, '../applications/playground'),
        env: environment,
        outputIsProgress: true,
      },
    );
    expect(benchmark.exitCode, benchmark.stderr.toString()).toBe(0);
    expect(existsSync(manifest)).toBe(true);
    expect(readFileSync(join(root, 'runs'), 'utf8')).toBe('run\n');

    // A failed dependency must stop even a previously prepared app before its dev command runs.
    // Nested Turbo may close its log stream before forwarding the failing process's stderr.
    // Record both commands in the fixture so even a dev process that immediately exits is visible.
    writeFileSync(
      join(terminal, 'generate.ts'),
      "import { appendFileSync } from 'node:fs'; appendFileSync('../../runs', 'expected metadata failure\\n'); throw Error('expected metadata failure');",
    );
    writeFileSync(
      join(playground, 'scripts/verify-manifest.ts'),
      "import { appendFileSync } from 'node:fs'; appendFileSync('../../runs', 'dev started\\n');\n" +
        verifyMetadata,
    );
    for (const command of [
      ['bun', 'run', 'dev'],
      ['../../node_modules/.bin/turbo', 'run', 'dev', '--filter=@lostgradient/playground'],
    ]) {
      const failed = await runWithHangGuard(command, {
        cwd: playground,
        env: environment,
        outputIsProgress: true,
      });
      expect(failed.exitCode).not.toBe(0);
      const log = failed.stdout.toString() + failed.stderr.toString();
      expect(readFileSync(join(root, 'runs'), 'utf8'), log).not.toContain('dev started');
      expect(log).not.toContain('metadata ready');
    }
    expect(readFileSync(join(root, 'runs'), 'utf8')).toBe(
      'run\nexpected metadata failure\nexpected metadata failure\n',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const coldAndRepeated = await outcomeOf(async () => {
  const configuration = await runWithHangGuard(
    [
      process.execPath,
      '-e',
      "const { default: config } = await import('./playwright.config.ts'); console.log(JSON.stringify(config.webServer))",
    ],
    {
      cwd: resolve(import.meta.dirname, '../applications/playground'),
      env: { ...process.env, PLAYGROUND_BROWSER_STATIC: '1', PLAYGROUND_BROWSER_REUSE: '1' },
    },
  );
  expect(configuration.exitCode, configuration.stderr.toString()).toBe(0);
  const servers = JSON.parse(configuration.stdout.toString()) as {
    command: string;
    reuseExistingServer: boolean;
  }[];
  expect(servers).toHaveLength(2);
  expect(servers.every((server) => server.reuseExistingServer)).toBe(true);
  const commands = servers.map((server) => server.command);
  const remoteRequests: string[] = [];
  const remote = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (!path.endsWith('/events')) remoteRequests.push(path);
      return new Response(null, { status: 404 });
    },
  });
  try {
    await checkIsolatedRepository(remote.url.origin, commands);
    await checkIsolatedRepository(remote.url.origin, commands);
    expect(remoteRequests).toEqual([]);
  } finally {
    await remote.stop(true);
  }
});

test('prepares cold Playground dependency metadata and restores it from cache on reentry', () =>
  rethrow(coldAndRepeated));
