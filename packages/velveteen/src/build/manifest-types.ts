import type { CompileCache } from "../compiler/index.ts";
import type {
  ClientRouteManifest,
  RouteManifest,
} from "../routing/manifest-types.ts";

/** All file paths are relative to one immutable production generation. */
export type ProductionOutput = {
  file: string;
  target: "browser" | "server" | "static";
  bytes: number;
  sha256: string;
};

/** Only these exact URLs are exposed by native serving; server/build metadata is never public. */
export type ProductionAsset = ProductionOutput & {
  url: string;
  contentType: string;
  immutable: boolean;
};
export type BrowserModule = {
  file: string;
  url: string;
  stylesheets: string[];
};
export type ServerModule = { file: string };
export type ClientModuleRole =
  "page" | "layout" | "error" | "pageUniversal" | "layoutUniversal";
type ServerModuleRole =
  ClientModuleRole | "pageServer" | "layoutServer" | "endpoint";
export type BrowserNode = Partial<Record<ClientModuleRole, BrowserModule>>;
export type ServerNode = Partial<Record<ServerModuleRole, ServerModule>>;

export type RouteStylesheets = {
  stylesheets: string[];
  /** Parallel to the route's `errors`: what links when the error component at that level renders. */
  errorStylesheets?: Array<string[] | null> | undefined;
};

export type ProductionManifest = {
  version: 1;
  basePath: string;
  routing: ClientRouteManifest;
  client: BrowserModule & { nodes: Record<string, BrowserNode> };
  server: ServerModule & { nodes: Record<string, ServerNode> };
  routes: Record<string, RouteStylesheets>;
  /** The root layout's and root error component's sheets, for an address no route matches. */
  unmatchedStylesheets?: string[] | undefined;
  assets: ProductionAsset[];
  outputs: ProductionOutput[];
};

/** Build into a fresh staging directory; publication is a separate, atomic operation. */
export type ProductionGraphOptions = {
  mode?: "development" | "production" | undefined;
  projectDirectory: string;
  manifest: RouteManifest;
  stagingDirectory: string;
  staticDirectory?: string | undefined;
  basePath?: string | undefined;
  transportModule?: string | undefined;
  sharedStylesheets?: readonly string[] | undefined;
  deferStylesheets?: boolean | undefined;
  browserPlugins?: readonly Bun.BunPlugin[] | undefined;
  serverPlugins?: readonly Bun.BunPlugin[] | undefined;
  optimizeImports?: string[] | undefined;
  componentCss?: "external" | "injected" | undefined;
  componentFilename?: ((filename: string) => string) | undefined;
  browserModulePreload?: boolean | undefined;
  browserConditions?: readonly string[] | undefined;
  serverConditions?: readonly string[] | undefined;
  runtime?: ServerRuntime | undefined;
  hotUpdates?: { compileCache: CompileCache } | undefined;
  compileCache?: CompileCache | undefined;
  observeComponentSource?:
    | ((target: "browser" | "server", path: string, source: string) => void)
    | undefined;
};
/** Where the server graph runs: Bun or Node through a Fetch host, or Cloudflare Workers. */
export type ServerRuntime = "bun" | "workers";
export type ProductionGraphResult = {
  manifest: ProductionManifest;
  metadata: { browser: Bun.BuildMetafile; server: Bun.BuildMetafile };
};
export type ProductionGeneration = {
  directory: string;
  manifest: ProductionManifest;
};
