/**
 * The process of one development session. It is separate from the caller because Bun reads the
 * browser bundle's plugins and definitions from the configuration file it starts with.
 */
import { randomUUID } from "node:crypto";
import { join, sep } from "node:path";
import { writeClientFiles } from "./client-files.ts";
import type { HostOptions } from "./develop.ts";
import type { Revision } from "./documents.ts";
import { serveFront } from "./front.ts";
import { changedPaths, takeSnapshot, type Snapshot } from "./watch.ts";
import { createWorkerBuilder, workerFile } from "./worker-build.ts";
import { freePort, startWrangler } from "./wrangler.ts";

/** How often the sources are compared with the last build. */
const pollMilliseconds = 100;
const stylesOrComponent = /\.(?:svelte|css)$/;

function describe(error: unknown): string {
  if (error instanceof AggregateError)
    return [error.message, ...error.errors.map(String)].join("\n");
  return error instanceof Error ? error.message : String(error);
}

async function run(options: HostOptions): Promise<void> {
  const browserPlugins = await Promise.all(
    options.browserPlugins.map(
      async (path) =>
        ((await import(path)) as { default: Bun.BunPlugin }).default,
    ),
  );
  const session = randomUUID();
  const clientDirectory = join(options.directory, "client");
  const build = createWorkerBuilder(options, browserPlugins);
  const writeClient = () =>
    writeClientFiles({
      directory: clientDirectory,
      projectDirectory: options.projectDirectory,
      routesDirectory: options.routesDirectory,
    });

  // Files outside the project that the last build read, such as a linked workspace package.
  let outside: string[] = [];
  const snapshot = () => takeSnapshot(options.projectDirectory, outside);
  const follow = (inputs: string[]) => {
    outside = inputs.filter(
      (input) =>
        !input.startsWith(`${options.projectDirectory}${sep}`) &&
        !input.includes(`${sep}node_modules${sep}`),
    );
  };

  let applied: Snapshot = await snapshot();
  let counter = 0;
  await writeClient();
  const first = await build(`${session}-${counter}`);
  await first.write();
  follow(first.inputs);
  let signature = first.signature;
  let revision: Revision = { build: 0, data: 0 };

  // Chosen before Wrangler starts, because the Worker is told the address it is visited at.
  const port = options.port || freePort();
  const publicOrigin = new URL(`http://localhost:${port}`).origin;
  const wrangler = await startWrangler({
    publicOrigin,
    projectDirectory: options.projectDirectory,
    configPath: options.configPath,
    script: workerFile(options.directory),
    publicDirectory: join(options.directory, "public"),
    extraArguments: options.wranglerArguments,
  });
  let stopping = false;
  // Set when the session fails after Wrangler started: Wrangler is stopped, then the session ends.
  let failure: { error: unknown } | undefined;
  const stop = () => {
    stopping = true;
    wrangler.child.kill();
  };
  // Wrangler ending ends the session: with its own status, 0 when asked to stop, 1 on a failure.
  void wrangler.child.exited.then((code) => {
    if (failure !== undefined) {
      console.error(`velveteen: ${describe(failure.error)}`);
      return process.exit(1);
    }
    return process.exit(stopping ? 0 : code);
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // The caller went away without saying so.
  process.once("disconnect", stop);
  try {
    await serve();
  } catch (error) {
    // A front port in use, or anything else after Wrangler started: never leave it running.
    failure = { error };
    stop();
    await wrangler.child.exited;
  }

  async function serve(): Promise<never> {
    await wrangler.serves(`${session}-${counter}`);

    // Sources that changed since the Worker Wrangler is serving.
    const unapplied = new Set<string>();

    async function rebuild(): Promise<Revision> {
      const next = await snapshot();
      const changed = changedPaths(applied, next);
      if (!changed.length) return revision;
      applied = next;
      for (const path of changed) unapplied.add(path);
      const started = performance.now();
      try {
        await writeClient();
        const identifier = `${session}-${++counter}`;
        const result = await build(identifier);
        follow(result.inputs);
        const replaced = result.signature !== signature;
        if (replaced) {
          await result.write();
          await wrangler.serves(identifier);
          signature = result.signature;
          console.info(
            `velveteen: Worker rebuilt in ${Math.round(performance.now() - started)} ms`,
          );
        }
        // Counted even when the Worker is kept: a document without client code shows a style edit
        // only by reloading.
        const count = revision.build + 1;
        const dataMayDiffer =
          replaced &&
          [...unapplied].some((path) => !stylesOrComponent.test(path));
        revision = {
          build: count,
          data: dataMayDiffer ? count : revision.data,
        };
        unapplied.clear();
      } catch (error) {
        revision = { ...revision, error: describe(error) };
        console.error(`velveteen: build failed\n${revision.error}`);
      }
      front.publish(revision);
      return revision;
    }

    // Callers share one rebuild, which starts after they ask, so it cannot miss their edit.
    let running: Promise<Revision> = Promise.resolve(revision);
    let queued: Promise<Revision> | undefined;
    const current = () =>
      (queued ??= running.then(() => {
        queued = undefined;
        running = rebuild();
        return running;
      }));

    const shell = (
      (await import(join(clientDirectory, "shell.html"))) as {
        default: Bun.HTMLBundle;
      }
    ).default;
    const front = serveFront({
      hostname: options.hostname,
      port,
      upstream: wrangler.url,
      shell,
      current,
      revision,
    });
    process.send?.({ url: `${publicOrigin}/` });

    for (;;) {
      await current();
      await Bun.sleep(pollMilliseconds);
    }
  }
}

const [serialized] = process.argv.slice(2);
if (!serialized) throw new Error("velveteen's development host takes options");
try {
  await run(JSON.parse(serialized) as HostOptions);
} catch (error) {
  console.error(`velveteen: ${describe(error)}`);
  process.exit(1);
}
