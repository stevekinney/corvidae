/**
 * Build the application's Worker the way a deployment would, but keep what a rebuild can keep:
 * compiled sources, and the directories Wrangler is watching, which are rewritten in place.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { CompileCache } from "../compiler/index.ts";
import { buildProduction } from "../build/index.ts";
import type { HostOptions } from "./develop.ts";

const chunkHash = /-[0-9a-z]{8}(?=\.(?:js|css)\b)/g;

/** Answered by the wrapped Worker, so a rebuild is known to be live. */
export const buildPath = "/__velveteen/build";

const wrapper = (main: string, identifier: string) => `
export * from ${JSON.stringify(main)};
import worker from ${JSON.stringify(main)};
const answer = (request) =>
  new URL(request.url).pathname === ${JSON.stringify(buildPath)}
    ? new Response(${JSON.stringify(identifier)})
    : undefined;
export default typeof worker === "function"
  ? class extends worker {
      fetch(request) { return answer(request) ?? super.fetch(request); }
    }
  : { ...worker, fetch: (request, ...rest) => answer(request) ?? worker.fetch(request, ...rest) };
`;

export type WorkerBuild = {
  /** Changes only when what the Worker serves changes, so an edit to styles keeps the Worker. */
  signature: string;
  /** Source files the build read. */
  inputs: string[];
  /** Replace the files Wrangler serves. */
  write: () => Promise<void>;
};

export function workerFile(directory: string): string {
  return join(directory, "worker/worker.js");
}

export function createWorkerBuilder(
  options: HostOptions,
  browserPlugins: readonly Bun.BunPlugin[],
) {
  const compileCache: CompileCache = new Map();
  const outputDirectory = join(options.directory, "output");
  const publicDirectory = join(options.directory, "public");
  let served = new Set<string>();

  return async function build(identifier: string): Promise<WorkerBuild> {
    const inputs = new Set<string>();
    const record = (metadata: { inputs: Record<string, unknown> }) => {
      for (const input of Object.keys(metadata.inputs))
        inputs.add(resolve(input));
    };
    const generation = await buildProduction({
      projectDirectory: options.projectDirectory,
      routesDirectory: options.routesDirectory,
      ...(options.staticDirectory
        ? { staticDirectory: options.staticDirectory }
        : {}),
      outputDirectory,
      basePath: options.basePath,
      browserPlugins,
      browserConditions: options.browserConditions,
      serverConditions: options.serverConditions,
      // The session's server code always runs in Wrangler's workerd.
      runtime: "workers",
      hotUpdates: { compileCache },
      onBuildMetadata: ({ browser, server }) => {
        record(browser);
        record(server);
      },
    });
    const entry = join(options.projectDirectory, ".velveteen-worker.js");
    const bundle = await Bun.build({
      entrypoints: [entry],
      files: { [entry]: wrapper(options.main, identifier) },
      target: "node",
      format: "esm",
      external: ["node:*", "cloudflare:*"],
      conditions: ["workerd", "worker", ...options.workerConditions],
      define: {
        "process.env.NODE_ENV": '"production"',
        ...options.define,
      },
      loader: options.loader,
      metafile: true,
      throw: false,
      plugins: [
        {
          name: "velveteen-generation",
          setup(builder) {
            builder.onResolve(
              { filter: /(?:^|\/)velveteen-(?:manifest|registry)\.js$/ },
              (args) => ({
                path: join(
                  generation.directory,
                  args.path.slice(args.path.lastIndexOf("velveteen-")),
                ),
              }),
            );
          },
        },
      ],
    });
    if (!bundle.success)
      throw new AggregateError(bundle.logs, "The Worker did not bundle");

    const applicationInputs = Object.keys(bundle.metafile!.inputs)
      .map((input) => resolve(input))
      .filter(
        (input) =>
          input !== entry && !input.startsWith(`${options.directory}${sep}`),
      )
      .toSorted();
    const signature = createHash("sha256");
    // Browser output, and the stylesheets the server graph emits beside its code, are never served.
    // Chunk names differ between builds of the same sources, so they are left out of both the
    // names and the contents compared.
    const compared = await Promise.all(
      generation.manifest.outputs
        .filter(
          (output) =>
            output.target === "static" ||
            (output.target === "server" && output.file.endsWith(".js")),
        )
        .map(async (output) =>
          output.target === "static"
            ? `${output.file}:${output.sha256}`
            : `${output.file}:${await Bun.file(join(generation.directory, output.file)).text()}`.replaceAll(
                chunkHash,
                "",
              ),
        ),
    );
    signature.update(compared.toSorted().join("\n"));
    for (const input of applicationInputs) {
      inputs.add(input);
      const file = Bun.file(input);
      if (!input.includes(`${sep}node_modules${sep}`) && (await file.exists()))
        signature.update(await file.bytes());
    }

    // The Worker bundle is self-contained, so only the generation the pointer names is still read.
    const generations = join(outputDirectory, "generations");
    for (const name of await readdir(generations))
      if (join(generations, name) !== generation.directory)
        await rm(join(generations, name), { recursive: true, force: true });

    return {
      signature: signature.digest("hex"),
      inputs: [...inputs],
      async write() {
        const next = new Set<string>();
        for (const asset of generation.manifest.assets) {
          const destination = join(publicDirectory, asset.url);
          next.add(destination);
          await mkdir(dirname(destination), { recursive: true });
          await Bun.write(
            destination,
            await Bun.file(join(generation.directory, asset.file)).bytes(),
          );
        }
        await mkdir(join(options.directory, "worker"), { recursive: true });
        // The Worker goes last, so the files it names are already there when it starts.
        for (const output of bundle.outputs)
          await Bun.write(
            output.kind === "entry-point"
              ? workerFile(options.directory)
              : join(options.directory, "worker", output.path),
            await output.arrayBuffer(),
          );
        // A document rendered by the previous Worker may still ask for its files.
        const entries = await readdir(publicDirectory, {
          recursive: true,
          withFileTypes: true,
        }).catch(() => []);
        for (const item of entries) {
          const path = join(item.parentPath, item.name);
          if (item.isFile() && !next.has(path) && !served.has(path))
            await rm(path, { force: true });
        }
        served = next;
      },
    };
  };
}
