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
 */
export async function emitDeclarationsForPackages(
  packageRoots: readonly string[],
  processes: number = Math.min(4, availableParallelism()),
): Promise<void> {
  const shares = Array.from(
    { length: Math.max(1, Math.min(processes, packageRoots.length)) },
    () => new Array<string>(),
  );
  // Round-robin, so each share holds a mix of large and small packages.
  for (const [index, packageRoot] of packageRoots.entries()) {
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

if (import.meta.main) {
  const packageRoots = process.argv.slice(2);
  shareFiles = packageRoots.length > 1;
  for (const packageRoot of packageRoots.length > 0 ? packageRoots : [process.cwd()]) {
    await emitDeclarations(resolve(packageRoot));
  }
}
