import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative as relativeBetween } from 'node:path';

import { CINDER_COMPONENT_SOURCE, componentSourceById } from './component-sources.ts';
import {
  buildPlaygroundStylesheet,
  type PlaygroundStylesheetName,
} from './documentation-styles.ts';
import { notFound } from './http-responses.ts';
import { liveGeneratedFiles } from './manifest-cache.ts';
import { allowedSourceRoots, isInsideRoots, resolveSafePath } from './traversal-guard.ts';

const COMPONENTS_ROOT = CINDER_COMPONENT_SOURCE.packageRoot; // components/core/

/**
 * The `src` directories the `/styles/` and `/components/` URLs are served from: Cinder's and each
 * `components/*` workspace it depends on. A stylesheet is served from the package that owns it, so
 * `/styles/tokens.css` comes from the tokens workspace and `/styles/index.css` from Cinder.
 */
const SOURCE_ROOTS = allowedSourceRoots(COMPONENTS_ROOT);

/** The file `relativePath` names under `<root>/<directory>`, from the first workspace that has it. */
function findOwnedFile(directory: 'styles' | 'components', relativePath: string): string | null {
  for (const root of SOURCE_ROOTS) {
    const candidate = resolveSafePath(join(root, directory), relativePath);
    if (candidate !== null && existsSync(candidate) && isInsideRoots(SOURCE_ROOTS, candidate)) {
      return candidate;
    }
  }
  return null;
}

const PACKAGE_STYLE_IMPORT = /(@import\s+)(['"])(@[a-z0-9-]+\/[^'"]+\.css)\2/gu;

/** The URL a served stylesheet is reached at, or null when no source root serves it. */
function servedUrlFor(file: string): string | null {
  for (const root of SOURCE_ROOTS) {
    for (const directory of ['styles', 'components'] as const) {
      const inside = relativeBetween(join(root, directory), file);
      if (inside !== '' && !inside.startsWith('..')) return `/${directory}/${inside}`;
    }
  }
  return null;
}

const CINDER_COMPONENT_STYLE_IMPORT =
  /(['"])@lostgradient\/cinder\/([a-z0-9][a-z0-9-]*)\/styles\1/gu;

/**
 * Rewrite each package specifier in a served stylesheet to the playground URL of the file it names,
 * for every served stylesheet: the `/styles/` and `/components/` trees and the
 * `/package-components/` extracts. `@lostgradient/cinder/<name>/styles` (no workspace `exports`
 * entry names it) becomes the component's `/components/` route. Any other
 * `@import '<package>/<file>.css'` resolves the way Bun resolves it from the stylesheet's own
 * directory (the workspaces are linked in isolation, so only a stylesheet's own dependencies
 * resolve) to the owning package's file. A specifier that resolves outside the source roots, or
 * not at all, is left as written and 404s in the browser.
 */
export function rewritePackageComponentStyleImports(css: string, stylesheet: string): string {
  return css
    .replace(
      CINDER_COMPONENT_STYLE_IMPORT,
      (_match, quote: string, componentName: string) =>
        `${quote}/components/${componentName}/${componentName}.css${quote}`,
    )
    .replace(PACKAGE_STYLE_IMPORT, (match, prefix: string, quote: string, specifier: string) => {
      let resolved: string;
      try {
        resolved = realpathSync(Bun.resolveSync(specifier, dirname(stylesheet)));
      } catch {
        return match;
      }
      const url = isInsideRoots(SOURCE_ROOTS, resolved) ? servedUrlFor(resolved) : null;
      return url === null ? match : `${prefix}${quote}${url}${quote}`;
    });
}

/** Where the entry stylesheet is served: beside the files its relative `@import`s name. */
const STYLES_ENTRY_PATH = '/styles/index.css';

/**
 * GET /styles.css → 307 to /styles/index.css
 *
 * The entry stylesheet imports `./tokens.css`, `./foundation.css`, and
 * `./components/*.css`, which a browser resolves against the stylesheet's own
 * URL. Served at `/styles.css`, that base is `/`, so every import landed on a
 * path the server does not expose (`/tokens.css`) and 404ed. A redirect makes
 * the final URL `/styles/index.css`, where the imports resolve into the
 * `/styles/*` tree below. Temporary (307), not permanent, so a browser never
 * caches the alias.
 */
export function handleStylesEntryRoute(): Response {
  return new Response(null, { status: 307, headers: { Location: STYLES_ENTRY_PATH } });
}

/**
 * GET /styles/<path>.css → <package>/src/styles/<path>.css, from the package that owns it
 *
 * The component-library's index.css imports `@lostgradient/tokens/tokens.css` (rewritten here to
 * `/styles/tokens.css`) and `./foundation.css`, which the browser resolves relative to the served
 * URL — so we need to serve the full styles/ tree, not just the entry file. `relative` is the
 * path after `/styles/`.
 */
export async function handleStylesRoute(relative: string): Promise<Response> {
  // Require an actual .css filename. Without this, `GET /styles/` resolves
  // to the styles directory itself, and Bun.file(dir).text() throws a 500.
  if (relative === '' || !relative.endsWith('.css')) return notFound();
  const cssPath = findOwnedFile('styles', relative);
  if (cssPath === null) return notFound(`${relative} not found`);

  const css = rewritePackageComponentStyleImports(
    liveGeneratedFiles.get(cssPath) ?? (await Bun.file(cssPath).text()),
    cssPath,
  );
  return new Response(css, { headers: { 'Content-Type': 'text/css' } });
}

/** GET /playground-styles/:name.css → one bundled, route-scoped stylesheet. */
export async function handlePlaygroundStylesRoute(
  name: PlaygroundStylesheetName,
): Promise<Response> {
  return new Response(await buildPlaygroundStylesheet(name), {
    headers: { 'Content-Type': 'text/css' },
  });
}

/**
 * GET /components/<path>.css → components/<family>/src/components/<path>.css
 *
 * After the per-directory layout migration, each component owns its CSS at
 * `src/components/<name>/<name>.css`. The styles aggregator at
 * `src/styles/components.css` imports those via `@import '../components/<name>/<name>.css'`,
 * which the browser resolves relative to the served URL — landing on
 * `/components/<name>/<name>.css`. Serve them from disk here so the
 * resolved relative paths actually reach the right file.
 */
export async function handleComponentsStyleRoute(relative: string): Promise<Response> {
  const cssPath = findOwnedFile('components', relative);
  if (cssPath === null) return notFound(`${relative} not found`);
  const css = rewritePackageComponentStyleImports(await Bun.file(cssPath).text(), cssPath);
  return new Response(css, { headers: { 'Content-Type': 'text/css' } });
}

/**
 * GET /package-components/:source/<path>.css → extracted package component CSS.
 *
 * The source id comes from component-sources.ts; preserving the component
 * directory shape keeps relative CSS imports working for future packages.
 */
export async function handlePackageComponentStyleRoute(
  sourceId: string,
  relative: string,
): Promise<Response> {
  const componentSource = componentSourceById(sourceId);
  if (componentSource === undefined) return notFound();

  const cssPath = componentSource.componentFile(relative);
  if (cssPath === null) return notFound();
  const cssFile = Bun.file(cssPath);
  if (!(await cssFile.exists())) return notFound(`${relative} not found`);
  return new Response(rewritePackageComponentStyleImports(await cssFile.text(), cssPath), {
    headers: { 'Content-Type': 'text/css' },
  });
}
