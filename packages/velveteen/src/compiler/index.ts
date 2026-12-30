import {
  compile,
  compileModule,
  parse,
  type CompileOptions,
  type CompileResult,
  type ModuleCompileOptions,
} from "svelte/compiler";
import ts from "typescript";
import remapping from "@jridgewell/remapping";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { stableHotUpdate } from "./hot-update.ts";

export type CompilationTarget = "client" | "server";

export type CompiledAsset = {
  code: string;
  map: string | null;
  css: { code: string; map: string | null } | null;
  warnings: readonly unknown[];
  dependencies: readonly string[];
};

const mapText = (map: unknown): string | null => {
  if (!map) return null;
  return typeof map === "string" ? map : JSON.stringify(map);
};

const resultToAsset = (result: CompileResult): CompiledAsset => ({
  code: result.js.code,
  map: mapText(result.js.map),
  css: result.css
    ? { code: result.css.code, map: mapText(result.css.map) }
    : null,
  warnings: result.warnings,
  dependencies: [],
});

/** Compile a Svelte component for either the browser or a DOM-free SSR graph. */
export function compileComponent(
  source: string,
  options: Omit<CompileOptions, "generate"> & {
    filename: string;
    target?: CompilationTarget;
  },
): CompiledAsset {
  const { target = "client", ...compilerOptions } = options;
  return resultToAsset(
    compile(source, {
      ...compilerOptions,
      filename: options.filename,
      generate: target,
      css: compilerOptions.css ?? "external",
    }),
  );
}

/**
 * Compile a `.svelte.ts`/`.svelte.js` rune module. TypeScript is erased before
 * Svelte sees the module so rune calls remain available to the rune compiler.
 */
export function compileRuneModule(
  source: string,
  options: Omit<ModuleCompileOptions, "generate"> & {
    filename: string;
    target?: CompilationTarget;
  },
): CompiledAsset {
  const { target = "client", ...compilerOptions } = options;
  const transpiled = options.filename.endsWith(".ts")
    ? ts.transpileModule(source, {
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          sourceMap: true,
          inlineSources: true,
          verbatimModuleSyntax: true,
        },
        fileName: options.filename,
      })
    : { outputText: source, sourceMapText: undefined };
  const asset = resultToAsset(
    compileModule(transpiled.outputText, {
      ...compilerOptions,
      filename: options.filename,
      generate: target,
    }),
  );
  if (asset.map && transpiled.sourceMapText)
    asset.map = JSON.stringify(
      remapping(
        [JSON.parse(asset.map), JSON.parse(transpiled.sourceMapText)],
        () => null,
      ),
    );
  return asset;
}

/** Return compiler diagnostics without throwing, useful to development clients. */
export function diagnoseComponent(
  source: string,
  options: Parameters<typeof compileComponent>[1],
): { ok: true; result: CompiledAsset } | { ok: false; error: unknown } {
  try {
    return { ok: true, result: compileComponent(source, options) };
  } catch (error) {
    return { ok: false, error };
  }
}

type VirtualStyle = {
  code: string;
  map: string | null;
  resolveDirectory: string;
};

export type SvelteCompilerPluginOptions = {
  observeSource?: ((path: string, source: string) => void) | undefined;
  sourceOverrides?: ReadonlyMap<string, string> | undefined;
  development?: boolean;
  target?: CompilationTarget;
  css?: "external" | "injected";
  hmr?: boolean;
  allowStyleBlock?: (filename: string) => boolean;
  filename?: (filename: string) => string;
  transformServerOutput?: (input: {
    code: string;
    path: string;
    dev: boolean;
  }) => string;
  /** Reuse earlier results for unchanged sources. Pass one map to every rebuild. */
  cache?: CompileCache | undefined;
  /**
   * Compile modules that raise warnings instead of failing. For a bundle that also compiles
   * modules a production build drops, beside another build that enforces warnings.
   */
  allowWarnings?: boolean;
};

/** Compiled results by source file and compiler settings, for repeated builds in one process. */
export type CompileCache = Map<
  string,
  { source: string; asset: CompiledAsset }
>;

function cached(
  cache: CompileCache | undefined,
  key: string,
  source: string,
  compileSource: () => CompiledAsset,
): CompiledAsset {
  const previous = cache?.get(key);
  if (previous?.source === source) return previous.asset;
  const asset = compileSource();
  cache?.set(key, { source, asset });
  return asset;
}

/** Return whether a component owns a style block, using Svelte's parser. */
export function hasAuthoredStyleBlock(source: string): boolean {
  return Boolean(parse(source, { modern: true }).css);
}

/**
 * Point a bundle's maps at the authored modules. Bun indexes the code a plugin returns and ignores
 * the map that code carries, so the compiler's maps are composed into the written ones afterwards.
 */
async function composeSourceMaps(
  outputs: readonly Bun.BuildArtifact[],
  compiled: ReadonlyMap<string, string>,
  outputDirectory: string,
): Promise<void> {
  for (const output of outputs) {
    if (output.kind !== "sourcemap") continue;
    const bundled = await output.text();
    let composesAny = false;
    const composed = remapping(bundled, (source, context) => {
      // Depth 1 is the bundle's own sources, which Bun names from the output directory even for
      // a nested map; a compiler map names its module again below that.
      const map =
        context.depth === 1
          ? compiled.get(resolve(outputDirectory, source))
          : undefined;
      composesAny ||= map !== undefined;
      return map ?? null;
    });
    if (composesAny)
      await writeFile(
        output.path,
        JSON.stringify({
          // Keeps what the composition does not model, such as Bun's debug identifier.
          ...JSON.parse(bundled),
          ...JSON.parse(composed.toString()),
        }),
      );
  }
}

/** Create the Bun plugin used by browser and server builds. */
export function createSveltePlugin(options: SvelteCompilerPluginOptions = {}) {
  const styles = new Map<string, VirtualStyle>();
  const sourceMapMarker = String.fromCharCode(35);
  const plugin: Bun.BunPlugin = {
    name: "velveteen-svelte",
    setup(build) {
      const maps = new Map<string, string>();
      // Only written maps can be rewritten: without `outdir`, outputs are read-only blobs whose
      // paths are relative, and the development server's plugin context has no configuration.
      const outputDirectory = build.config?.outdir;
      if (outputDirectory)
        build.onEnd((output) =>
          composeSourceMaps(output.outputs, maps, outputDirectory),
        );
      build.onResolve({ filter: /^\0velveteen-style:/ }, (args) => ({
        path: `${args.path.slice("\0velveteen-style:".length)}.velveteen.css`,
        namespace: "file",
      }));
      build.onLoad(
        { filter: /\.svelte\.velveteen\.css$/, namespace: "file" },
        (args) => {
          const style = styles.get(args.path);
          if (!style) return;
          return {
            contents: style.code,
            loader: "css",
            resolveDir: style.resolveDirectory,
          };
        },
      );
      build.onLoad({ filter: /\.svelte$/ }, async (args) => {
        const source =
          options.sourceOverrides?.get(args.path) ??
          (await Bun.file(args.path).text());
        options.observeSource?.(args.path, source);
        if (
          options.allowStyleBlock &&
          hasAuthoredStyleBlock(source) &&
          !options.allowStyleBlock(args.path)
        )
          throw new Error(
            `Svelte style blocks are not allowed in ${args.path}`,
          );
        const filename = options.filename?.(args.path) ?? args.path;
        const development = options.development ?? false;
        const target = options.target ?? "client";
        const css = options.css ?? "external";
        const hmr = options.hmr ?? development;
        const result = cached(
          options.cache,
          JSON.stringify([args.path, filename, target, development, hmr, css]),
          source,
          () =>
            compileComponent(source, {
              filename,
              target,
              dev: development,
              hmr,
              css,
            }),
        );
        if (result.warnings.length && !options.allowWarnings)
          throw new Error(
            `Svelte compiler warnings in ${args.path}: ${JSON.stringify(result.warnings)}`,
          );
        const transformed =
          target === "server" && options.transformServerOutput
            ? options.transformServerOutput({
                code: result.code,
                path: args.path,
                dev: development,
              })
            : target === "client" && hmr
              ? stableHotUpdate(result.code, source, args.path)
              : result.code;
        if (result.map) maps.set(args.path, result.map);
        const sourceMap = result.map
          ? `\n//${sourceMapMarker} sourceMappingURL=data:application/json;base64,${Buffer.from(result.map).toString("base64")}`
          : "";
        if (!result.css || target === "server" || css === "injected")
          return { contents: transformed + sourceMap, loader: "js" };
        const stylePath = `\0velveteen-style:${args.path}`;
        styles.set(`${args.path}.velveteen.css`, {
          ...result.css,
          resolveDirectory: dirname(args.path),
        });
        return {
          contents: `${transformed}\nimport ${JSON.stringify(stylePath)};${sourceMap}`,
          loader: "js",
        };
      });
      build.onLoad({ filter: /\.svelte\.[jt]s$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        const filename = options.filename?.(args.path) ?? args.path;
        const target = options.target ?? "client";
        const development = options.development ?? false;
        const result = cached(
          options.cache,
          JSON.stringify([args.path, filename, target, development]),
          source,
          () =>
            compileRuneModule(source, {
              filename,
              target,
              dev: development,
            }),
        );
        if (result.warnings.length && !options.allowWarnings)
          throw new Error(
            `Svelte compiler warnings in ${args.path}: ${JSON.stringify(result.warnings)}`,
          );
        if (result.map) maps.set(args.path, result.map);
        const sourceMap = result.map
          ? `\n//${sourceMapMarker} sourceMappingURL=data:application/json;base64,${Buffer.from(result.map).toString("base64")}`
          : "";
        return { contents: result.code + sourceMap, loader: "js" };
      });
    },
  };
  return plugin;
}
