/**
 * Builds the named import of every component subpath of an installed release with Vite, as an
 * application writes it (`import { Button } from '@lostgradient/cinder/button'`), and fails for any
 * that lost its styles.
 *
 *   bun cinder-release-subpath-styles.ts <package>   (in a directory where the release is installed)
 *
 * Vite, not Bun: its bundler follows a named import through a barrel that has no side effects and
 * drops the barrel, along with any stylesheet only the barrel imports. 210 of the 225 components of
 * 0.36.0 lost their styles that way.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** What this reads of Vite's build output. Vite is installed beside the release, not in Corvidae. */
type OutputAsset = { type: 'asset'; fileName: string; source: string | Uint8Array };
type OutputChunk = {
  type: 'chunk';
  fileName: string;
  name: string;
  isEntry: boolean;
  imports: string[];
  viteMetadata?: { importedCss: Set<string> };
};
type BuildResult = { output: (OutputAsset | OutputChunk)[] };

const [viteSpecifier, pluginSpecifier] = ['vite', '@sveltejs/vite-plugin-svelte'];
const { build }: { build: (options: object) => Promise<BuildResult | BuildResult[]> } =
  await import(viteSpecifier);
const { svelte }: { svelte: (options: object) => object } = await import(pluginSpecifier);

const packageName = `@lostgradient/${process.argv[2]}`;
const packageRoot = join(process.cwd(), 'node_modules', packageName);
const { exports }: { exports: Record<string, string | { svelte?: string }> } = JSON.parse(
  readFileSync(join(packageRoot, 'package.json'), 'utf8'),
);

/** The class a component stylesheet's first rule names, which its built CSS must still hold. */
function firstClass(stylesheet: string): string | undefined {
  const rules = readFileSync(stylesheet, 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
  return /\.(cinder-[\w-]+)/.exec(rules.slice(rules.indexOf('@layer cinder.components {')))?.[1];
}

/** Each component subpath: the name to import, and a class its own stylesheet declares. */
const components = new Map<string, { exportName: string; className: string }>();
for (const [entry, target] of Object.entries(exports)) {
  const library = typeof target === 'string' ? undefined : target.svelte;
  if (library === undefined || basename(library) !== 'index.js') continue;
  const barrel = join(packageRoot, library);
  const directory = dirname(barrel);
  const stylesheet = join(directory, `${basename(directory)}.css`);
  if (!existsSync(stylesheet)) continue;
  const source = readFileSync(barrel, 'utf8');
  const local = /export default (\w+)|export \{ default \}/.exec(source)?.[1];
  const { exports: names } = new Bun.Transpiler({ loader: 'js' }).scan(source);
  const exportName = names.find((name) => name === local);
  const className = firstClass(stylesheet);
  if (exportName !== undefined && className !== undefined) {
    components.set(entry.slice(2), { exportName, className });
  }
}
// Fewer means the packed layout changed and this check stopped looking.
const expected = process.argv[2] === 'cinder' ? 180 : 1;
if (components.size < expected) {
  throw new Error(`Found ${components.size} component subpaths of ${packageName} with styles.`);
}

const PREFIX = 'subpath:';
const result = await build({
  configFile: false,
  logLevel: 'error',
  plugins: [
    svelte({ configFile: false }),
    {
      name: 'subpath-entries',
      enforce: 'pre',
      resolveId: (id: string) =>
        id.startsWith(PREFIX) ? join(process.cwd(), `${id}.js`) : undefined,
      load(id: string) {
        const subpath = basename(id, '.js').startsWith(PREFIX)
          ? basename(id, '.js').slice(PREFIX.length)
          : undefined;
        const component = subpath === undefined ? undefined : components.get(subpath);
        if (component === undefined) return undefined;
        const { exportName } = component;
        return `import { ${exportName} } from '${packageName}/${subpath}'; export default ${exportName};`;
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    cssMinify: false,
    rollupOptions: {
      input: Object.fromEntries([...components.keys()].map((name) => [name, `${PREFIX}${name}`])),
      preserveEntrySignatures: 'strict',
    },
  },
});
const output = [result].flat().flatMap((built) => built.output);
const assets = new Map(
  output.flatMap((file) =>
    file.type === 'asset'
      ? [
          [
            file.fileName,
            typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source),
          ] as const,
        ]
      : [],
  ),
);
const chunks = new Map(
  output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file] as const] : [])),
);

/** The CSS a page that loads `chunk` gets: its own and that of every chunk it imports. */
function stylesOf(chunk: OutputChunk): string {
  const pending = [chunk];
  const seen = new Set(pending);
  const files = new Set<string>();
  for (const next of pending) {
    for (const file of next.viteMetadata?.importedCss ?? []) files.add(file);
    for (const name of next.imports) {
      const imported = chunks.get(name);
      if (imported === undefined || seen.has(imported)) continue;
      seen.add(imported);
      pending.push(imported);
    }
  }
  return [...files].map((file) => assets.get(file) ?? '').join('\n');
}

const failures: string[] = [];
for (const [subpath, { exportName, className }] of components) {
  const chunk = output.find(
    (file): file is OutputChunk => file.type === 'chunk' && file.isEntry && file.name === subpath,
  );
  if (chunk === undefined) throw new Error(`Vite built no entry for ${subpath}.`);
  const css = stylesOf(chunk);
  if (!new RegExp(String.raw`\.${className}(?![\w-])`).test(css)) {
    failures.push(`import { ${exportName} } from '${packageName}/${subpath}' has no .${className}`);
  }
}
if (failures.length > 0) {
  throw new Error(
    `${failures.length} of ${components.size} component subpaths lost their styles:\n${failures.join('\n')}`,
  );
}
console.log(`${components.size} component subpaths of ${packageName} keep their styles in Vite`);
