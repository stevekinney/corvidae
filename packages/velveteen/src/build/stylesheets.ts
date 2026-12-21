import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { BrowserNode, ProductionGraphOptions } from "./manifest-types.ts";
import { publicAssetUrl } from "./paths.ts";

/** Only explicitly declared, unconditional global styles can move ahead of route CSS. */
export async function buildSharedStylesheets(
  options: ProductionGraphOptions,
  wrappers: string,
  outdir: string,
  basePath: string,
) {
  if (
    options.hotUpdates ||
    options.mode === "development" ||
    !options.sharedStylesheets?.length
  )
    return;
  const sources = new Set(
    await Promise.all(
      options.sharedStylesheets.map(async (specifier) => {
        const path = await realpath(
          Bun.resolveSync(specifier, options.projectDirectory),
        );
        if (!path.endsWith(".css") || path.endsWith(".module.css"))
          throw new Error(
            `Expected a global CSS file for sharedStylesheets: ${specifier}`,
          );
        return path;
      }),
    ),
  );
  const entry = join(wrappers, "shared.css");
  const build = await Bun.build({
    target: "browser",
    entrypoints: [entry],
    files: {
      [entry]: [...sources]
        .map((path) => `@import ${JSON.stringify(path)};`)
        .join("\n"),
    },
    outdir,
    naming: {
      entry: "entries/[name]-[hash].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
    publicPath: `${basePath}/_assets/`,
    minify: true,
    metafile: true,
  });
  if (!build.success || build.logs.length)
    throw new AggregateError(build.logs, "Shared stylesheet build failed");
  const output = Object.entries(build.metafile!.outputs).find(
    ([, metadata]) =>
      metadata.entryPoint && resolve(metadata.entryPoint) === entry,
  );
  if (!output) throw new Error("Missing shared stylesheet output");
  // Bun keeps zero-byte CSS imports in the bundle's input list, including
  // imports through component entries. Scope the replacements to the browser.
  return {
    build,
    url: publicAssetUrl(basePath, "_assets/" + output[0].replace(/^\.\//, "")),
    sources,
    files: Object.fromEntries([...sources].map((source) => [source, ""])),
  };
}

type SharedStylesheets = Awaited<ReturnType<typeof buildSharedStylesheets>>;

export function entryStylesheets(
  metadata: Bun.BuildMetafile,
  bundle: string | undefined,
  basePath: string,
  shared: SharedStylesheets,
): string[] {
  if (!bundle) return [];
  const url = publicAssetUrl(
    basePath,
    "_assets/" + bundle.replace(/^\.\//, ""),
  );
  if (!shared) return [url];
  const output = metadata.outputs[bundle];
  if (!output)
    throw new Error(`Missing CSS bundle in browser metadata: ${bundle}`);
  if (
    !Object.keys(output.inputs).some((input) =>
      shared.sources.has(resolve(input)),
    )
  )
    return [url];
  return output.bytes ? [shared.url, url] : [shared.url];
}

export function routeStylesheets(
  options: ProductionGraphOptions,
  nodes: Record<string, BrowserNode>,
  shared: SharedStylesheets,
) {
  return Object.fromEntries(
    options.manifest.routes.map((route) => {
      // The hot-updating browser bundle owns its styles. Built ones would outlive an edit.
      if (options.hotUpdates) return [route.id, { stylesheets: [] }];
      const styles = new Set([
        ...route.layouts.flatMap((index) =>
          index === null
            ? []
            : (nodes[String(index)]?.layout?.stylesheets ?? []),
        ),
        ...(route.leaf === undefined
          ? []
          : (nodes[String(route.leaf)]?.page?.stylesheets ?? [])),
      ]);
      // A page can be the first consumer beneath a layout with its own local rules.
      const first = shared && styles.delete(shared.url) ? [shared.url] : [];
      return [route.id, { stylesheets: [...first, ...styles] }];
    }),
  );
}
