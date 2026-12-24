import { $ } from 'bun';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sveltePlugin } from '../testing/testing/src/svelte-plugin.ts';
import { sourceConditionViolations, type ExportTarget } from './cinder-release-library.ts';
import { oldestAcceptedInstalls } from './release-ranges.ts';

const [name, tarball, ...upstreamTarballs] = process.argv.slice(2);
if (
  !name ||
  !['markdown', 'cinder', 'editor', 'chat', 'execution-controls'].includes(name) ||
  !tarball
) {
  throw new Error(
    'Usage: bun scripts/verify-cinder-release.ts <package> <tarball> [upstream-tarballs...]',
  );
}
const scratch = await mkdtemp(join(tmpdir(), 'corvidae-release-consumer-'));
try {
  await Bun.write(join(scratch, 'package.json'), '{"private":true,"type":"module"}');
  const supplied = [tarball, ...upstreamTarballs].map((file) => resolve(file));
  const manifest: {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  } = await $`tar -xOzf ${resolve(tarball)} package/package.json`.json();
  if (Object.hasOwn(manifest.dependencies ?? {}, '@lostgradient/cinder')) {
    throw new Error(`${name} depends on Cinder, which can install a second copy beside it`);
  }
  // The oldest of each of our packages the tarball accepts, not the newest npm would choose.
  const floors = oldestAcceptedInstalls(manifest, supplied);
  await $`npm install --ignore-scripts --no-audit --no-fund ${[...supplied, ...floors]}`.cwd(
    scratch,
  );
  if (
    name === 'cinder' &&
    !(await Bun.file(join(scratch, 'node_modules/@lostgradient/cinder/CHANGELOG.md')).exists())
  ) {
    throw new Error('The installed Cinder package is missing its changelog');
  }
  if (name === 'cinder') {
    // The workspace pins the oldest Svelte the peer range allows, so only this check sees what the
    // newest one deprecates. A consumer that builds with strict warnings, as Velveteen does, cannot
    // use a component that warns (COR-3433).
    const cinder = join(scratch, 'node_modules/@lostgradient/cinder');
    const { peerDependencies }: { peerDependencies: { svelte: string } } = await Bun.file(
      join(cinder, 'package.json'),
    ).json();
    const oldest = join(scratch, 'oldest-svelte');
    await Bun.write(join(oldest, 'package.json'), '{"private":true,"type":"module"}');
    await $`npm install --ignore-scripts --no-audit --no-fund ${`svelte@${peerDependencies.svelte.replace('^', '')}`}`.cwd(
      oldest,
    );
    const components = [...new Bun.Glob('lib/**/*.svelte').scanSync({ cwd: cinder })];
    if (components.length === 0) throw new Error('The installed Cinder package has no components');
    const warnings: string[] = [];
    for (const directory of [oldest, scratch]) {
      const { compile, VERSION }: typeof import('svelte/compiler') = await import(
        Bun.resolveSync('svelte/compiler', directory)
      );
      for (const component of components) {
        const filename = join(cinder, component);
        const source = await Bun.file(filename).text();
        for (const generate of ['client', 'server'] as const) {
          for (const { code, start } of compile(source, { filename, generate }).warnings) {
            warnings.push(`${component}:${start?.line} ${code} (Svelte ${VERSION}, ${generate})`);
          }
        }
      }
      console.log(`Compiled ${components.length} Cinder components with Svelte ${VERSION}`);
    }
    if (warnings.length > 0) {
      throw new Error(
        `Cinder's published components raise ${warnings.length} compiler warnings:\n${warnings.join('\n')}`,
      );
    }
  }
  const consumer = join(scratch, 'verify.ts');
  await copyFile(join(import.meta.dir, 'cinder-release-consumer.ts'), consumer);
  await $`node ${consumer} ${name}`.cwd(scratch);
  if (name === 'markdown') await $`bun ${consumer} ${name}`.cwd(scratch);
  if (name === 'cinder' || name === 'editor' || name === 'chat' || name === 'execution-controls') {
    // The package root, so the whole library graph resolves, with the stylesheet export a consumer
    // adds beside it. The root graph holds the CommonJS dependencies Vite cannot pre-bundle for it.
    const entry = join(scratch, 'browser.ts');
    await Bun.write(
      entry,
      {
        cinder:
          'export * from "@lostgradient/cinder"; import "@lostgradient/cinder/styles"; import "@lostgradient/cinder/divider/styles";',
        editor: 'export * from "@lostgradient/editor";',
        chat: 'export * from "@lostgradient/chat"; import "@lostgradient/chat/styles";',
        'execution-controls':
          'export * from "@lostgradient/execution-controls"; export * from "@lostgradient/execution-controls/usage"; export * from "@lostgradient/execution-controls/workers";',
      }[name],
    );
    const installed: { exports: Record<string, ExportTarget> } = await Bun.file(
      join(scratch, 'node_modules/@lostgradient', name, 'package.json'),
    ).json();
    const sourceConditions = sourceConditionViolations(Object.entries(installed.exports));
    if (sourceConditions.length > 0) {
      throw new Error(
        `${name} exports resolve to TypeScript source:\n${sourceConditions.join('\n')}`,
      );
    }
    // The conditions a Svelte-aware bundler resolves with. The plugin is the only configuration.
    const result = await Bun.build({
      entrypoints: [entry],
      target: 'browser',
      conditions: ['browser', 'svelte'],
      metafile: true,
      plugins: [sveltePlugin({ generate: 'client', development: false })],
    });
    if (!result.success) throw new AggregateError(result.logs, `Browser build of ${name} failed`);
    if (!result.outputs.some((output) => output.path.endsWith('.css'))) {
      throw new Error(`Browser build of ${name} did not emit CSS`);
    }
    if (name === 'editor' || name === 'chat') {
      const stylesheets = await Promise.all(
        result.outputs
          .filter((output) => output.path.endsWith('.css'))
          .map((output) => output.text()),
      );
      const css = stylesheets.join('\n');
      if (!/\.cinder-chip\s*\{/.test(css)) {
        throw new Error(`Browser build of ${name} did not retain reference chip styles`);
      }
    }
    const inputs = Object.keys(result.metafile?.inputs ?? {}).filter((input) =>
      input.includes(`node_modules/@lostgradient/${name}/`),
    );
    // Every file of the package resolves from `lib`, stylesheets included: a stylesheet export that
    // named `src` would load the base CSS a second time beside the copy the root module imports.
    if (
      !inputs.some((input) => input.includes(`/${name}/lib/`)) ||
      inputs.some((input) => !input.includes(`/${name}/lib/`))
    ) {
      throw new Error(
        `Browser build of ${name} did not resolve the library output only: ${inputs
          .filter((input) => !input.includes(`/${name}/lib/`))
          .slice(0, 5)
          .join(', ')}`,
      );
    }
    const stylesheets = inputs.filter((input) => input.endsWith('/styles/index.css'));
    if (name === 'cinder' && stylesheets.length !== 1) {
      throw new Error(
        `Browser build of ${name} loaded the base stylesheet from ${stylesheets.length} files: ${stylesheets.join(', ')}`,
      );
    }
    // Pinned: a newer Vite must not change what a release is held to between two runs of one commit.
    await $`npm install --save-dev --ignore-scripts --no-audit --no-fund vite@8.3.1 @sveltejs/vite-plugin-svelte@7.3.0`.cwd(
      scratch,
    );
    const subpathStyles = join(scratch, 'subpath-styles.ts');
    await copyFile(join(import.meta.dir, 'cinder-release-subpath-styles.ts'), subpathStyles);
    await $`bun ${subpathStyles} ${name}`.cwd(scratch);
  }
  if (name === 'cinder') await $`npm audit --omit=dev --audit-level=high`.cwd(scratch);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
