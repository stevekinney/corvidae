import { join, resolve } from 'node:path';

import { buildProduction } from '@lostgradient/velveteen/build';
import type { CompileCache } from '@lostgradient/velveteen/compiler';
import { createApplication, type ServerHooks } from '@lostgradient/velveteen/server';

import { PLAYGROUND_IMPORT_OPTIMIZATION } from './build-artifacts-shared.ts';
import { discoverSidebarComponents } from './discover.ts';
import { readEnvironmentConfiguration } from './environment-configuration.ts';
import { exampleFacadeOutputs, type DevelopmentFacades } from './example-facades.ts';
import { exampleLoaderPlugin, routeStylesPlugin } from './example-loader-plugin.ts';
import { renderLandingReadmeHtml } from './landing-readme.ts';
import { exampleMetadataOnlyEdit } from './live-examples.ts';
import { generatedFilesPlugin, liveGeneratedFiles } from './manifest-cache.ts';
import { documentHead, type DocumentServices } from './native-document-data.ts';
import {
  PLAYGROUND_ROOT,
  PLAYGROUND_TEMP_ROOT,
  repositoryRelativePath,
} from './playground-paths.ts';
import { getDocumentGeneration } from './rebuild-generation.ts';
import { DEPICT_THEME_VARIABLES, FAVICON_HREF, PRE_PAINT_THEME_SCRIPT } from './render-shell.ts';
import { isLiveReloadAdvertised } from './sse-broadcast.ts';
import { stripInlineSourcemaps } from './strip-inline-sourcemaps.ts';
import { shippedThemeValuesPlugin } from './theme-shipped-values-plugin.ts';

const template = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" href="${FAVICON_HREF}" />
  <script>${PRE_PAINT_THEME_SCRIPT}</script>
  <style>
    @layer cinder.reset, cinder.tokens, cinder.foundation, cinder.components, cinder.utilities;
    ${DEPICT_THEME_VARIABLES}
  </style>
  %sveltekit.head%
</head>
<body>%sveltekit.body%</body>
</html>`;

export function createNativeDocuments(
  services: Omit<DocumentServices, 'loadLanding' | 'liveReload'>,
  prerendering = false,
) {
  const compileCache: CompileCache = new Map();
  const platform: DocumentServices = {
    ...services,
    liveReload: () => !prerendering && isLiveReloadAdvertised(),
    loadComponent: async (url, name) => {
      const data = await services.loadComponent(url, name);
      if (prerendering && data !== null) return { ...data, liveReload: false };
      return data;
    },
    loadLanding: async (url) => {
      const [components, readmeHtml] = await Promise.all([
        discoverSidebarComponents(),
        renderLandingReadmeHtml(),
      ]);
      return {
        components,
        readmeHtml,
        head: documentHead(null, readEnvironmentConfiguration().playgroundBaseUrl ?? url.origin),
        liveReload: !prerendering && isLiveReloadAdvertised(),
      };
    },
  };

  type StageOptions = NonNullable<Parameters<typeof exampleLoaderPlugin>[0]> & {
    generatedFiles?: ReadonlyMap<string, string>;
    themeValues?: Record<string, Record<string, string>>;
  };
  async function buildDocuments(loaderOptions?: StageOptions) {
    const mode =
      prerendering || readEnvironmentConfiguration().nodeEnv === 'production'
        ? 'production'
        : 'development';
    const development =
      mode === 'development'
        ? {
            browser: {
              target: 'browser',
              facades: new Map(),
              examples: new Map(),
            } satisfies DevelopmentFacades,
            server: {
              target: 'server',
              facades: new Map(),
              examples: new Map(),
            } satisfies DevelopmentFacades,
          }
        : undefined;
    const [browserLoaders, serverLoaders, shippedValues] = await Promise.all([
      exampleLoaderPlugin({
        ...loaderOptions,
        ...(development ? { developmentFacades: development.browser } : {}),
      }),
      development
        ? exampleLoaderPlugin({ ...loaderOptions, developmentFacades: development.server })
        : undefined,
      shippedThemeValuesPlugin(loaderOptions?.themeValues),
    ]);
    let metadataOnlyExamples = new Set<string>();
    let facadeOutputs:
      | { browser: Map<string, Map<string, string>>; server: Map<string, Map<string, string>> }
      | undefined;
    const sources = { browser: new Map<string, string>(), server: new Map<string, string>() };
    const inconsistentSources = new Set<string>();
    const generation = await buildProduction({
      projectDirectory: PLAYGROUND_ROOT,
      browserPlugins: [
        generatedFilesPlugin(loaderOptions?.generatedFiles ?? liveGeneratedFiles),
        browserLoaders,
        shippedValues,
        routeStylesPlugin,
      ],
      serverPlugins: [
        generatedFilesPlugin(loaderOptions?.generatedFiles ?? liveGeneratedFiles),
        serverLoaders ?? browserLoaders,
        shippedValues,
        routeStylesPlugin,
      ],
      optimizeImports: PLAYGROUND_IMPORT_OPTIMIZATION,
      componentCss: 'injected',
      ...(mode === 'development' ? { compileCache } : {}),
      observeComponentSource(target, path, source) {
        if (!path.endsWith('.example.svelte')) return;
        const previous = sources[target].get(path);
        if (previous !== undefined && previous !== source) inconsistentSources.add(path);
        sources[target].set(path, source);
      },
      onBuildMetadata({ browser, server }) {
        if (development) {
          facadeOutputs = {
            browser: exampleFacadeOutputs(development.browser, browser),
            server: exampleFacadeOutputs(development.server, server),
          };
        }
        const eligible = (metadata: Bun.BuildMetafile) => {
          const importers = new Map<string, Set<string>>();
          for (const [input, details] of Object.entries(metadata.inputs)) {
            for (const dependency of details.imports) {
              const target = dependency.entryPoint ?? dependency.path;
              if (!target.endsWith('.example.svelte')) continue;
              const path = resolve(target);
              const owners = importers.get(path) ?? new Set<string>();
              owners.add(resolve(input));
              importers.set(path, owners);
            }
          }
          const loader = join(PLAYGROUND_ROOT, 'src/example-loaders.ts');
          return new Set(
            [...importers]
              .filter(([, owners]) => owners.size === 1 && owners.has(loader))
              .map(([path]) => path),
          );
        };
        const client = eligible(browser);
        metadataOnlyExamples = new Set([...eligible(server)].filter((path) => client.has(path)));
      },
      componentFilename: repositoryRelativePath,
      // Bun's preload table lists every lazy example dependency on the first visit.
      browserModulePreload: false,
      routesDirectory: join(PLAYGROUND_ROOT, 'src', 'routes'),
      outputDirectory: join(
        PLAYGROUND_TEMP_ROOT,
        'velveteen',
        String(process.pid),
        prerendering ? 'static' : 'server',
      ),
      mode,
    });
    const hooks: ServerHooks = {
      handle({ event, resolve }) {
        const name = event.params['componentName'];
        if (
          event.route.id === '/(documentation)/page/[componentName]' &&
          typeof name === 'string' &&
          event.url.searchParams.has('fixture')
        ) {
          return services.renderFixture(event.url, name);
        }
        return resolve();
      },
    };
    const application = await createApplication({
      generation,
      template,
      transformPageHead: stripInlineSourcemaps,
      platform,
      hooks,
      documentFallback: true,
      prerendering,
      staticData: prerendering,
    });
    return {
      fetch: (request: Request) => application.fetch(request),
      assetRoutes: new Map(Object.entries(application.routes)),
      assets: new Set(generation.manifest.assets.map(({ url }) => url)),
      metadataOnlyExamples,
      facadeOutputs,
      exampleSources: new Map(
        [...sources.browser].filter(
          ([path, source]) => !inconsistentSources.has(path) && sources.server.get(path) === source,
        ),
      ),
      async dispose() {
        await application.dispose();
      },
    };
  }

  type Documents = Awaited<ReturnType<typeof buildDocuments>>;
  let current: { revision: number; documents: Documents } | undefined;
  let previous: Documents | undefined;
  let pending: Promise<void> | undefined;

  function publish(documents: Documents, revision: number): Promise<void> | undefined {
    const retired = previous;
    previous = current?.documents;
    current = { revision, documents };
    return retired?.dispose();
  }

  /** Build a candidate without displacing the last working document graph. */
  async function stage(loaderOptions?: StageOptions) {
    const documents = await buildDocuments(loaderOptions);
    return {
      publish: () => publish(documents, getDocumentGeneration()),
      discard: () => documents.dispose(),
    };
  }

  async function get(): Promise<Documents> {
    const revision = getDocumentGeneration();
    if (current?.revision === revision) return current.documents;
    if (pending === undefined) {
      pending = buildDocuments()
        .then((documents) => {
          if (revision !== getDocumentGeneration()) return documents.dispose();
          return publish(documents, revision);
        })
        .finally(() => {
          pending = undefined;
        });
    }
    await pending;
    return get();
  }

  function fetchAsset(request: Request, pathname: string) {
    const serve =
      current?.documents.assetRoutes.get(pathname) ?? previous?.assetRoutes.get(pathname);
    return serve?.(request);
  }

  async function dispose() {
    try {
      await pending;
    } catch {
      // Startup already reports a failed build.
    }
    await Promise.all([current?.documents.dispose(), previous?.dispose()]);
    current = undefined;
    previous = undefined;
  }

  return {
    get,
    fetchAsset,
    dispose,
    stage,
    canUpdateExampleMetadata: (path: string, source: string) => {
      const documents = current?.documents;
      const previous = documents?.exampleSources.get(path);
      return (
        documents !== undefined &&
        previous !== undefined &&
        documents.metadataOnlyExamples.has(path) &&
        exampleMetadataOnlyEdit(previous, source)
      );
    },
  };
}
