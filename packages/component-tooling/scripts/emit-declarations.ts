import { readFileSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

/**
 * Shares each file the compiler parses between the programs this process emits. Every package's
 * program reads the same library declarations, `node_modules` declarations and sibling workspace
 * sources, and parsing them again for each of two hundred packages is most of the emit's cost.
 * A source file is immutable text here, so one parse serves every program; the declarations this
 * emit writes (`.types`) are never shared, since a package may read what another just wrote.
 *
 * `svelte2tsx` reads `createCompilerHost` from the CommonJS `typescript` module at each call, and
 * that property is a read-only getter, so the module's cache entry is replaced by a proxy before
 * `svelte2tsx` first loads it.
 */
function shareParsedFiles(): void {
  const typescriptPath = require.resolve('typescript');
  const ts = require('typescript') as typeof import('typescript');
  const createCompilerHost = ts.createCompilerHost;
  const parsed = new Map<string, import('typescript').SourceFile>();
  const shared = (
    options: import('typescript').CompilerOptions,
    setParentNodes?: boolean,
  ): import('typescript').CompilerHost => {
    const host = createCompilerHost(options, setParentNodes);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreate) => {
      if (fileName.includes('/.types/')) {
        return getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate);
      }
      const key = `${fileName}\0${JSON.stringify(languageVersionOrOptions)}`;
      let file = parsed.get(key);
      if (file === undefined) {
        file = getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate);
        if (file !== undefined) parsed.set(key, file);
      }
      return file;
    };
    return host;
  };
  const entry = require.cache[typescriptPath];
  if (entry === undefined) throw new Error('typescript is not in the module cache.');
  entry.exports = new Proxy(ts, {
    get: (target, property) =>
      property === 'createCompilerHost' ? shared : Reflect.get(target, property),
  });
}

let shareFiles = false;

/** The CommonJS build of `svelte2tsx`, loaded once, after any file sharing is set up. */
function loadEmitDts(): typeof import('svelte2tsx').emitDts {
  if (shareFiles) shareParsedFiles();
  return (require('svelte2tsx') as typeof import('svelte2tsx')).emitDts;
}

let emitDts: typeof import('svelte2tsx').emitDts | undefined;

/**
 * Emits the `.d.ts` files of the Svelte package in the current working directory into
 * `.types/src`, mirroring `src`, so a consumer's `exports` `types` condition can point at
 * declarations while the `svelte` condition keeps reading source. Cinder owns this entry point
 * because it declares `svelte2tsx`; chat, editor, and terminal run it from their own directory.
 * It type-checks production source with `tsconfig.browser.json`, which excludes tests.
 *
 * A declaration that imports a JSON module keeps that import, and `emitDts` writes no JSON, so the
 * JSON files under `src` are copied next to the declarations;
 * otherwise the import resolves to nothing and a consumer reads the module as `any`.
 */
export async function emitDeclarations(packageRoot: string): Promise<void> {
  const typesDirectory = resolve(packageRoot, '.types');
  await rm(typesDirectory, { force: true, recursive: true });
  emitDts ??= loadEmitDts();
  await emitDts({
    libRoot: resolve(packageRoot, 'src'),
    declarationDir: join(typesDirectory, 'src'),
    svelteShimsPath: require.resolve('svelte2tsx/svelte-shims-v4.d.ts'),
    tsconfig: resolve(packageRoot, 'tsconfig.browser.json'),
  });
  const jsonFiles = [...new Bun.Glob('src/**/*.json').scanSync({ cwd: packageRoot })];
  for (const file of jsonFiles) {
    const target = join(typesDirectory, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(resolve(packageRoot, file), target);
  }
}

/**
 * Emits the declarations of many packages with a few processes, not one per package: each process
 * loads TypeScript and `svelte2tsx` once, parses each shared file once, and emits its share of the
 * packages in turn. A release of Cinder emits every vendored workspace's declarations, and a
 * process each costs more than the release's whole deadline once the split gives it two hundred
 * packages.
 *
 * A package's declarations resolve each package it depends on through that package's own
 * `.types`, so a package is emitted only after every package it depends on is complete: the
 * packages go in levels of the dependency graph (what `turbo run types` orders by `^types`), the
 * processes of a level emit packages none of which reads another's output, and the next level
 * starts when they all exit. No process reads a `.types` another is still writing, on a cold tree
 * or a warm one.
 */
export async function emitDeclarationsForPackages(
  packageRoots: readonly string[],
  processes: number = Math.min(4, availableParallelism()),
): Promise<void> {
  for (const level of dependencyLevels(packageRoots)) {
    const shares = Array.from(
      { length: Math.max(1, Math.min(processes, level.length)) },
      () => new Array<string>(),
    );
    // Round-robin, so each share holds a mix of large and small packages.
    for (const [index, packageRoot] of level.entries()) {
      shares[index % shares.length]?.push(packageRoot);
    }
    const failures: string[] = [];
    await Promise.all(
      shares.map(async (share) => {
        if (share.length === 0) return;
        const child = Bun.spawn([process.execPath, import.meta.path, ...share], {
          stdout: 'inherit',
          stderr: 'inherit',
        });
        const code = await child.exited;
        if (code !== 0)
          failures.push(`${share.length} package(s) starting at ${share[0]}: exit ${code}`);
      }),
    );
    if (failures.length > 0) throw new Error(`Declaration emit failed: ${failures.join('; ')}`);
  }
}

/**
 * The packages grouped by depth in the graph of the dependencies they declare among themselves:
 * level 0 depends on none of the others, level n on a package of level n - 1 at most. A package
 * that depends on one of the set through a cycle is placed as if the edge back were absent.
 */
export function dependencyLevels(packageRoots: readonly string[]): string[][] {
  const packages = packageRoots.map((packageRoot) => {
    const manifest = JSON.parse(
      readFileSync(join(resolve(packageRoot), 'package.json'), 'utf8'),
    ) as Record<string, Record<string, string> | string | undefined>;
    const declared = ['dependencies', 'peerDependencies', 'optionalDependencies'].flatMap((field) =>
      Object.keys((manifest[field] as Record<string, string> | undefined) ?? {}),
    );
    return { root: packageRoot, name: manifest['name'] as string, declared };
  });
  const byName = new Map(packages.map((entry) => [entry.name, entry]));
  const levels = new Map<string, number>();
  const levelOf = (name: string, path: ReadonlySet<string>): number => {
    const known = levels.get(name);
    if (known !== undefined) return known;
    const entry = byName.get(name);
    if (entry === undefined || path.has(name)) return -1;
    const next = new Set(path).add(name);
    const below = entry.declared
      .filter((dependency) => byName.has(dependency))
      .map((dependency) => levelOf(dependency, next));
    const level = Math.max(-1, ...below) + 1;
    levels.set(name, level);
    return level;
  };
  const grouped: string[][] = [];
  for (const entry of packages) {
    const level = levelOf(entry.name, new Set());
    (grouped[level] ??= []).push(entry.root);
  }
  return grouped.filter((group) => group.length > 0);
}

if (import.meta.main) {
  const packageRoots = process.argv.slice(2);
  shareFiles = packageRoots.length > 1;
  for (const packageRoot of packageRoots.length > 0 ? packageRoots : [process.cwd()]) {
    await emitDeclarations(resolve(packageRoot));
    // A release emits hundreds of packages this way, which is minutes of silence to a hang guard
    // that reads output as progress.
    if (packageRoots.length > 0) process.stderr.write(`declarations: ${packageRoot}\n`);
  }
}
