import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { coordinatedBuild, formatBuildLogs } from './build-artifacts-shared.ts';
import {
  CINDER_COMPONENT_SOURCE,
  DOCUMENTATION_CINDER_COMPONENTS,
  LANDING_CINDER_COMPONENTS,
} from './component-sources.ts';

/**
 * Cinder primitives rendered by the documentation chrome and its colour-token
 * panel. Their styles are bundled once for every documentation route; the
 * documented component and its example dependencies are added separately.
 */
export type PlaygroundStylesheetName = 'documentation' | 'landing';

const componentsByStylesheet: Readonly<Record<PlaygroundStylesheetName, readonly string[]>> = {
  documentation: DOCUMENTATION_CINDER_COMPONENTS,
  landing: LANDING_CINDER_COMPONENTS,
};
const stylesheetPromiseByName = new Map<PlaygroundStylesheetName, Promise<string>>();

/** Drop cached styles after a source invalidation so live reload serves fresh CSS. */
export function resetPlaygroundStylesheetBuilds(): void {
  stylesheetPromiseByName.clear();
}

/**
 * The package that holds a Cinder component's directory: core, or the family workspace it moved
 * to, which core depends on, so its specifier resolves from core's directory too.
 */
function componentPackageName(componentName: string): string {
  const packageRoot = dirname(
    dirname(dirname(CINDER_COMPONENT_SOURCE.componentDirectory(componentName))),
  );
  return (JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { name: string })
    .name;
}

/**
 * The virtual entrypoint sits in Cinder's directory and imports by package specifier: the `exports`
 * of Cinder and its family workspaces name their stylesheets, and the specifiers inside them
 * (`@lostgradient/tokens/tokens.css`) resolve through Cinder's dependencies, the way a consumer of
 * the package resolves them.
 */
function stylesheetEntry(components: readonly string[]): string {
  const imports = components
    .map(
      (componentName) =>
        `@import '${componentPackageName(componentName)}/components/${componentName}/${componentName}.css';`,
    )
    .join('\n');
  return `@import '${CINDER_COMPONENT_SOURCE.packageName}/styles/index.css';
@import '${CINDER_COMPONENT_SOURCE.packageName}/styles/json-highlight.css';
${imports}
`;
}

/** Bundle the documentation CSS graph so each page needs one shared stylesheet. */
export function buildPlaygroundStylesheet(name: PlaygroundStylesheetName): Promise<string> {
  const existing = stylesheetPromiseByName.get(name);
  if (existing !== undefined) return existing;

  const stylesheetPromise = (async () => {
    // Bun caches a virtual build by its entrypoint path. Keep that path unique
    // per stylesheet or a landing request can receive the documentation graph.
    const virtualEntrypoint = join(CINDER_COMPONENT_SOURCE.packageRoot, `.${name}-styles.css`);
    const result = await coordinatedBuild(() =>
      Bun.build({
        entrypoints: [virtualEntrypoint],
        files: { [virtualEntrypoint]: stylesheetEntry(componentsByStylesheet[name]) },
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
    stylesheetPromiseByName.delete(name);
    throw error;
  });
  stylesheetPromiseByName.set(name, stylesheetPromise);
  return stylesheetPromise;
}
