import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CompileCache } from "../compiler/index.ts";
import { buildRouteManifest } from "../routing/index.ts";
import { buildProductionGraph } from "./graph.ts";
import { publishProductionGeneration } from "./publication.ts";
import { normalizeBasePath } from "./paths.ts";
import type {
  ProductionGeneration,
  ProductionGraphResult,
  ServerRuntime,
} from "./manifest-types.ts";

export type { ServerRuntime };

function contains(directory: string, file: string) {
  const path = relative(directory, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

// Resolve existing ancestors before creating anything, including destinations reached through symlinks.
async function canonicalDestination(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonicalDestination(parent), relative(parent, path));
  }
}

/** Build a complete generation before atomically making it current. Existing generations stay usable. */
export async function buildProduction(options: {
  projectDirectory: string;
  routesDirectory: string;
  outputDirectory: string;
  staticDirectory?: string;
  basePath?: string;
  mode?: "development" | "production";
  /** Global CSS inputs to load as a single group before all route-local styles in production. */
  sharedStylesheets?: readonly string[];
  /** Load styles exclusive to dynamic imports before their modules resolve in production. */
  deferStylesheets?: boolean;
  /** Trusted application build plugins, applied only to browser inputs. */
  browserPlugins?: readonly Bun.BunPlugin[];
  /** Trusted application plugins for server inputs. */
  serverPlugins?: readonly Bun.BunPlugin[];
  /** Barrel packages Bun resolves through the imported exports. */
  optimizeImports?: string[];
  /** Shared CSS mode for browser and server Svelte compilation. */
  componentCss?: "external" | "injected";
  /** Name authored Svelte files consistently across project checkouts. */
  componentFilename?: (filename: string) => string;
  /** Emit Bun’s browser dependency preloads. Defaults to Bun’s setting. */
  browserModulePreload?: boolean;
  /** Extra Bun export conditions for application browser inputs. */
  browserConditions?: readonly string[];
  /** Extra Bun export conditions for the server graph that renders those routes. */
  serverConditions?: readonly string[];
  /**
   * Where the server graph runs. `"bun"`, the default, suits Bun or Node through a Fetch host.
   * `"workers"` resolves packages to their Cloudflare Workers builds (`workerd`, `worker`).
   */
  runtime?: ServerRuntime;
  /** Reuse Svelte compilation results across development generations. */
  compileCache?: CompileCache;
  /** Observe the source bytes used by each development compilation. */
  observeComponentSource?: (
    target: "browser" | "server",
    path: string,
    source: string,
  ) => void;
  /**
   * Build the server half of a hot-updating session, as `velveteen dev` does. Components render
   * the markup a hot-updating browser bundle hydrates, documents link no stylesheets because that
   * bundle owns them, and unchanged sources are not compiled again. Never deploy such a build.
   */
  hotUpdates?: { compileCache: CompileCache };
  /** Optionally observe the browser and server dependencies before publishing. */
  onBuildMetadata?: (
    metadata: ProductionGraphResult["metadata"],
  ) => void | Promise<void>;
}): Promise<ProductionGeneration> {
  const onBuildMetadata = options.onBuildMetadata;
  const browserConditions = [...(options.browserConditions ?? [])];
  const projectDirectory = await realpath(options.projectDirectory);
  const routesDirectory = await realpath(options.routesDirectory);
  const staticDirectory = options.staticDirectory
    ? await realpath(options.staticDirectory)
    : undefined;
  const outputDirectory = await canonicalDestination(
    resolve(options.outputDirectory),
  );
  const basePath = normalizeBasePath(options.basePath);
  if (!contains(projectDirectory, routesDirectory))
    throw new Error("Routes directory must be within the project");
  for (const source of [
    routesDirectory,
    ...(staticDirectory ? [staticDirectory] : []),
  ]) {
    if (contains(source, outputDirectory) || contains(outputDirectory, source))
      throw new Error(
        "Production output and source directories must not contain one another",
      );
  }
  const parameterSource = join(projectDirectory, "src/params.ts");
  const matcherModule = (await Bun.file(parameterSource).exists())
    ? await realpath(parameterSource)
    : undefined;
  if (matcherModule && !contains(projectDirectory, matcherModule))
    throw new Error("Parameter matcher module must be within the project");
  const transportSource = join(projectDirectory, "src/transport.ts");
  const transportModule = (await Bun.file(transportSource).exists())
    ? await realpath(transportSource)
    : undefined;
  if (transportModule && !contains(projectDirectory, transportModule))
    throw new Error("Transport module must be within the project");
  const manifest = await buildRouteManifest(routesDirectory, { matcherModule });
  await mkdir(outputDirectory, { recursive: true });
  const stagingDirectory = await mkdtemp(join(outputDirectory, ".stage-"));
  try {
    const result = await buildProductionGraph({
      projectDirectory,
      mode: options.mode,
      manifest,
      stagingDirectory,
      staticDirectory,
      basePath,
      transportModule,
      sharedStylesheets: options.sharedStylesheets,
      deferStylesheets: options.deferStylesheets,
      browserPlugins: options.browserPlugins,
      serverPlugins: options.serverPlugins,
      optimizeImports: options.optimizeImports,
      componentCss: options.componentCss,
      componentFilename: options.componentFilename,
      browserModulePreload: options.browserModulePreload,
      browserConditions,
      serverConditions: [...(options.serverConditions ?? [])],
      runtime: options.runtime ?? "bun",
      hotUpdates: options.hotUpdates,
      compileCache:
        options.mode === "development" ? options.compileCache : undefined,
      observeComponentSource:
        options.mode === "development"
          ? options.observeComponentSource
          : undefined,
    });
    await onBuildMetadata?.(result.metadata);
    return await publishProductionGeneration({
      stagingDirectory,
      outputDirectory,
      manifest: result.manifest,
    });
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}
