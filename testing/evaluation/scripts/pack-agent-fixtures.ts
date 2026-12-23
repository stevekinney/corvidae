import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { runWithHangGuard } from '@lostgradient/testing';

import { openReleaseRange } from '../../../scripts/release-ranges.ts';

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    'armorer-version': { type: 'string' },
    outdir: { type: 'string' },
  },
});
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const version = values.version;
const armorer = values['armorer-version'];
if (
  version === undefined ||
  !exactVersion.test(version) ||
  armorer === undefined ||
  !exactVersion.test(armorer) ||
  values.outdir === undefined
) {
  throw new Error(
    'Set --version, --armorer-version and --outdir to pack the deterministic fixtures.',
  );
}

const repository = resolve(import.meta.dir, '../../..');
const workspace = resolve(import.meta.dir, '..');
const output = resolve(values.outdir);
const stage = await mkdtemp(join(tmpdir(), 'corvidae-agent-fixtures-'));

try {
  const source = join(workspace, 'src/fixtures/agent-scenarios.ts');
  const scriptedSource = join(repository, 'packages/operative/src/test');
  const entries = [
    ['scenarios', source, 'agentScenarioFixtures, matchesAgentScenario'],
    ['scripted-generate', join(scriptedSource, 'scripted-generate.ts'), 'createScriptedGenerate'],
    ['scripted-tool', join(scriptedSource, 'scripted-tool.ts'), 'createScriptedTool'],
  ] as const;
  const entrypoints = await Promise.all(
    entries.map(async ([name, path, exports]) => {
      const entry = join(stage, `${name}.ts`);
      await Bun.write(entry, `export { ${exports} } from ${JSON.stringify(path)};\n`);
      return entry;
    }),
  );
  const bundleDirectory = join(stage, 'dist');
  const bundle = await Bun.build({
    entrypoints,
    outdir: bundleDirectory,
    format: 'esm',
    target: 'node',
    splitting: true,
    external: ['armorer', 'zod'],
  });
  if (!bundle.success || bundle.logs.length > 0) {
    throw new Error(bundle.logs.map((entry) => entry.message).join('\n'));
  }
  const tsc = await runWithHangGuard(
    [
      process.execPath,
      join(repository, 'node_modules/typescript/bin/tsc'),
      '--ignoreConfig',
      '--declaration',
      '--emitDeclarationOnly',
      '--strict',
      '--module',
      'NodeNext',
      '--target',
      'ES2022',
      '--types',
      'node',
      '--outDir',
      bundleDirectory,
      source,
    ],
    { cwd: repository },
  );
  if (!tsc.success) {
    throw new Error(
      `Could not emit the agent scenario declarations.\n${tsc.stdout.toString()}\n${tsc.stderr.toString()}`,
    );
  }

  const exports = Object.fromEntries(
    entries.map(([name]) => [
      `./${name}`,
      {
        types: `./dist/${name}.d.ts`,
        default: `./dist/${name}.js`,
      },
    ]),
  );
  const packageName = '@lostgradient/agent-fixtures';
  const catalog = (await Bun.file(join(repository, 'package.json')).json()) as {
    catalog: { zod: string };
  };
  await Bun.write(
    join(stage, 'package.json'),
    JSON.stringify(
      {
        name: packageName,
        version,
        type: 'module',
        license: 'MIT',
        repository: {
          type: 'git',
          url: 'git+https://github.com/stevekinney/corvidae.git',
          directory: 'testing/evaluation',
        },
        engines: { node: '>=22.3' },
        files: ['dist'],
        exports,
        dependencies: { armorer: openReleaseRange(armorer), zod: catalog.catalog.zod },
      },
      null,
      2,
    ) + '\n',
  );
  await rename(
    join(bundleDirectory, 'agent-scenarios.d.ts'),
    join(bundleDirectory, 'scenarios.d.ts'),
  );
  for (const name of ['scripted-generate', 'scripted-tool']) {
    await copyFile(
      join(import.meta.dir, 'agent-fixture-release', `${name}.d.ts`),
      join(bundleDirectory, `${name}.d.ts`),
    );
  }
  await copyFile(
    join(import.meta.dir, 'agent-fixture-release/README.md'),
    join(stage, 'README.md'),
  );
  await copyFile(join(repository, 'LICENSE'), join(stage, 'LICENSE'));
  const filename = `lostgradient-agent-fixtures-${version}.tgz`;
  const archive = join(stage, filename);
  const pack = await runWithHangGuard(
    [process.execPath, 'pm', 'pack', '--quiet', '--ignore-scripts', '--filename', filename],
    { cwd: stage },
  );
  if (!pack.success) {
    throw new Error(
      `Could not pack the agent fixtures.\n${pack.stdout.toString()}\n${pack.stderr.toString()}`,
    );
  }
  await mkdir(output, { recursive: true });
  const path = join(output, filename);
  await copyFile(archive, path, constants.COPYFILE_EXCL);
  const bytes = await Bun.file(path).arrayBuffer();
  const integrity = 'sha512-' + new Bun.CryptoHasher('sha512').update(bytes).digest('base64');
  console.log(JSON.stringify([{ name: packageName, version, filename, integrity }]));
} finally {
  await rm(stage, { recursive: true, force: true });
}
