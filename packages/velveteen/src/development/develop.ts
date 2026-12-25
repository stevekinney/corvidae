/**
 * Serve an application with its Cloudflare Workers bindings and update it as its sources change:
 * components and styles in place in the browser, and the Worker in a running Wrangler.
 */
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { normalizeBasePath } from "../build/paths.ts";
import {
  findConfiguration,
  findWrangler,
  readWorkerEntry,
} from "./wrangler.ts";

export type DevelopmentOptions = {
  /** Defaults to the working directory. */
  projectDirectory?: string;
  /** Defaults to `src/routes` if it exists, and otherwise `routes`. */
  routesDirectory?: string;
  /** Defaults to `static` if it exists. */
  staticDirectory?: string;
  /** Defaults to `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` in the project. */
  configPath?: string;
  /** Where the browser connects, at `http://localhost:<port>`. Defaults to 8787; 0 takes a free port. */
  port?: number;
  /** The address to listen on. Defaults to 127.0.0.1. The session is visited at `localhost`. */
  hostname?: string;
  basePath?: string;
  /** Replacements for both the browser bundle and the Worker, as `Bun.build`'s `define`. */
  define?: Record<string, string>;
  /**
   * Modules whose default export is a Bun plugin for browser code. They are paths, not plugins,
   * because Bun's development server loads them itself.
   */
  browserPlugins?: readonly string[];
  /** Extra export conditions for the production-shaped browser build. */
  browserConditions?: readonly string[];
  /** Extra export conditions for the server graph. */
  serverConditions?: readonly string[];
  /** Extra export conditions for the Worker bundle. */
  workerConditions?: readonly string[];
  /** Loaders for the Worker bundle, such as `{ ".sql": "text" }`. */
  loader?: Record<string, Bun.Loader>;
  /** Passed on to `wrangler dev`. */
  wranglerArguments?: readonly string[];
};

/** The options as the session's own process receives them. */
export type HostOptions = {
  directory: string;
  projectDirectory: string;
  routesDirectory: string;
  staticDirectory?: string | undefined;
  configPath: string;
  main: string;
  port: number;
  hostname: string;
  basePath: string;
  define: Record<string, string>;
  browserPlugins: string[];
  browserConditions: string[];
  serverConditions: string[];
  workerConditions: string[];
  loader: Record<string, Bun.Loader>;
  wranglerArguments: string[];
};

export type DevelopmentServer = {
  url: string;
  /** Stop the session and its Wrangler. */
  close: () => Promise<void>;
  /** The session's exit status, once it has stopped. */
  closed: Promise<number>;
};

async function resolveOptions(
  options: DevelopmentOptions,
): Promise<HostOptions> {
  const projectDirectory = await realpath(options.projectDirectory ?? ".");
  const inProject = (path: string) => resolve(projectDirectory, path);
  const conventional = (name: string) =>
    existsSync(inProject(name)) ? name : undefined;
  const routes =
    options.routesDirectory ?? conventional("src/routes") ?? "routes";
  const staticDirectory = options.staticDirectory ?? conventional("static");
  const configPath = findConfiguration(projectDirectory, options.configPath);
  // Fail here, in the caller, when Wrangler is missing.
  findWrangler(projectDirectory);
  return {
    directory: join(projectDirectory, ".velveteen/development"),
    projectDirectory,
    routesDirectory: await realpath(inProject(routes)),
    staticDirectory: staticDirectory
      ? await realpath(inProject(staticDirectory))
      : undefined,
    configPath,
    main: await readWorkerEntry(configPath),
    port: options.port ?? 8787,
    hostname: options.hostname ?? "127.0.0.1",
    basePath: normalizeBasePath(options.basePath),
    define: { ...options.define },
    browserPlugins: (options.browserPlugins ?? []).map(inProject),
    browserConditions: [...(options.browserConditions ?? [])],
    serverConditions: [...(options.serverConditions ?? [])],
    workerConditions: [...(options.workerConditions ?? [])],
    loader: { ...options.loader },
    wranglerArguments: [...(options.wranglerArguments ?? [])],
  };
}

// Bun takes the browser bundle's plugins and definitions only from a configuration file.
async function writeBundlerConfiguration(
  options: HostOptions,
): Promise<string> {
  const plugin = join(options.directory, "client-plugin.ts");
  await Bun.write(
    plugin,
    `import { createDevelopmentClientPlugin } from ${JSON.stringify(join(import.meta.dir, "client-plugin.ts"))};\nexport default createDevelopmentClientPlugin(${JSON.stringify(options.projectDirectory)});\n`,
  );
  const define = Object.entries(options.define)
    .map(
      ([name, value]) => `${JSON.stringify(name)} = ${JSON.stringify(value)}`,
    )
    .join(", ");
  const path = join(options.directory, "bunfig.toml");
  await Bun.write(
    path,
    `[serve.static]\nplugins = ${JSON.stringify([plugin, ...options.browserPlugins])}\n${define ? `define = { ${define} }\n` : ""}`,
  );
  return path;
}

/**
 * Start a development session, resolving once it can be visited. The session is served at
 * `http://localhost:<port>`, and the Worker gets that address as its `PUBLIC_ORIGIN` variable,
 * in place of a configured value.
 */
export async function developApplication(
  options: DevelopmentOptions = {},
): Promise<DevelopmentServer> {
  const resolved = await resolveOptions(options);
  // Left from an earlier session. `.wrangler`, with the Durable Objects, is not touched.
  await rm(resolved.directory, { recursive: true, force: true });
  await mkdir(resolved.directory, { recursive: true });
  const configuration = await writeBundlerConfiguration(resolved);
  const ready = Promise.withResolvers<string>();
  const child = Bun.spawn(
    [
      process.execPath,
      `--config=${configuration}`,
      join(import.meta.dir, "host.ts"),
      JSON.stringify(resolved),
    ],
    {
      cwd: resolved.projectDirectory,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      ipc(message: { url: string }) {
        ready.resolve(message.url);
      },
    },
  );
  void child.exited.then((code) =>
    ready.reject(
      new Error(`The development session did not start (status ${code})`),
    ),
  );
  return {
    url: await ready.promise,
    async close() {
      child.kill("SIGTERM");
      await child.exited;
    },
    closed: child.exited,
  };
}
