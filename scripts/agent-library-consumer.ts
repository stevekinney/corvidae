/**
 * What an installed-package check does in a consumer outside the repository: type-check its fixtures
 * against the installed declarations, and install the same archives with Bun.
 */
import { $ } from 'bun';
import { join } from 'node:path';

const typescriptCompiler = Bun.resolveSync('typescript/bin/tsc', import.meta.dir);

/** Type-checks and emits the given files into `out`, skipping no installed declaration. */
export async function compileConsumer(consumer: string, include: string[]): Promise<void> {
  await Bun.write(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        skipLibCheck: false,
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        lib: ['es2023', 'dom'],
        types: ['node'],
        outDir: 'out',
        rootDir: '.',
      },
      include,
    }),
  );
  await $`node ${typescriptCompiler} -p tsconfig.json`.cwd(consumer);
}

/**
 * `bun add` of packed archives and registry packages. A packed library names its packed
 * dependencies at a version no registry has, and Bun asks the registry for it even with the archive
 * beside it, unless the consumer overrides it with that archive.
 */
export async function addWithBun(consumer: string, packages: readonly string[]): Promise<void> {
  const manifestPath = join(consumer, 'package.json');
  const manifest = (await Bun.file(manifestPath).json()) as {
    overrides?: Record<string, string>;
  };
  const overrides = { ...manifest.overrides };
  for (const file of packages) {
    if (!file.endsWith('.tgz')) continue;
    const packed = await $`tar -xOzf ${file} package/package.json`.quiet().json();
    overrides[(packed as { name: string }).name] = 'file:' + file;
  }
  await Bun.write(manifestPath, JSON.stringify({ ...manifest, overrides }));
  await $`bun add --no-cache --ignore-scripts ${[...packages]}`.cwd(consumer).quiet();
}
