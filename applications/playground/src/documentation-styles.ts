import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { coordinatedBuild, formatBuildLogs } from './build-artifacts-shared.ts';
import {
  CINDER_COMPONENT_SOURCE,
  cinderStylesheetsOf,
  DOCUMENTATION_CINDER_COMPONENTS,
  LANDING_CINDER_COMPONENTS,
  themeBuilderStylesheets,
} from './component-sources.ts';
import { generatedFilesPlugin, liveGeneratedFiles } from './manifest-cache.ts';

export const playgroundStylesheetNames = [
  'documentation',
  'landing',
  'theme-builder',
  'theme-preview',
] as const;
export type PlaygroundStylesheetName = (typeof playgroundStylesheetNames)[number];

const componentStylesheets = {
  documentation: () => cinderStylesheetsOf(DOCUMENTATION_CINDER_COMPONENTS),
  landing: () => cinderStylesheetsOf(LANDING_CINDER_COMPONENTS),
  'theme-builder': themeBuilderStylesheets,
};
const stylesheetPromiseByName = new Map<PlaygroundStylesheetName, Promise<string>>();

/** Drop cached styles after a source invalidation so live reload serves fresh CSS. */
export function resetPlaygroundStylesheetBuilds(name?: PlaygroundStylesheetName): void {
  if (name === undefined) stylesheetPromiseByName.clear();
  else stylesheetPromiseByName.delete(name);
}

/**
 * The package that holds a Cinder stylesheet: core, or the family workspace its component moved
 * to, which core depends on, so its specifier resolves from core's directory too.
 */
function stylesheetPackageName(stylesheet: string): string {
  const file = CINDER_COMPONENT_SOURCE.componentFile(stylesheet);
  if (file === null) throw new Error(`[playground] ${stylesheet} is not a Cinder stylesheet`);
  const packageRoot = file.slice(0, -`/src/components/${stylesheet}`.length);
  return (JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { name: string })
    .name;
}

/** The foundation partials Cinder's `components.css` imports, in its order. */
function sharedPartials(): string[] {
  const css = readFileSync(
    join(CINDER_COMPONENT_SOURCE.packageRoot, 'src/styles/components.css'),
    'utf8',
  );
  return [...css.matchAll(/^@import '(@lostgradient\/foundation\/components\/_[^']+)';$/gmu)].map(
    (match) => match[1]!,
  );
}

/**
 * The virtual entrypoint sits in Cinder's directory and imports by package specifier: the `exports`
 * of Cinder and its family workspaces name their stylesheets, and the specifiers inside them
 * (`@lostgradient/tokens/tokens.css`) resolve through Cinder's dependencies, the way a consumer of
 * the package resolves them.
 */
function stylesheetEntry(stylesheets: readonly string[]): string {
  // Every page links one of these stylesheets, so it holds the shared partials that components
  // import for themselves in an application, and no page has to work out which ones it needs.
  const partials = sharedPartials()
    .map((specifier) => `@import '${specifier}';`)
    .join('\n');
  const imports = stylesheets
    .map((path) => `@import '${stylesheetPackageName(path)}/components/${path}';`)
    .join('\n');
  return `@import '${CINDER_COMPONENT_SOURCE.packageName}/styles/index.css';
@import '${CINDER_COMPONENT_SOURCE.packageName}/styles/json-highlight.css';
${partials}
${imports}
`;
}

/** Bundle the documentation CSS graph so each page needs one shared stylesheet. */
export function buildPlaygroundStylesheet(
  name: PlaygroundStylesheetName,
  stagedFiles?: ReadonlyMap<string, string>,
): Promise<string> {
  const existing = stagedFiles === undefined ? stylesheetPromiseByName.get(name) : undefined;
  if (existing !== undefined) return existing;

  const stylesheetPromise = (async () => {
    // Bun caches a virtual build by its entrypoint path. Keep that path unique
    // per stylesheet or a landing request can receive the documentation graph.
    const virtualEntrypoint = join(CINDER_COMPONENT_SOURCE.packageRoot, `.${name}-styles.css`);
    const entrypoint =
      name === 'theme-preview'
        ? join(CINDER_COMPONENT_SOURCE.packageRoot, 'src/styles/all.css')
        : virtualEntrypoint;
    const result = await coordinatedBuild(() =>
      Bun.build({
        entrypoints: [entrypoint],
        ...(name === 'theme-preview'
          ? {}
          : { files: { [virtualEntrypoint]: stylesheetEntry(componentStylesheets[name]()) } }),
        plugins: [generatedFilesPlugin(stagedFiles ?? liveGeneratedFiles)],
        minify: true,
        // `target: 'browser'` makes Bun lower CSS for legacy browsers, and it expands every `:is()`
        // selector into `:-webkit-any()`, `:-moz-any()` and `:is()` copies. Table's generated stack
        // rules are made of `:is()` selectors, so that lowering tripled a 164 KB source into 298 KB
        // and put more than half of every documentation page's CSS into one sheet. The `bun` target
        // bundles `@import`s and minifies without lowering, which matches how the same component
        // sheets are served raw as per-page sidecars.
        target: 'bun',
      }),
    );
    if (!result.success) {
      throw new Error(
        `[playground] ${name} stylesheet build failed:\n${formatBuildLogs(result.logs)}`,
      );
    }
    const stylesheet = result.outputs.find((output) => output.path.endsWith('.css'));
    if (stylesheet === undefined) {
      throw new Error('[playground] documentation stylesheet build produced no CSS output');
    }
    return await stylesheet.text();
  })().catch((error: unknown) => {
    if (stagedFiles === undefined && stylesheetPromiseByName.get(name) === stylesheetPromise)
      stylesheetPromiseByName.delete(name);
    throw error;
  });
  if (stagedFiles === undefined) stylesheetPromiseByName.set(name, stylesheetPromise);
  return stylesheetPromise;
}

/** Build shared sheets against candidate token bytes before publishing them. */
export async function stagePlaygroundStylesheets(
  files: ReadonlyMap<string, string>,
): Promise<() => void> {
  const names = playgroundStylesheetNames;
  const styles = await Promise.all(names.map((name) => buildPlaygroundStylesheet(name, files)));
  return () => {
    stylesheetPromiseByName.clear();
    for (const [index, name] of names.entries())
      stylesheetPromiseByName.set(name, Promise.resolve(styles[index]!));
  };
}
