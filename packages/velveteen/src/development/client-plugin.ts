/**
 * The plugin Bun's development server loads for the browser bundle. It compiles Svelte for hot
 * updates and resolves packages that publish a `svelte` export condition the way the production
 * browser build does, because the development server takes no export conditions of its own.
 *
 * The resolver names exactly those packages in its filter. In Bun 1.4.4 a resolver whose filter
 * matches other imports and returns nothing for them breaks later hot updates.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { createSveltePlugin } from "../compiler/index.ts";

const conditions = new Set([
  "browser",
  "svelte",
  "development",
  "import",
  "default",
]);

function matchTarget(target: unknown): string | undefined {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const candidate of target) {
      const match = matchTarget(candidate);
      if (match) return match;
    }
  } else if (typeof target === "object" && target !== null) {
    for (const [condition, value] of Object.entries(target)) {
      if (!conditions.has(condition)) continue;
      const match = matchTarget(value);
      if (match) return match;
    }
  }
  return undefined;
}

/** Follow a package's `exports` for one subpath, such as `.` or `./button`. */
export function resolveExport(
  exports: unknown,
  subpath: string,
): string | undefined {
  const isSubpathMap =
    typeof exports === "object" &&
    exports !== null &&
    !Array.isArray(exports) &&
    Object.keys(exports).every((key) => key.startsWith("."));
  const map = (isSubpathMap ? exports : { ".": exports }) as Record<
    string,
    unknown
  >;
  if (Object.hasOwn(map, subpath)) return matchTarget(map[subpath]);
  const patterns = Object.keys(map)
    .filter((key) => key.includes("*"))
    .toSorted((left, right) => right.indexOf("*") - left.indexOf("*"));
  for (const pattern of patterns) {
    const [prefix = "", suffix = ""] = pattern.split("*");
    if (
      subpath.length < prefix.length + suffix.length ||
      !subpath.startsWith(prefix) ||
      !subpath.endsWith(suffix)
    )
      continue;
    const captured = subpath.slice(
      prefix.length,
      subpath.length - suffix.length,
    );
    return matchTarget(map[pattern])?.replaceAll("*", captured);
  }
  return undefined;
}

type Manifest = {
  exports?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const readManifest = (directory: string): Manifest =>
  JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as Manifest;

function findPackage(from: string, name: string): string | undefined {
  const directory = join(from, "node_modules", name);
  if (existsSync(join(directory, "package.json")))
    return realpathSync(directory);
  const parent = dirname(from);
  return parent === from ? undefined : findPackage(parent, name);
}

const publishesSvelteCondition = (manifest: Manifest) =>
  JSON.stringify(manifest.exports ?? null).includes('"svelte":');

/** The names of installed dependencies, direct or not, that publish a `svelte` condition. */
export function findConditionalPackages(projectDirectory: string): string[] {
  const names = new Set<string>();
  const visited = new Set<string>();
  const project = readManifest(projectDirectory);
  const queue = [
    {
      from: projectDirectory,
      dependencies: { ...project.dependencies, ...project.devDependencies },
    },
  ];
  for (const { from, dependencies } of queue)
    for (const name of Object.keys(dependencies)) {
      const directory = findPackage(from, name);
      if (!directory || visited.has(directory)) continue;
      visited.add(directory);
      const manifest = readManifest(directory);
      if (publishesSvelteCondition(manifest)) names.add(name);
      queue.push({
        from: directory,
        dependencies: {
          ...manifest.dependencies,
          ...manifest.peerDependencies,
        },
      });
    }
  return [...names];
}

/** Create the browser plugin for one application. */
export function createDevelopmentClientPlugin(
  projectDirectory: string,
): Bun.BunPlugin {
  // This bundle keeps modules the production build drops, such as a library's unused components.
  // The Worker build enforces warnings on what production includes.
  const svelte = createSveltePlugin({ development: true, allowWarnings: true });
  const names = findConditionalPackages(projectDirectory).map((name) =>
    name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return {
    name: "velveteen-development-client",
    setup(build) {
      void svelte.setup(build);
      if (!names.length) return;
      build.onResolve(
        { filter: new RegExp(`^(?:${names.join("|")})(?:/|$)`) },
        (args) => {
          const segments = args.path.split("/");
          const nameLength = args.path.startsWith("@") ? 2 : 1;
          const directory = findPackage(
            args.importer ? dirname(args.importer) : projectDirectory,
            segments.slice(0, nameLength).join("/"),
          );
          if (!directory) return;
          const rest = segments.slice(nameLength).join("/");
          const target = resolveExport(
            readManifest(directory).exports,
            rest ? `./${rest}` : ".",
          );
          return target
            ? { path: realpathSync(join(directory, target)) }
            : undefined;
        },
      );
    },
  };
}
