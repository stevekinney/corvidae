import { join, resolve as resolvePath } from 'node:path';

import { buildProduction } from '@lostgradient/velveteen/build';
import type { CompileCache } from '@lostgradient/velveteen/compiler';
import { createApplication, type ServerHooks } from '@lostgradient/velveteen/server';

import { BRAND_FONT_STYLE } from './brand/brand-font.ts';
import { PLAYGROUND_IMPORT_OPTIMIZATION } from './build-artifacts-shared.ts';
import { groupComponentsByCategory } from './component-categories.ts';
import { discoverDocumentedComponents, discoverSidebarComponents } from './discover.ts';
import { readEnvironmentConfiguration } from './environment-configuration.ts';
import { type DevelopmentFacades, exampleFacadeOutputs } from './example-facades.ts';
import { exampleLoaderPlugin, routeStylesPlugin } from './example-loader-plugin.ts';
import { createExampleUpdates } from './example-updates.ts';
import { landingLooks } from './landing-looks.ts';
import { exampleMetadataOnlyEdit } from './live-examples.ts';
import { generatedFilesPlugin, liveGeneratedFiles } from './manifest-cache.ts';
import { MISSING_ASSET_RELOAD } from './missing-asset-reload.ts';
import type { DocumentServices, ProseDocumentData } from './native-document-data.ts';
import {
  EXAMPLE_UPDATE_DIRECTORY,
  PLAYGROUND_ROOT,
  PLAYGROUND_TEMP_ROOT,
  repositoryRelativePath,
} from './playground-paths.ts';
import { resolvePreferredPort } from './port-scanner.ts';
import { type ProseDocumentName, renderProseDocument } from './prose-document.ts';
import { getDocumentGeneration } from './rebuild-generation.ts';
import { DEPICT_THEME_VARIABLES, FAVICON_HREF, PRE_PAINT_THEME_SCRIPT } from './render-shell.ts';
import { SITE_ORIGIN } from './site-origin.ts';
import { createDocumentRevision, isLiveReloadAdvertised } from './sse-broadcast.ts';
import { stripInlineSourcemaps } from './strip-inline-sourcemaps.ts';
import { shippedThemeValuesPlugin } from './theme-shipped-values-plugin.ts';

const template = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" href="${FAVICON_HREF}" />
  ${MISSING_ASSET_RELOAD}
  <script>${PRE_PAINT_THEME_SCRIPT}</script>
  <style>
    @layer cinder.reset, cinder.tokens, cinder.foundation, cinder.components, cinder.utilities;
    ${DEPICT_THEME_VARIABLES}
  </style>
  ${BRAND_FONT_STYLE}
  %sveltekit.head%
</head>
<body>%sveltekit.body%</body>
</html>`;

/** The names the development server is reached by on its own machine. */
export const loopbackOrigins = (port: number): string[] =>
  ['localhost', '127.0.0.1', '[::1]'].map((host) => new URL(`http://${host}:${port}`).origin);

/** The one address a static export renders for. */
const siteOrigin = () =>
  new URL(readEnvironmentConfiguration().playgroundBaseUrl ?? SITE_ORIGIN).origin;

async function loadSidebar() {
  const components = await discoverSidebarComponents();
  return { components, categories: await groupComponentsByCategory(components) };
}

export function createNativeDocuments(
  services: Omit<
    DocumentServices,
    | 'loadLanding'
    | 'loadGuide'
    | 'loadMcpServer'
    | 'loadTypography'
    | 'liveReload'
    | 'liveRevision'
    | 'exampleVersions'
    | 'documentedComponents'
  >,
  prerendering = false,
  /**
   * Every address the documents answer at, the first being where any other is redirected to. A
   * Velveteen application has one public origin, so each address gets its own application.
   */
  publicOrigins: () => readonly string[] = () =>
    prerendering ? [siteOrigin()] : loopbackOrigins(resolvePreferredPort()),
) {
  const compileCache: CompileCache = new Map();

  type StageOptions = NonNullable<Parameters<typeof exampleLoaderPlugin>[0]> & {
    generatedFiles?: ReadonlyMap<string, string>;
    themeValues?: Record<string, Record<string, string>>;
  };
  async function buildDocuments(loaderOptions?: StageOptions) {
    const revision = createDocumentRevision();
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
        const priorSource = sources[target].get(path);
        if (priorSource !== undefined && priorSource !== source) inconsistentSources.add(path);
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
              const path = resolvePath(target);
              const owners = importers.get(path) ?? new Set<string>();
              owners.add(resolvePath(input));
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
    const exampleSources = new Map(
      [...sources.browser].filter(
        ([path, source]) => !inconsistentSources.has(path) && sources.server.get(path) === source,
      ),
    );
    const updates = createExampleUpdates({
      directory: EXAMPLE_UPDATE_DIRECTORY,
      generationDirectory: generation.directory,
      sources: exampleSources,
      facades: facadeOutputs,
    });
    const loadProse = async (name: ProseDocumentName): Promise<ProseDocumentData> => {
      const [sidebar, prose] = await Promise.all([loadSidebar(), renderProseDocument(name)]);
      return {
        ...sidebar,
        prose,
        liveReload: !prerendering && isLiveReloadAdvertised(),
      };
    };
    const platform: DocumentServices = {
      ...services,
      liveReload: () => !prerendering && isLiveReloadAdvertised(),
      liveRevision: () => revision.read(),
      exampleVersions: updates.versions,
      loadComponent: async (url, name) => {
        for (;;) {
          const liveRevision = revision.read();
          const data = await services.loadComponent(url, name);
          if (liveRevision !== revision.read()) continue;
          return data === null
            ? null
            : {
                ...data,
                liveRevision,
                exampleVersions: updates.versions(),
                ...(prerendering ? { liveReload: false } : {}),
              };
        }
      },
      loadLanding: async () => {
        const [sidebar, looks] = await Promise.all([loadSidebar(), landingLooks()]);
        return {
          ...sidebar,
          looks,
          liveReload: !prerendering && isLiveReloadAdvertised(),
        };
      },
      loadGuide: () => loadProse('guide'),
      loadMcpServer: () => loadProse('mcpServer'),
      loadTypography: async () => ({
        ...(await loadSidebar()),
        liveReload: !prerendering && isLiveReloadAdvertised(),
      }),
      documentedComponents: discoverDocumentedComponents,
    };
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
    const open = (publicOrigin: string) =>
      createApplication({
        publicOrigin,
        generation,
        template,
        origin: readEnvironmentConfiguration().playgroundBaseUrl,
        transformPageHead: stripInlineSourcemaps,
        platform,
        hooks,
        documentFallback: true,
        prerendering,
        staticData: prerendering,
      });
    const applications = new Map<string, ReturnType<typeof open>>();
    const at = (publicOrigin: string) => {
      const existing = applications.get(publicOrigin);
      if (existing) return existing;
      const opened = open(publicOrigin);
      applications.set(publicOrigin, opened);
      return opened;
    };
    const application = await at(publicOrigins()[0]!);
    return {
      fetch: async (request: Request) => {
        const origins = publicOrigins();
        const { origin } = new URL(request.url);
        const addressed = await at(origins.includes(origin) ? origin : origins[0]!);
        return addressed.fetch(request);
      },
      assetRoutes: new Map(Object.entries(application.routes)),
      assets: new Set(generation.manifest.assets.map(({ url }) => url)),
      metadataOnlyExamples,
      facadeOutputs,
      exampleSources,
      updates,
      retire: () => revision.retire(),
      async dispose() {
        await Promise.all([
          ...[...applications.values()].map(async (opened) => {
            const disposed = await opened;
            await disposed.dispose();
          }),
          updates.dispose(),
        ]);
      },
    };
  }

  type Documents = Awaited<ReturnType<typeof buildDocuments>>;
  let current: { revision: number; documents: Documents } | undefined;
  let previous: Documents | undefined;
  let pending: Promise<void> | undefined;

  function publish(documents: Documents, revision: number): Promise<void> | undefined {
    const retired = previous;
    current?.documents.retire();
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

  async function stageExamples(changes: readonly { key: string; path: string; source: string }[]) {
    const owner = current;
    if (!owner || changes.some((change) => !owner.documents.metadataOnlyExamples.has(change.path)))
      return undefined;
    const staged = await owner.documents.updates.stage(changes);
    if (!staged) return undefined;
    return {
      discard: () => staged.discard(),
      publish() {
        if (current?.documents !== owner.documents) return staged.discard();
        current.revision = getDocumentGeneration();
        return staged.publish();
      },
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
    if (pathname === '/_assets/live-example-loader.js' && current?.documents.facadeOutputs) {
      return new Response(
        `export function loadExampleUpdate(version) {
        if (!/^[a-f0-9]{32}$/.test(version)) throw new Error('Invalid example version');
        return import('/_assets/live-examples/' + version + '.js');
      }`,
        {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'no-store',
          },
        },
      );
    }
    const update = current?.documents.updates.asset(pathname) ?? previous?.updates.asset(pathname);
    if (update) return update;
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
    stageExamples,
    canUpdateExampleMetadata: (path: string, source: string) => {
      const documents = current?.documents;
      const baseline = documents?.exampleSources.get(path);
      return (
        documents !== undefined &&
        baseline !== undefined &&
        documents.metadataOnlyExamples.has(path) &&
        exampleMetadataOnlyEdit(baseline, source)
      );
    },
  };
}
