/**
 * COR-3538: the release verification type-checks the installed package, so a library whose
 * declarations name a member its installed dependency lacks is refused, though it runs. The fixture
 * stands in for `conversationalist` and passes every other check the verification makes of it. Both
 * runs install from packed archives and happen once at module scope, off Bun's per-test clock.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { releaseEntries } from './agent-library-release-entries.ts';

const repositoryRoot = join(import.meta.dir, '..');
const version = '0.0.0-local.0';
const directory = await mkdtemp(join(tmpdir(), 'corvidae-release-types-'));
afterAll(() => rm(directory, { recursive: true, force: true }));

async function run(command: string[], cwd: string): Promise<{ exitCode: number; output: string }> {
  const child = spawnWithHangGuard(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout as ReadableStream).text(),
    new Response(child.stderr as ReadableStream).text(),
    child.exited,
  ]);
  return { exitCode, output: stdout + stderr };
}

/** Writes a package and packs it, returning the archive. */
async function pack(folder: string, files: Record<string, string>): Promise<string> {
  const root = join(directory, folder);
  for (const [file, content] of Object.entries(files)) await Bun.write(join(root, file), content);
  const packed = await run(['npm', 'pack', '--json', '--pack-destination', root], root);
  if (packed.exitCode !== 0) throw new Error(packed.output);
  const manifest = JSON.parse(files['package.json'] ?? '') as { name: string };
  return join(root, `${manifest.name}-${version}.tgz`);
}

const armorer = await pack('armorer', {
  'package.json': JSON.stringify({
    name: 'armorer',
    version,
    type: 'module',
    exports: { './protocol': { types: './protocol.d.ts', default: './protocol.js' } },
  }),
  'protocol.js': 'export const materializeToolResult = () => {};\n',
  'protocol.d.ts':
    'export declare const materializeToolResult: () => void;\nexport interface Usage { total: number }\n',
});

/** Verifies a `conversationalist` whose `./schemas` declarations read `member` of Armorer's type. */
async function verify(member: string) {
  const exports = Object.fromEntries(
    Object.keys(releaseEntries.conversationalist).map((entry) => {
      const types = entry === './schemas' ? './schemas.d.ts' : './index.d.ts';
      return [entry, { types, default: './index.js' }];
    }),
  );
  const tarball = await pack(`conversationalist-${member}`, {
    'package.json': JSON.stringify({
      name: 'conversationalist',
      version,
      type: 'module',
      exports,
      dependencies: { armorer: version },
    }),
    'index.js': "export { materializeToolResult } from 'armorer/protocol';\n",
    'index.d.ts': "export { materializeToolResult } from 'armorer/protocol';\n",
    'schemas.d.ts': `import type { Usage } from 'armorer/protocol';\nexport declare const count: Usage['${member}'];\n`,
  });
  return run(
    ['bun', 'scripts/verify-agent-library-release.ts', 'conversationalist', tarball, armorer],
    repositoryRoot,
  );
}

const present = await verify('total');
const absent = await verify('unstated');

test('passes a library whose declarations compile against what it installs', () => {
  expect(present).toMatchObject({ exitCode: 0 });
});

test('refuses one whose declarations name a member its installed dependency lacks', () => {
  expect(absent.output).toContain("schemas.d.ts(2,35): error TS2339: Property 'unstated'");
  expect(absent.exitCode).not.toBe(0);
});
