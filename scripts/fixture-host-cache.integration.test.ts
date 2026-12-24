import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { TOKENS_GENERATED_OUTPUTS } from '../components/tokens/scripts/tokens/generated-outputs.ts';
import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

const cacheKeys = await outcomeOf(async () => {
  const root = mkdtempSync(join(tmpdir(), 'fixture-host-cache-'));
  const repository = resolve(import.meta.dirname, '..');
  try {
    const write = (path: string, content: string) => {
      const destination = join(root, path);
      mkdirSync(resolve(destination, '..'), { recursive: true });
      writeFileSync(destination, content);
    };
    const configuration = await Bun.file(join(repository, 'turbo.json')).json();
    const inputs = configuration.tasks['@lostgradient/examples#fixtures:compile'].inputs;
    write(
      'package.json',
      JSON.stringify({
        name: 'fixture-cache',
        private: true,
        packageManager: `bun@${Bun.version}`,
        workspaces: ['components/*', 'packages/*'],
      }),
    );
    write('turbo.json', JSON.stringify({ tasks: { 'fixtures:compile': { inputs } } }));
    // As in the repository. Without it `$TURBO_DEFAULT$` lists saved pictures itself, and on Linux
    // the exclusions written from the root don't reach that list.
    write('.gitignore', 'test-results/\n');
    write(
      'components/examples/package.json',
      JSON.stringify({
        name: '@lostgradient/examples',
        scripts: { 'fixtures:compile': 'bun -e 1' },
      }),
    );
    write('components/tokens/package.json', JSON.stringify({ name: '@lostgradient/tokens' }));
    write('components/tokens/src/authored.ts', 'export const value = 1;\n');
    write(
      'packages/backchannel-svelte/package.json',
      JSON.stringify({ name: '@lostgradient/backchannel-svelte' }),
    );
    write('packages/backchannel-svelte/src/authored.ts', 'export const value = 1;\n');
    write('packages/backchannel-svelte/tests/fixture/Browser.svelte', '<p>Original</p>\n');
    for (const command of [
      ['git', 'init', '--quiet'],
      ['bun', 'install', '--offline'],
    ]) {
      const result = await runWithHangGuard(command, { cwd: root });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
    }
    mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
    symlinkSync(
      realpathSync(join(repository, 'node_modules/turbo')),
      join(root, 'node_modules/turbo'),
    );
    symlinkSync('../turbo/bin/turbo', join(root, 'node_modules/.bin/turbo'));
    const hash = async () => {
      const result = await runWithHangGuard(
        ['bunx', '--no-install', 'turbo', 'run', 'fixtures:compile', '--dry=json'],
        { cwd: root, env: { ...process.env, TURBO_TOKEN: '', TURBO_TEAM: '' } },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const run = JSON.parse(result.stdout.toString()) as {
        tasks: { taskId: string; hash: string }[];
      };
      return run.tasks.find(({ taskId }) => taskId === '@lostgradient/examples#fixtures:compile')
        ?.hash;
    };
    const before = await hash();
    expect(before).toBeDefined();
    for (const path of TOKENS_GENERATED_OUTPUTS) write(`components/tokens/${path}`, 'generated');
    for (const path of [
      '.turbo/turbo-types.log',
      '.types/index.d.ts',
      'browser/.playwright/owned-slugs.json',
      'browser/test-results/last.json',
    ])
      write(`packages/backchannel-svelte/${path}`, 'generated');
    // `reviewPicturePath` saves here during a package's browser suite, one level below the package's
    // own `browser/`. In the key, it made the suite that ran next miss the cache it had just written.
    write(
      'components/examples/browser/fixture-support/test-results/fixture-screenshots/chat/picture.png',
      'generated',
    );
    expect(await hash()).toBe(before);
    write('components/tokens/src/authored.ts', 'export const value = 2;\n');
    expect(await hash()).not.toBe(before);
    write('components/tokens/src/authored.ts', 'export const value = 1;\n');
    expect(await hash()).toBe(before);
    write('packages/backchannel-svelte/src/authored.ts', 'export const value = 2;\n');
    expect(await hash()).not.toBe(before);
    write('packages/backchannel-svelte/src/authored.ts', 'export const value = 1;\n');
    expect(await hash()).toBe(before);
    write('packages/backchannel-svelte/tests/fixture/Browser.svelte', '<p>Changed</p>\n');
    expect(await hash()).not.toBe(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fixture host keys ignore generated outputs but follow authored token inputs', () =>
  rethrow(cacheKeys));
