import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  BrowserNode,
  ProductionGraphOptions,
  ProductionManifest,
} from "./manifest-types.ts";
import { publicAssetUrl } from "./paths.ts";
import { unmatchedRoute } from "../data/errors.ts";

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
type ComponentRole = "layout" | "page" | "error";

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

/** What a document or navigation links: each route's page, and every error page it can render. */
export function routeStylesheets(
  options: ProductionGraphOptions,
  nodes: Record<string, BrowserNode>,
  shared: SharedStylesheets,
): Pick<ProductionManifest, "routes" | "unmatchedStylesheets"> {
  // The hot-updating browser bundle owns its styles. Built ones would outlive an edit.
  if (options.hotUpdates)
    return {
      routes: Object.fromEntries(
        options.manifest.routes.map((route) => [route.id, { stylesheets: [] }]),
      ),
    };
  const sheets = (index: number | null | undefined, role: ComponentRole) =>
    index === null || index === undefined
      ? []
      : (nodes[String(index)]?.[role]?.stylesheets ?? []);
  // A later component can be the first to use the shared sheet, which still applies first.
  const ordered = (urls: string[]) => {
    const styles = new Set(urls);
    const first = shared && styles.delete(shared.url) ? [shared.url] : [];
    return [...first, ...styles];
  };
  const layouts = (indexes: Array<number | null>) =>
    indexes.flatMap((index) => sheets(index, "layout"));
  const unmatched = unmatchedRoute(options.manifest);
  return {
    routes: Object.fromEntries(
      options.manifest.routes.map((route) => [
        route.id,
        {
          stylesheets: ordered([
            ...layouts(route.layouts),
            ...sheets(route.leaf, "page"),
          ]),
          // An error component renders inside the layouts down to its own level, without the page.
          errorStylesheets: route.errors.map((index, position) =>
            index === null
              ? null
              : ordered([
                  ...layouts(route.layouts.slice(0, position + 1)),
                  ...sheets(index, "error"),
                ]),
          ),
        },
      ]),
    ),
    unmatchedStylesheets: ordered([
      ...layouts(unmatched.layouts),
      ...sheets(unmatched.errors[0], "error"),
    ]),
  };
}
