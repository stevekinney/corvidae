import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Cinder core's root, `components/core`. */
const CORE = join(import.meta.dir, '../../../../components/core');

/**
 * Cinder's `src` directories: core's, then each family workspace's, a `workspace:` dependency of
 * core beside it that holds components (COR-2087). A family's component keeps the
 * `src/components/<name>` path it had in core, so a test that reads a component's file by path
 * finds it wherever it lives.
 */
function cinderSourceRoots(): string[] {
  const manifest = JSON.parse(readFileSync(join(CORE, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const families = Object.entries(manifest.dependencies ?? {})
    .filter(([name, range]) => range.startsWith('workspace:') && name.startsWith('@lostgradient/'))
    .map(([name]) => name.slice('@lostgradient/'.length))
    .filter((name) => name !== 'foundation' && name !== 'tokens')
    .map((name) => join(dirname(CORE), name, 'src'))
    .filter((source) => existsSync(join(source, 'components')))
    .toSorted();
  return [join(CORE, 'src'), ...families];
}

/**
 * A path below Cinder's `src` directory (`components/card/card.css`): core's when it holds the
 * path (or none does), else the family workspace's that does.
 */
export function cinderSource(...segments: string[]): string {
  const [core, ...families] = cinderSourceRoots();
  const inCore = join(core as string, ...segments);
  if (segments.length === 0 || existsSync(inCore)) return inCore;
  for (const family of families) {
    const path = join(family, ...segments);
    if (existsSync(path)) return path;
  }
  return inCore;
}

/**
 * The file `relativePath` names from the module at `base` (an `import.meta.url`), the way
 * `new URL(relativePath, base)` does, except that a path below a Cinder `src` directory that this
 * workspace does not hold resolves to the Cinder workspace that does (`../color-swatch-picker/…`).
 */
export function cinderPath(relativePath: string, base: string): string {
  const path = fileURLToPath(new URL(relativePath, base));
  if (existsSync(path)) return path;
  for (const source of cinderSourceRoots()) {
    const below = relative(source, path);
    if (!below.startsWith('..') && !isAbsolute(below)) return cinderSource(...below.split(sep));
  }
  // A path below another workspace's `src` (the examples workspace, which mounts every family's
  // components under the same `src/components/<name>` layout) names Cinder's file of that path.
  const elsewhere = /[\\/]components[\\/][^\\/]+[\\/]src[\\/](.+)$/.exec(path);
  if (elsewhere !== null) {
    const found = cinderSource(...(elsewhere[1] as string).split(/[\\/]/));
    if (existsSync(found)) return found;
  }
  return path;
}

/** Each Cinder `src` directory's path below it that exists, for a test that scans all of them. */
export function cinderSourceDirectories(...segments: string[]): string[] {
  return cinderSourceRoots()
    .map((root) => join(root, ...segments))
    .filter((path) => existsSync(path));
}

/**
 * Where `css` imports the stylesheet of component `name`, or -1. A component in core is imported
 * by a relative path (`../form-field/form-field.css`, `../components/form-field/form-field.css`)
 * and one in a family workspace by package
 * (`@lostgradient/form-field/components/form-field/form-field.css`); each is the same import.
 */
export function componentStylesheetImportIndex(css: string, name: string): number {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  return new RegExp(`@import '[^']*/${escaped}/${escaped}\\.css'`).exec(css)?.index ?? -1;
}
