/**
 * Packs the libraries the ChatGPT sign-in release needs through the release packer, as
 * `cinder-npm-release.yml` does, and reads each packed manifest. Packing `operative` fails when the
 * packer leaves a private workspace import (such as Backchannel's semantic events) uninlined, and
 * `chatgpt-sign-in` and `codex-app-server` fail without their `types` script. Workerd's pack reads
 * its declaration-only `.types` output and publishes both its host and in-isolate declarations.
 *
 * Tarballs are written under the repository's ignored `tmp/`. The packs are the behavior under
 * test, so they run once at module scope, off Bun's per-test clock; the tests assert on the results.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { isInternalPackage } from './release-ranges.ts';

const repositoryRoot = join(import.meta.dir, '..');
const version = '0.0.0-local.0';
const parent = join(repositoryRoot, 'tmp');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, 'agent-library-pack-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));

const forbiddenDependencies = [
  '@lostgradient/testing',
  '@lostgradient/workerd-testing',
  '@lostgradient/typescript',
];

const packs = [
  { library: 'chatgpt-sign-in', tarball: `lostgradient-chatgpt-sign-in-${version}.tgz`, flags: [] },
  {
    library: 'codex-app-server',
    tarball: `lostgradient-codex-app-server-${version}.tgz`,
    flags: [],
  },
  {
    library: 'workerd-testing',
    tarball: `lostgradient-workerd-testing-${version}.tgz`,
    flags: [],
  },
  {
    library: 'operative',
    tarball: `lostgradient-operative-${version}.tgz`,
    flags: [
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
      '--weft-version',
      '0.30.1',
    ],
  },
  {
    library: 'operative-openai',
    tarball: `lostgradient-operative-openai-${version}.tgz`,
    flags: [
      '--operative-version',
      version,
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
    ],
  },
  {
    library: 'operative-gemini',
    tarball: `lostgradient-operative-gemini-${version}.tgz`,
    flags: [
      '--operative-version',
      version,
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
    ],
  },
  {
    library: 'operative-codex',
    tarball: `lostgradient-operative-codex-${version}.tgz`,
    flags: [
      '--operative-version',
      version,
      '--armorer-version',
      version,
      '--conversationalist-version',
      version,
      '--codex-app-server-version',
      version,
      '--model-connections-version',
      version,
    ],
  },
  {
    library: 'worker-host',
    tarball: `lostgradient-worker-host-${version}.tgz`,
    flags: [
      '--backchannel-version',
      version,
      '--model-connections-version',
      version,
      '--storage-version',
      version,
      '--weft-version',
      '0.32.0',
    ],
  },
  {
    library: 'model-connections',
    tarball: `lostgradient-model-connections-${version}.tgz`,
    flags: [],
  },
];

async function run(
  command: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = spawnWithHangGuard(command, {
    cwd: repositoryRoot,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const results = [];
for (const { library, tarball, flags } of packs) {
  const pack = await run([
    'bun',
    'scripts/pack-agent-library-release.ts',
    '--package',
    library,
    '--version',
    version,
    '--outdir',
    output,
    ...flags,
  ]);
  const manifest =
    pack.exitCode === 0
      ? await run(['tar', '-xOzf', join(output, tarball), 'package/package.json'])
      : undefined;
  const declarations =
    pack.exitCode === 0 && library === 'workerd-testing'
      ? await run([
          'tar',
          '-xOzf',
          join(output, tarball),
          'package/dist/index.d.ts',
          'package/dist/runtime.d.ts',
        ])
      : undefined;
  results.push({ library, pack, manifest, declarations });
}

for (const { library, pack, manifest, declarations } of results) {
  test(`packs ${library} with no workspace, catalog or private testing dependency`, () => {
    expect(pack.exitCode, pack.stderr).toBe(0);
    const text = manifest?.stdout ?? '';
    expect(text).not.toMatch(/"(workspace|catalog):/u);
    const parsed = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(parsed[field] ?? {})) {
        expect(forbiddenDependencies, `${field}.${name}`).not.toContain(name);
      }
    }
    // An exact dependency on one of our packages installs a second copy beside any other version.
    for (const [name, range] of Object.entries(parsed['dependencies'] ?? {})) {
      if (isInternalPackage(name)) expect(range, `dependencies.${name}`).toStartWith('>=');
    }
    if (library === 'operative-gemini') {
      // Its connection replaces a method of one exact SDK release.
      expect(parsed['dependencies']?.['@google/genai']).toMatch(/^\d/);
    }
    if (library === 'worker-host') {
      expect(parsed).toHaveProperty(
        ['peerDependenciesMeta', '@lostgradient/weft', 'optional'],
        true,
      );
      // The host's eligibility port is carried as types, without the packages that implement it.
      expect(parsed['dependencies']).not.toContainAnyKeys([
        '@lostgradient/host-eligibility',
        '@lostgradient/chatgpt-sign-in',
      ]);
    }
    if (library === 'workerd-testing') {
      expect(declarations?.exitCode, declarations?.stderr).toBe(0);
      expect(declarations?.stdout).toContain('withWorker');
      expect(declarations?.stdout).toContain('runInDurableObject');
    }
  });
}
