/**
 * Builds the named import of every component subpath of an installed release with Vite, as an
 * application writes it (`import { Button } from '@lostgradient/cinder/button'`), and fails for any
 * that lost its styles, or those of a component it draws: 0.37.1's Combobox picker had none of its
 * search field's, so Chromium drew its own clear button beside Cinder's (COR-3740).
 *
 *   bun cinder-release-subpath-styles.ts <package>   (in a directory where the release is installed)
 *
 * Vite, not Bun: its bundler follows a named import through a barrel that has no side effects and
 * drops the barrel, along with any stylesheet only the barrel imports. 210 of the 225 components of
 * 0.36.0 lost their styles that way.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { firstClass } from './cinder-release-stylesheet-class.ts';

/** What this reads of Vite's build output. Vite is installed beside the release, not in Corvidae. */
type OutputAsset = { type: 'asset'; fileName: string; source: string | Uint8Array };
type OutputChunk = {
  type: 'chunk';
  fileName: string;
  name: string;
  isEntry: boolean;
  imports: string[];
  modules: Record<string, unknown>;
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

// The execution controls' root entry re-exports a component whose stylesheet sits with it.
const isExecutionControls = process.argv[2] === 'execution-controls';

/** A component entry's own stylesheet and the name its barrel exports the component by. */
function componentOf(barrel: string): { exportName: string; stylesheet: string } | undefined {
  const source = readFileSync(barrel, 'utf8');
  const directory = dirname(barrel);
  const stylesheet = join(directory, `${basename(directory)}.css`);
  if (!existsSync(stylesheet)) {
    if (!isExecutionControls) return undefined;
    const reexport = /export \{ (\w+) \} from ["']([^"']+)["']/.exec(source);
    if (!reexport?.[1] || !reexport[2]) return undefined;
    const component = componentOf(join(directory, reexport[2]));
    return component && { exportName: reexport[1], stylesheet: component.stylesheet };
  }
  const local = /export default (\w+)|export \{ default \}/.exec(source)?.[1];
  const { exports: names } = new Bun.Transpiler({ loader: 'js' }).scan(source);
  const exportName = names.find((name) => name === local);
  return exportName === undefined ? undefined : { exportName, stylesheet };
}

/** Each component entry: what to import, and a class its own stylesheet declares. */
const components = new Map<string, { specifier: string; exportName: string; className: string }>();
for (const [entry, target] of Object.entries(exports)) {
  const library = typeof target === 'string' ? undefined : target.svelte;
  if (library === undefined || basename(library) !== 'index.js') continue;
  const component = componentOf(join(packageRoot, library));
  const className = component && firstClass(readFileSync(component.stylesheet, 'utf8'));
  if (component && className !== undefined) {
    components.set(entry.slice(2) || 'index', {
      specifier: `${packageName}${entry.slice(1)}`,
      exportName: component.exportName,
      className,
    });
  }
}
// Fewer means the packed layout changed and this check stopped looking. The execution controls
// have three entries, and each must be found.
const expected = process.argv[2] === 'cinder' ? 180 : isExecutionControls ? 3 : 1;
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
        const { specifier, exportName } = component;
        return `import { ${exportName} } from '${specifier}'; export default ${exportName};`;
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

/** `chunk` and every chunk it imports. */
function loadedWith(chunk: OutputChunk): OutputChunk[] {
  const loaded = new Set([chunk]);
  // A set yields what is added to it while it is read.
  for (const next of loaded) {
    for (const name of next.imports) {
      const imported = chunks.get(name);
      if (imported !== undefined) loaded.add(imported);
    }
  }
  return [...loaded];
}

/** The CSS a page that loads `chunk` gets. */
function stylesOf(chunk: OutputChunk): string {
  const files = new Set(
    loadedWith(chunk).flatMap((loaded) => [...(loaded.viteMetadata?.importedCss ?? [])]),
  );
  return [...files].map((file) => assets.get(file) ?? '').join('\n');
}

/** The code a page that loads `chunk` gets. */
function modulesOf(chunk: OutputChunk): string[] {
  return loadedWith(chunk).flatMap((loaded) => Object.keys(loaded.modules));
}

/** The class each stylesheet of the release declares first, by its component's directory. */
const classNames = new Map<string, string | undefined>();
function classOfDirectory(directory: string): string | undefined {
  if (!classNames.has(directory)) {
    const stylesheet = join(directory, `${basename(directory)}.css`);
    classNames.set(
      directory,
      existsSync(stylesheet) ? firstClass(readFileSync(stylesheet, 'utf8')) : undefined,
    );
  }
  return classNames.get(directory);
}

const failures: string[] = [];
let composed = 0;
for (const [subpath, { specifier, exportName, className }] of components) {
  const chunk = output.find(
    (file): file is OutputChunk => file.type === 'chunk' && file.isEntry && file.name === subpath,
  );
  if (chunk === undefined) throw new Error(`Vite built no entry for ${subpath}.`);
  const css = stylesOf(chunk);
  const wanted = new Set([className]);
  // A component drawn inside this one, such as the picker's search field, needs its own styles too.
  for (const module of modulesOf(chunk)) {
    const path = module.split('?', 1)[0] ?? module;
    if (!path.endsWith('.svelte')) continue;
    const name = classOfDirectory(dirname(path));
    if (name !== undefined) wanted.add(name);
  }
  composed += wanted.size - 1;
  for (const name of wanted) {
    if (!new RegExp(String.raw`\.${name}(?![\w-])`).test(css)) {
      failures.push(`import { ${exportName} } from '${specifier}' has no .${name}`);
    }
  }
}
// None means the bundler names its modules another way and this check stopped looking inside.
if (process.argv[2] === 'cinder' && composed === 0) {
  throw new Error('Found no component drawn inside another.');
}
if (failures.length > 0) {
  throw new Error(
    `${components.size} component subpaths of ${packageName} lost ${failures.length} stylesheets:\n${failures.join('\n')}`,
  );
}
console.log(
  `${components.size} component subpaths of ${packageName} keep their styles in Vite, and those of the ${composed} components they draw`,
);
