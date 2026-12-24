/** Read the application's Wrangler configuration and run the Wrangler it installed. */
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import {
  searchPath,
  wranglerEnvironment,
} from "./environment-configuration.ts";
import { buildPath } from "./worker-build.ts";

const configurationNames = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

export function findConfiguration(
  projectDirectory: string,
  configPath?: string,
): string {
  const path = configPath
    ? resolve(projectDirectory, configPath)
    : configurationNames
        .map((name) => join(projectDirectory, name))
        .find((candidate) => existsSync(candidate));
  if (!path || !existsSync(path))
    throw new Error(
      `No Wrangler configuration at ${path ?? configurationNames.join(", ")} in ${projectDirectory}`,
    );
  return path;
}

/** The Worker entry the configuration names in `main`. */
export async function readWorkerEntry(configPath: string): Promise<string> {
  const text = await Bun.file(configPath).text();
  const configuration = (
    configPath.endsWith(".toml") ? Bun.TOML.parse(text) : Bun.JSONC.parse(text)
  ) as { main?: unknown };
  if (typeof configuration.main !== "string")
    throw new Error(`${configPath} does not name a Worker entry in "main"`);
  const main = resolve(dirname(configPath), configuration.main);
  if (!existsSync(main))
    throw new Error(
      `${configPath} names a "main" that does not exist: ${main}`,
    );
  return main;
}

// Walked by hand: Bun's resolver may install a package that is missing.
export function findWrangler(from: string): string {
  const installed = join(from, "node_modules/wrangler/bin/wrangler.js");
  if (existsSync(installed)) return installed;
  const parent = dirname(from);
  if (parent === from)
    throw new Error(
      "velveteen dev needs Wrangler. Add it to the application: bun add --dev wrangler",
    );
  return findWrangler(parent);
}

/**
 * The first `node` on the search path that is Node. `bun --bun` and `[run] bun = true` put one
 * that is Bun in front of it, and Wrangler on Bun answers every request with 503.
 */
async function findNode(): Promise<string> {
  for (const directory of searchPath().split(delimiter)) {
    const node = directory && Bun.which("node", { PATH: directory });
    if (!node) continue;
    const probe = Bun.spawn(
      [node, "--eval", "process.stdout.write(String(!process.versions.bun))"],
      { stdout: "pipe", stderr: "ignore" },
    );
    if ((await new Response(probe.stdout).text()) === "true") return node;
  }
  throw new Error("velveteen dev needs Node, which Wrangler runs on");
}

export function freePort(): number {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
}

export async function startWrangler(options: {
  projectDirectory: string;
  configPath: string;
  script: string;
  publicDirectory: string;
  /** The one address the session is visited at. */
  publicOrigin: string;
  extraArguments: readonly string[];
}) {
  const node = await findNode();
  const port = freePort();
  const child = Bun.spawn(
    [
      node,
      findWrangler(options.projectDirectory),
      "dev",
      options.script,
      "--config",
      options.configPath,
      "--assets",
      options.publicDirectory,
      "--no-bundle",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      // Replaces a configured value, and one in `.dev.vars`.
      "--var",
      `PUBLIC_ORIGIN:${options.publicOrigin}`,
      // Otherwise a configured route replaces the host the browser sent, and every page
      // redirects to the public origin it is already at.
      "--infer-origin-from-routes=false",
      ...options.extraArguments,
    ],
    {
      cwd: options.projectDirectory,
      env: wranglerEnvironment(),
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const url = new URL(`http://127.0.0.1:${port}/`);

  /** Resolve once Wrangler serves the build named `identifier`. */
  async function serves(identifier: string): Promise<void> {
    const deadline = AbortSignal.timeout(60_000);
    for (;;) {
      if (child.exitCode !== null)
        throw new Error(`Wrangler stopped with status ${child.exitCode}`);
      // Refused until Wrangler listens, and while it replaces a Worker.
      const answer = await fetch(new URL(buildPath, url), { signal: deadline })
        .then((response) => response.text())
        .catch(() => undefined);
      if (answer === identifier) return;
      if (deadline.aborted)
        throw new Error("Wrangler did not serve the rebuilt Worker");
      await Bun.sleep(25);
    }
  }

  return { url, child, serves };
}
