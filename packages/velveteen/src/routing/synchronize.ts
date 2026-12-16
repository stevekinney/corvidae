import { watch, type FSWatcher } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { changedPaths, takeSnapshot } from "../development/watch.ts";
import { generateRouteTypes } from "../types/index.ts";
import { buildRouteManifest, createClientManifest } from "./index.ts";
import type { ClientRouteManifest, RouteManifest } from "./manifest-types.ts";

export type RoutePublication = {
  manifest: RouteManifest;
  client: ClientRouteManifest;
};

/** The development server's poll interval (`development/host.ts`). */
const pollMilliseconds = 100;

/** Rescan file changes serially, regenerate types, then synchronously publish one manifest. */
export async function synchronizeRoutes(options: {
  routesDirectory: string;
  typesDirectory: string;
  publish: (publication: RoutePublication) => void;
  onError: (error: unknown) => void;
  /** Internal: replaces `node:fs.watch`, so a test can inject a watcher that drops changes. */
  watch?: (
    path: string,
    options: { recursive: true },
    listener: () => void,
  ) => Pick<FSWatcher, "close" | "on">;
}) {
  const routesDirectory = resolve(options.routesDirectory);
  const typesDirectory = resolve(options.typesDirectory);
  const nested = relative(routesDirectory, typesDirectory);
  if (
    !nested ||
    (!isAbsolute(nested) && nested !== ".." && !nested.startsWith("../"))
  ) {
    throw new Error(
      "Generated types must be outside the watched routes directory",
    );
  }

  let current: RoutePublication | undefined;
  let closed = false;
  let pending = Promise.resolve();
  /** Whether `cause` names a path under the routes directory that vanished during a scan. */
  const vanishedDuringScan = (cause: unknown) => {
    if (
      !(cause instanceof Error) ||
      !("code" in cause) ||
      cause.code !== "ENOENT" ||
      !("path" in cause) ||
      typeof cause.path !== "string"
    )
      return false;
    const missing = relative(
      routesDirectory,
      resolve(routesDirectory, cause.path),
    );
    return (
      missing !== "" &&
      !isAbsolute(missing) &&
      missing !== ".." &&
      !missing.startsWith("../")
    );
  };
  const scan = async () => {
    try {
      return await buildRouteManifest(routesDirectory);
    } catch (cause) {
      // A recursive scan can observe a child directory just before a rename or removal.
      if (vanishedDuringScan(cause)) return buildRouteManifest(routesDirectory);
      throw cause;
    }
  };
  const update = async () => {
    if (closed) return;
    // Discovery validates the whole candidate before any declarations or consumer changes.
    const manifest = await scan();
    const client = createClientManifest(manifest);
    await generateRouteTypes(manifest, { outputDirectory: typesDirectory });
    if (closed) return;
    const publication = { manifest, client };
    options.publish(publication);
    current = publication;
  };
  // A removal still in progress (`rm -r` of a nested tree) can outlast the scan's one retry. Once
  // started, the synchronizer treats that as a tree still changing: the next poll rescans it, and
  // only a vanishing that persists that many polls in a row is reported.
  const deferralLimit = 3;
  let deferrals = 0;
  let rescan = false;
  const reconcile = async () => {
    try {
      await update();
      deferrals = 0;
    } catch (error) {
      if (vanishedDuringScan(error) && deferrals < deferralLimit) {
        deferrals += 1;
        rescan = true;
      } else {
        deferrals = 0;
        options.onError(error);
      }
    }
  };
  const schedule = () => {
    pending = pending.then(reconcile);
  };
  // Bun's recursive `fs.watch` can drop events, so snapshots of the directory are polled as well.
  // A change either one sees goes through the same serial chain, so publications stay in order.
  // The snapshot precedes the subscription: nothing is awaited between subscribing and starting the
  // initial update, so an event cannot chain onto a placeholder that the initial update replaces.
  let applied = await takeSnapshot(routesDirectory, []);
  // Subscribe before the initial scan so changes during discovery cannot be lost.
  const watcher = (options.watch ?? watch)(
    routesDirectory,
    { recursive: true },
    schedule,
  );
  watcher.on("error", options.onError);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async () => {
    timer = undefined;
    if (closed) return;
    const next = await takeSnapshot(routesDirectory, []);
    if (closed) return;
    if (rescan || changedPaths(applied, next).length) {
      rescan = false;
      applied = next;
      schedule();
    }
    timer = setTimeout(poll, pollMilliseconds);
  };
  const stopPolling = () => clearTimeout(timer);
  pending = update();
  try {
    await pending;
  } catch (error) {
    closed = true;
    watcher.close();
    throw error;
  }
  timer = setTimeout(poll, pollMilliseconds);

  return {
    get current() {
      return current!;
    },
    async close() {
      closed = true;
      stopPolling();
      watcher.close();
      await pending;
    },
  };
}
