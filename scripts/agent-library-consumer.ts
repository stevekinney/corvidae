/**
 * What an installed-package check does in a consumer outside the repository: type-check its fixtures
 * against the installed declarations, and install the same archives with Bun.
 */
import { $ } from 'bun';
import { join } from 'node:path';
import { z } from 'zod';
import { catalog } from '../package.json';

const typescriptCompiler = Bun.resolveSync('typescript/bin/tsc', import.meta.dir);

const installedManifest = z.object({
  exports: z.record(z.string().regex(/^\.(\/[^*]+)?$/), z.unknown()),
  peerDependencies: z.record(z.string(), z.string()).default({}),
});

/** An entry only Bun loads: its conditions name `bun` and nothing for any other runtime. */
const needsBun = (conditions: unknown): boolean =>
  typeof conditions === 'object' &&
  conditions !== null &&
  'bun' in conditions &&
  !('default' in conditions);

/** Bun's types compile only beside Node 25's types or newer. */
const nodeTypesForBun = '^26';

/**
 * Type-checks a consumer that imports every entry point the installed package declares, skipping no
 * installed declaration, with the package's peers installed, optional ones included. A peer only a
 * dependency declares must already be in the consumer. Entries only Bun loads are checked with
 * Bun's types; the others without them, as a Node consumer compiles them.
 */
export async function typeCheckEntryPoints(consumer: string, packageName: string): Promise<void> {
  const manifest = installedManifest.parse(
    await Bun.file(join(consumer, 'node_modules', packageName, 'package.json')).json(),
  );
  const install = async (packages: Record<string, string>) => {
    const specifiers = Object.entries(packages).map(([name, range]) => `${name}@${range}`);
    await $`npm install --ignore-scripts --no-audit --no-fund ${specifiers}`.cwd(consumer);
  };
  const check = async (file: string, entries: string[], types: string[]) => {
    // A namespace import, not a bare one: TypeScript accepts a bare import it cannot resolve.
    const imports = entries.map(
      (entry, index) =>
        `import * as entry${index} from '${packageName + entry.slice(1)}';\nvoid entry${index};`,
    );
    await Bun.write(join(consumer, file), imports.join('\n') + '\n');
    await compileConsumer(consumer, [file], types);
  };
  const entries = Object.entries(manifest.exports);
  const forBun = entries.filter(([, conditions]) => needsBun(conditions)).map(([entry]) => entry);
  const others = entries.filter(([, conditions]) => !needsBun(conditions)).map(([entry]) => entry);

  // A peer already there stays: an unpublished release of one cannot be asked of the registry.
  const missingPeers: Record<string, string> = {};
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    const installed = Bun.file(join(consumer, 'node_modules', name, 'package.json'));
    if (!(await installed.exists())) missingPeers[name] = range;
  }
  await install({ ...missingPeers, '@types/node': catalog['@types/node'] });
  await check('entry-points.ts', others, ['node']);
  if (forBun.length === 0) return;
  await install({ '@types/node': nodeTypesForBun, '@types/bun': catalog['@types/bun'] });
  await check('bun-entry-points.ts', forBun, ['node', 'bun']);
}

/** Type-checks and emits the given files into `out`, skipping no installed declaration. */
export async function compileConsumer(
  consumer: string,
  include: string[],
  types: string[] = ['node'],
): Promise<void> {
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
        types,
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
