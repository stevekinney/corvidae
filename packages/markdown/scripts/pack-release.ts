import { $ } from 'bun';
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import repositoryManifest from '../../../package.json';
import publishedSurfaces from '../../../scripts/published-exports.json';
import sourceManifest from '../package.json';

const repositoryRoot = resolve(import.meta.dir, '../../..');
const workspaceDirectory = 'packages/markdown';
const workspaceRoot = join(repositoryRoot, workspaceDirectory);
const publishedSurface = publishedSurfaces.packages['@lostgradient/markdown'];
const workerSource = 'rendering/render-worker.ts';
const { values } = parseArgs({
  options: { outdir: { type: 'string' }, version: { type: 'string' } },
});

if (
  !values.outdir ||
  !values.version ||
  !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?$/i.test(values.version)
) {
  throw new Error(
    'Usage: bun packages/markdown/scripts/pack-release.ts --version <semver without build metadata> --outdir <directory>',
  );
}
const outputDirectory = resolve(values.outdir);
const version = values.version;

type PublishedExport = string | { types: string; import: string; default: string };
const exports = Object.fromEntries<PublishedExport>(
  Object.entries(publishedSurface.exports).map(([specifier, entry]) => {
    if (typeof entry === 'string') return [specifier, entry];
    return [specifier, { types: entry.types, import: entry.import, default: entry.default }];
  }),
);
const dependencyVersions = new Map(Object.entries(repositoryManifest.catalog));
const bundledMathPlugins = ['remark-math', 'rehype-katex'] as const;
// These imports remain external in the release and must resolve from the
// Markdown workspace before we publish a package that depends on them.
import.meta.resolve('katex');
import.meta.resolve('hast-util-from-html-isomorphic');
// remarkjs/remark-math, LICENSE: remark-math@6.0.0 commit
// d5d0660b150810a535bbb07eac6cc96a4510aa24 and rehype-katex@7.0.1 commit
// 88a9497e1ede93b958237c85edbf5651faeca7af contain this identical license.
const sharedMathLicensePackages = new Set(['remark-math@6.0.0', 'rehype-katex@7.0.1']);
const dependencies = Object.fromEntries(
  Object.entries(sourceManifest.dependencies)
    .filter(([name]) => !bundledMathPlugins.some((plugin) => plugin === name))
    .map(([name, specifier]) => {
      const dependencyVersion = dependencyVersions.get(name);
      if (specifier !== 'catalog:' || !dependencyVersion) {
        throw new Error(`Expected a catalog version for Markdown dependency ${name}`);
      }
      return [name, dependencyVersion];
    }),
);

const scratch = await mkdtemp(join(tmpdir(), 'corvidae-markdown-release-'));
try {
  const staging = join(scratch, 'package');
  const distribution = join(staging, 'dist');
  const compilerConfiguration = join(scratch, 'tsconfig.json');
  const sourceEntries = Object.values(publishedSurface.exports)
    .filter((entry) => typeof entry !== 'string')
    .map((entry) => join(workspaceRoot, entry.bun));

  await Bun.write(
    compilerConfiguration,
    JSON.stringify({
      extends: join(repositoryRoot, 'configuration/typescript/library.json'),
      compilerOptions: {
        noEmit: false,
        declaration: true,
        rootDir: join(workspaceRoot, 'src'),
        outDir: distribution,
        types: [],
        rewriteRelativeImportExtensions: true,
      },
      files: [...sourceEntries, join(workspaceRoot, 'src', workerSource)],
    }),
  );
  await $`${join(repositoryRoot, 'node_modules/.bin/tsc')} -p ${compilerConfiguration}`;

  const mathPluginBuilds = await Promise.all(
    bundledMathPlugins.map(async (plugin) => {
      const result = await Bun.build({
        entrypoints: [Bun.resolveSync(plugin, workspaceRoot)],
        outdir: join(distribution, 'math-plugins'),
        naming: `${plugin}.js`,
        target: 'browser',
        format: 'esm',
        external: ['katex', 'hast-util-from-html-isomorphic'],
        metafile: true,
      });
      if (!result.success) throw new AggregateError(result.logs, `Failed to bundle ${plugin}`);
      return result;
    }),
  );
  const workerBuild = await Bun.build({
    entrypoints: [join(workspaceRoot, 'src', workerSource)],
    outdir: join(distribution, 'rendering'),
    target: 'browser',
    conditions: ['worker'],
    format: 'esm',
    splitting: true,
    external: ['katex'],
    metafile: true,
  });
  if (!workerBuild.success) throw new AggregateError(workerBuild.logs, 'Failed to bundle worker');
  const builds = [...mathPluginBuilds, workerBuild];
  if (builds.some((result) => !result.metafile)) {
    throw new Error('Expected math plugin build metadata');
  }

  const packageRoots = new Set<string>();
  for (const build of builds) {
    for (const input of Object.keys(build.metafile!.inputs)) {
      if (resolve(repositoryRoot, input).startsWith(`${workspaceRoot}/src/`)) continue;
      let directory = dirname(resolve(repositoryRoot, input));
      while (!(await Bun.file(join(directory, 'package.json')).exists())) {
        const parent = dirname(directory);
        if (parent === directory) throw new Error(`No package manifest for bundled input ${input}`);
        directory = parent;
      }
      packageRoots.add(await realpath(directory));
    }
  }
  const notices: { name: string; version: string; content: string }[] = [];
  for (const directory of packageRoots) {
    const manifest = (await Bun.file(join(directory, 'package.json')).json()) as {
      name: string;
      version: string;
    };
    const entries = await readdir(directory);
    const files = entries
      .filter((name) => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(name))
      .toSorted();
    const hasLicense = files.some((name) => /^(licen[cs]e|copying)(\..*)?$/i.test(name));
    const sharedMathLicense = sharedMathLicensePackages.has(`${manifest.name}@${manifest.version}`);
    if (!hasLicense && !sharedMathLicense) {
      throw new Error(
        `No license file for bundled dependency ${manifest.name}@${manifest.version}`,
      );
    }
    const content = await Promise.all(
      files.map(async (name) => `${name}\n${await Bun.file(join(directory, name)).text()}`),
    );
    if (!hasLicense && sharedMathLicense) {
      content.unshift(
        `LICENSE\n${await Bun.file(join(import.meta.dir, 'remark-math-license.txt')).text()}`,
      );
    }
    notices.push({ name: manifest.name, version: manifest.version, content: content.join('\n\n') });
  }
  notices.sort((left, right) =>
    `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`, 'en'),
  );
  await Bun.write(
    join(distribution, 'THIRD-PARTY-NOTICES.txt'),
    notices
      .map(
        ({ name, version: dependencyVersion, content }) =>
          `${name}@${dependencyVersion}\n\n${content}`,
      )
      .join('\n\n'),
  );

  for (const [path, replacements] of [
    [
      'rendering/render-parser.js',
      bundledMathPlugins.map(
        (plugin) => [`import('${plugin}')`, `import('../math-plugins/${plugin}.js')`] as const,
      ),
    ],
    [
      'templates/placeholder-source-scanner.js',
      [["from 'remark-math'", "from '../math-plugins/remark-math.js'"]],
    ],
  ] as const) {
    const file = Bun.file(join(distribution, path));
    let source = await file.text();
    for (const [original, replacement] of replacements) {
      if (source.split(original).length !== 2) {
        throw new Error(`Expected one ${original} in ${path}`);
      }
      source = source.replace(original, replacement);
    }
    await Bun.write(file, source);
  }

  const renderer = Bun.file(join(distribution, 'rendering/render-async.js'));
  const rendererSource = await renderer.text();
  const sourceWorkerUrl = "new URL('./render-worker.ts', import.meta.url)";
  if (rendererSource.split(sourceWorkerUrl).length !== 2) {
    throw new Error('Expected one source worker URL in the emitted Markdown renderer');
  }
  await Bun.write(
    renderer,
    rendererSource.replace(sourceWorkerUrl, "new URL('./render-worker.js', import.meta.url)"),
  );

  await Promise.all([
    copyFile(join(repositoryRoot, 'LICENSE'), join(staging, 'LICENSE')),
    copyFile(join(workspaceRoot, 'README.public.md'), join(staging, 'README.md')),
    Bun.write(
      join(staging, 'package.json'),
      JSON.stringify({
        name: sourceManifest.name,
        version,
        type: sourceManifest.type,
        license: repositoryManifest.license,
        repository: {
          type: 'git',
          url: 'git+https://github.com/stevekinney/corvidae.git',
          directory: workspaceDirectory,
        },
        files: ['dist'],
        exports,
        dependencies,
        sideEffects: ['**/render-worker.js'],
        publishConfig: { access: 'public' },
      }),
    ),
  ]);
  const exportedPaths = Object.values(exports).flatMap((entry) =>
    typeof entry === 'string' ? [entry] : Object.values(entry),
  );
  for (const path of [...new Set(exportedPaths), './dist/rendering/render-worker.js']) {
    if (!(await Bun.file(join(staging, path)).exists())) {
      throw new Error(`Missing Markdown release file ${path}`);
    }
  }

  await mkdir(outputDirectory, { recursive: true });
  await $`npm pack --ignore-scripts --json --pack-destination ${outputDirectory}`.cwd(staging);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
