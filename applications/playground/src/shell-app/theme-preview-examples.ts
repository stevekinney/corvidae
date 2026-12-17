import type { Component } from 'svelte';

import { exampleLoaders } from '../example-loaders.ts';
import { humanizeComponentName } from './humanize.ts';

/**
 * The theme builder's one source of Cinder examples: it lists the components that have examples
 * and loads one example by its `<component>/<scenario>` id. Nothing else in the builder knows
 * where examples live, so moving them into `@lostgradient/examples` changes this module alone.
 *
 * The table is `../example-loaders.ts`, which the playground's bundler plugin
 * (`example-loader-plugin.ts`) fills at build time with one lazy import per
 * `<component>/examples/<scenario>.example.svelte` it discovered: the same table the component
 * pages use. It is never a runtime glob, and an id is only ever looked up in it, so a theme, an
 * import or a preview message cannot name a file. An id the table does not hold loads nothing.
 * Each import is its own chunk, fetched when an example is first shown.
 */

type PreviewExample = Component<{ mountIdPrefix?: string }>;

export type PreviewExampleComponent = {
  /** Kebab-case component name, as in `components/<name>/`. */
  name: string;
  /** The name for people ("Line chart"). */
  label: string;
  /** Scenario names, sorted. */
  scenarios: readonly string[];
};

type ExampleModule = { default: unknown; title?: unknown };

/**
 * The loader `table` holds for `<component>/<scenario>`, read through own keys only: an id such
 * as `constructor/x` or `__proto__/y` names nothing rather than a property every object has.
 */
export function exampleLoaderIn(
  table: typeof exampleLoaders,
  id: string,
): (() => Promise<unknown>) | undefined {
  const [component, scenario, extra] = id.split('/');
  if (component === undefined || scenario === undefined || extra !== undefined) return undefined;
  if (!Object.hasOwn(table, component)) return undefined;
  const scenarios = table[component]!.scenarios;
  return Object.hasOwn(scenarios, scenario) ? scenarios[scenario] : undefined;
}

function scenarioLoader(id: string): (() => Promise<unknown>) | undefined {
  return exampleLoaderIn(exampleLoaders, id);
}

let componentsCache: readonly PreviewExampleComponent[] | undefined;

/** Every component with at least one example, in label order. */
export function previewExampleComponents(): readonly PreviewExampleComponent[] {
  componentsCache ??= Object.entries(exampleLoaders)
    .map(([name, entry]) => ({
      name,
      label: humanizeComponentName(name),
      scenarios: Object.keys(entry.scenarios).toSorted(),
    }))
    .filter((component) => component.scenarios.length > 0)
    .toSorted((first, second) => first.label.localeCompare(second.label));
  return componentsCache;
}

/** The component named, when it has examples. */
export function previewExampleComponent(name: string): PreviewExampleComponent | undefined {
  return previewExampleComponents().find((component) => component.name === name);
}

type LoadedPreviewExample = { component: PreviewExample; title: string | undefined };

/** One load per id, shared by the example that shows it and the preview waiting to reveal it. */
const loadingExamples = new Map<string, Promise<LoadedPreviewExample>>();

/** Load one example. Rejects for an id the table does not hold. */
export function loadPreviewExample(id: string): Promise<LoadedPreviewExample> {
  const known = loadingExamples.get(id);
  if (known !== undefined) return known;
  const loading = (async () => {
    const load = scenarioLoader(id);
    if (load === undefined) throw new Error(`No example is registered for ${id}.`);
    const module = (await load()) as ExampleModule;
    return {
      component: module.default as PreviewExample,
      title: typeof module.title === 'string' ? module.title : undefined,
    };
  })();
  loadingExamples.set(id, loading);
  return loading;
}
