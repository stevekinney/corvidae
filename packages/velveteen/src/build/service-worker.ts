/**
 * An application's `src/service-worker.ts`, built as one script at `/service-worker.js` under the
 * base path, with the header rule that makes a host revalidate it on every request.
 */
import { createHash } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { ProductionAsset, ProductionOutput } from "./manifest-types.ts";
import { canonicalAssetUrl, productionFilePath } from "./paths.ts";

type StaticFiles = {
  outputs: ProductionOutput[];
  assets: ProductionAsset[];
};

type ServiceWorkerBuildOptions = {
  projectDirectory: string;
  stagingDirectory: string;
  basePath: string;
  mode?: "development" | "production" | undefined;
  browserPlugins?: readonly Bun.BunPlugin[] | undefined;
  browserConditions?: readonly string[] | undefined;
};

const script = "static/service-worker.js";
const headersFile = "static/_headers";

/** The application's service worker, or `undefined` when it has none. */
async function findSource(project: string): Promise<string | undefined> {
  const path = join(project, "src/service-worker.ts");
  if (!(await Bun.file(path).exists())) return;
  const source = await realpath(path);
  if (relative(await realpath(project), source).startsWith(".."))
    throw new Error("Service worker module must be within the project");
  return source;
}

async function bundle(source: string, options: ServiceWorkerBuildOptions) {
  const mode = options.mode ?? "production";
  const result = await Bun.build({
    entrypoints: [source],
    target: "browser",
    // A script both a classic and a module registration can run.
    format: "iife",
    splitting: false,
    minify: mode === "production",
    conditions: [mode, ...(options.browserConditions ?? [])],
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    plugins: [...(options.browserPlugins ?? [])],
    metafile: true,
    throw: false,
  });
  const [output, ...others] = result.outputs;
  if (!result.success || !output || others.length)
    throw new AggregateError(result.logs, "The service worker did not build");
  return {
    bytes: new Uint8Array(await output.arrayBuffer()),
    inputs: result.metafile!.inputs,
  };
}

/** The application's own header rules, followed by the one for its service worker. */
async function headerRules(path: string, url: string): Promise<string> {
  const file = Bun.file(path);
  const own = (await file.exists()) ? await file.text() : "";
  // Blocks with one pattern merge, and their values would be joined with the ones written here.
  if (own.split("\n").some((line) => line.trim() === url))
    throw new Error(
      `static/_headers must leave ${url} to the build, which revalidates it`,
    );
  // Detaching first removes what a broader rule, such as `/*`, set.
  const rule = `${url}\n  ! Cache-Control\n  Cache-Control: no-cache\n`;
  return own ? `${own.replace(/\n*$/, "\n\n")}${rule}` : rule;
}

/** Writes one public file into the generation, replacing an entry of the same name. */
async function add(
  files: StaticFiles,
  options: ServiceWorkerBuildOptions,
  file: string,
  bytes: Uint8Array,
  contentType: string,
) {
  const destination = productionFilePath(options.stagingDirectory, file);
  await mkdir(dirname(destination), { recursive: true });
  await Bun.write(destination, bytes);
  const output = {
    file,
    target: "static" as const,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const url = canonicalAssetUrl(options.basePath, {
    ...output,
    url: "",
    contentType,
    immutable: false,
  });
  files.outputs = files.outputs.filter((other) => other.file !== file);
  files.assets = files.assets.filter((other) => other.file !== file);
  files.outputs.push(output);
  files.assets.push({ ...output, url, contentType, immutable: false });
  return url;
}

/**
 * Adds the service worker and its header rule to the public files. Returns the sources it was
 * built from, so a development session can watch them.
 */
export async function addServiceWorker(
  files: StaticFiles,
  options: ServiceWorkerBuildOptions,
): Promise<Record<string, unknown>> {
  const source = await findSource(options.projectDirectory);
  if (!source) return {};
  if (files.assets.some((asset) => asset.file === script))
    throw new Error(
      "static/service-worker.js collides with the build of src/service-worker.ts",
    );
  const built = await bundle(source, options);
  const url = await add(
    files,
    options,
    script,
    built.bytes,
    "text/javascript;charset=utf-8",
  );
  const rules = await headerRules(
    join(options.stagingDirectory, headersFile),
    url,
  );
  await add(
    files,
    options,
    headersFile,
    new TextEncoder().encode(rules),
    "application/octet-stream",
  );
  return built.inputs;
}
