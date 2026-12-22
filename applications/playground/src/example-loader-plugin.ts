import { dirname, join } from 'node:path';

import { componentMatrix } from './component-matrix-axes.ts';

import { pathToFileURL } from 'node:url';
import { componentExportNameFor, examplePath } from './component-sources.ts';
import {
  discoverComponentDefinitions,
  discoverExamplesForDefinition,
  type DiscoveredComponent,
} from './discover.ts';
import {
  exampleFacadeSource,
  exampleImports,
  registerExampleFacade,
  type DevelopmentFacades,
  type ExampleFacade,
} from './example-facades.ts';
import { EXAMPLE_UPDATE_DIRECTORY, PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';
import { humanizeComponentName } from './shell-app/humanize.ts';

export async function exampleLoaderPlugin(
  options: {
    definitions?: readonly DiscoveredComponent[];
    schemas?: ReadonlyMap<string, unknown>;
    exportNames?: ReadonlyMap<string, string>;
    developmentFacades?: DevelopmentFacades;
  } = {},
): Promise<Bun.BunPlugin> {
  const definitions = options.definitions ?? (await discoverComponentDefinitions());
  const entries = await Promise.all(
    definitions.map(async (definition) => {
      const { name: kebabName, source, importPath } = definition;
      const scenarios = await discoverExamplesForDefinition(definition);
      // The grid the theme builder draws above a component's examples (UX audit B13).
      const schema = Bun.file(join(dirname(source.manifestPath), kebabName, 'schema.json'));
      const liveSchema = options.schemas?.get(kebabName);
      const matrix =
        liveSchema !== undefined
          ? componentMatrix(kebabName, liveSchema)
          : (await schema.exists())
            ? componentMatrix(kebabName, await schema.json())
            : null;
      return {
        kebabName,
        label: humanizeComponentName(kebabName),
        matrix: JSON.stringify(matrix),
        component: `export { ${options.exportNames?.get(kebabName) ?? componentExportNameFor(source, kebabName)} } from ${JSON.stringify(importPath)};`,
        scenarios: scenarios.map((scenario) => ({
          scenario,
          path: examplePath(source, kebabName, scenario),
        })),
      };
    }),
  );
  // The Show picker uses the same order in every frame and on every device.
  // Sort its labels while building the loader, before the workbench hydrates.
  entries.sort((first, second) => first.label.localeCompare(second.label, 'en'));
  const development = options.developmentFacades;
  if (development) {
    const files = entries.flatMap((entry) => entry.scenarios.map(({ path }) => path)).toSorted();
    const sources = await Promise.all(
      files.map(async (path) => [path, await Bun.file(path).text()] as const),
    );
    for (const [path, source] of sources) {
      const imports = exampleImports(source);
      if (imports === null) continue;
      const runtime =
        development.target === 'browser'
          ? [
              'svelte/internal/init-operations',
              'svelte/internal/disclose-version',
              'svelte/internal/flags/legacy',
              'svelte/internal/client',
            ]
          : ['svelte/internal/server'];
      for (const specifier of runtime)
        imports.set(specifier, { names: new Set(), namespace: true, defaultExport: false });
      const mapped = new Map<string, ExampleFacade>();
      let supported = true;
      for (const [specifier, imported] of imports) {
        const facade = registerExampleFacade(development.facades, path, specifier, imported);
        if (!facade) {
          supported = false;
          break;
        }
        mapped.set(specifier, facade);
      }
      if (supported) development.examples.set(path, mapped);
    }
  }
  const byName = new Map(entries.map((entry) => [entry.kebabName, entry.component]));
  return {
    name: 'cinder-playground-examples',
    setup(build) {
      build.onLoad({ filter: /[/\\]example-loaders\.ts$/ }, () => ({
        loader: 'ts',
        contents: `${development?.target === 'browser' ? 'import { loadExampleUpdate } from "/_assets/live-example-loader.js";' : ''}export const exampleLoaders = {
          ${entries
            .map(
              ({ kebabName, label, scenarios, matrix }) => `${JSON.stringify(kebabName)}: {
              label: ${JSON.stringify(label)},
              component: () => import(${JSON.stringify(`./.example-component/${kebabName}.ts`)}),
              scenarios: { ${scenarios.map(({ scenario, path }) => `${JSON.stringify(scenario)}: ${development ? `(version) => version === undefined ? import(${JSON.stringify(path)}) : loadExampleUpdate(version)` : `() => import(${JSON.stringify(path)})`}`).join(',\n')} },
              ${development ? `facades: [${[...new Set(scenarios.flatMap(({ path }) => [...(development.examples.get(path)?.values() ?? [])].map((facade) => facade.path)))].map((path) => `() => import(${JSON.stringify(`cinder-facade:${path}`)})`).join(',')}],` : ''}
              matrix: ${matrix},
            }`,
            )
            .join(',\n')}
        };${
          development?.target === 'server'
            ? `
        function loadExampleUpdate(version) {
          if (!/^[a-f0-9]{32}$/.test(version)) throw new Error('Invalid example version');
          return import(${JSON.stringify(pathToFileURL(`${EXAMPLE_UPDATE_DIRECTORY}/`).href)} + version + '.js');
        }`
            : ''
        }`,
      }));
      if (development) {
        if (development.target === 'browser') {
          build.onResolve({ filter: /^\/_assets\/live-example-loader\.js$/ }, ({ path }) => ({
            path,
            external: true,
          }));
        }
        const byPath = new Map(
          [...development.facades.values()].map((facade) => [facade.path, facade]),
        );
        build.onResolve({ filter: /^cinder-facade:/ }, ({ path }) => ({
          path: path.slice('cinder-facade:'.length),
          namespace: 'file',
        }));
        build.onLoad({ filter: /[/\\]\.example-facade-[a-f0-9]+\.js$/ }, ({ path }) => {
          const facade = byPath.get(path);
          if (!facade) return undefined;
          return {
            loader: 'js',
            contents: exampleFacadeSource(facade),
            resolveDir: dirname(facade.importer),
          };
        });
      }
      build.onResolve({ filter: /^\.\/\.example-component\// }, ({ path }) => ({
        path: join(PLAYGROUND_ROOT, 'src', path),
        namespace: 'file',
      }));
      build.onLoad({ filter: /[/\\]\.example-component[/\\][^/\\]+\.ts$/ }, ({ path }) => {
        const name = path.slice(path.lastIndexOf('/') + 1, -3);
        const contents = byName.get(name);
        if (contents === undefined) throw new Error(`Unknown playground component ${name}`);
        return { contents, loader: 'ts' };
      });
    },
  };
}

/**
 * The stylesheets of every component workspace under `components/<package>/src/`: core, chat,
 * editor and each family. Anchored at the repository's `components/` directory, so a
 * playground-owned stylesheet and a dependency's keep bundling. Naming the packages instead
 * left each extracted family's CSS in the initial payload of every route (COR-2087).
 */
const ROUTE_STYLES_FILTER = new RegExp(
  `^${escapeRegularExpression(join(REPOSITORY_ROOT, 'components'))}[/\\\\][^/\\\\]+[/\\\\]src[/\\\\].*\\.css$`,
);

function escapeRegularExpression(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** Package CSS is served by the route's Cinder sidecars, including lazy example dependencies. */
export const routeStylesPlugin: Bun.BunPlugin = {
  name: 'cinder-route-styles',
  setup(build) {
    build.onResolve(
      { filter: /^\/playground-styles\/theme-(?:builder|preview)\.css$/ },
      ({ path }) => ({
        path,
        external: true,
      }),
    );
    build.onLoad({ filter: ROUTE_STYLES_FILTER }, () => ({
      loader: 'css',
      contents: '',
    }));
  },
};
