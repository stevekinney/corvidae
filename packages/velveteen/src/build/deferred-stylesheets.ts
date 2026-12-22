import { join, resolve } from "node:path";

// Bun includes CSS across dynamic imports in the importing entry's cssBundle.
// Walk only static edges from each entry, including every route wrapper. A sheet
// needed by any initial render stays in the normal route cascade.
function groups(metadata: Bun.BuildMetafile, entries: string[]) {
  const { inputs } = metadata;
  const roots = new Set(entries.map((path) => resolve(path)));
  const eager = new Set<string>();
  const lazy = new Set<string>();
  const owners = new Map<string, string[]>();
  function visit(path: string, seen: Set<string>) {
    if (seen.has(path)) return;
    seen.add(path);
    for (const edge of inputs[path]?.imports ?? []) {
      if (edge.kind === "dynamic-import") {
        if (edge.entryPoint) lazy.add(edge.entryPoint);
      } else if (!edge.external) visit(edge.path, seen);
    }
  }
  // CSS Modules retain their class exports. Their transitive @imports must
  // stay CSS even if the same path is imported directly by lazy JavaScript.
  for (const path of Object.keys(inputs))
    if (roots.has(resolve(path)) || path.endsWith(".module.css"))
      visit(path, eager);
  for (const entry of lazy) {
    const seen = new Set<string>();
    visit(entry, seen);
    for (const path of seen) {
      if (eager.has(path) || !path.endsWith(".css")) continue;
      const list = owners.get(path) ?? [];
      list.push(entry);
      owners.set(path, list);
    }
  }
  // Only replace side-effect imports from JavaScript. Leave CSS @imports
  // inside their parent so media conditions, layers and asset URLs survive.
  const direct = new Set<string>();
  for (const input of Object.values(inputs)) {
    for (const edge of input.imports)
      if (edge.kind === "import-statement") direct.add(edge.path);
  }
  const result = new Map<string, string[]>();
  for (const [path, list] of owners) {
    if (!direct.has(path)) continue;
    const key = JSON.stringify(list);
    const group = result.get(key) ?? [];
    group.push(resolve(path));
    result.set(key, group);
  }
  return [...result.values()];
}

export async function buildBrowser(
  config: Bun.BuildConfig,
  wrappers: string,
  defer: boolean,
) {
  if (!defer) return { browserBuild: await Bun.build(config) };
  const probe = { ...config };
  delete probe.outdir;
  const analysis = await Bun.build(probe);
  if (!analysis.success || analysis.logs.length)
    throw new AggregateError(
      analysis.logs,
      "Browser stylesheet analysis failed",
    );
  const files = { ...config.files };
  const sources = new Map<string, string[]>();
  for (const paths of groups(analysis.metafile!, config.entrypoints)) {
    const entry = join(wrappers, `lazy-${sources.size}.css`);
    sources.set(entry, paths);
    files[entry] = paths
      .map((path) => `@import ${JSON.stringify(path)};`)
      .join("\n");
  }
  if (!sources.size) return { browserBuild: await Bun.build(config) };
  const virtual: Bun.BunPlugin = {
    name: "velveteen-component-css",
    setup(build) {
      build.onResolve({ filter: /\.svelte\.velveteen\.css$/ }, ({ path }) => ({
        path,
      }));
    },
  };
  const deferred = await Bun.build({
    ...config,
    plugins: [virtual, ...(config.plugins ?? [])],
    files,
    entrypoints: [...sources.keys()],
    naming: {
      entry: "deferred/[name]-[hash].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
  });
  if (!deferred.success || deferred.logs.length)
    throw new AggregateError(deferred.logs, "Deferred stylesheet build failed");
  // One shared ESM dependency per group. Waiting in the module keeps the
  // feature's import promise pending until its stylesheet can be applied.
  const modules = new Map<string, string>();
  const runtime = resolve(import.meta.dir, "../client/styles.ts");
  for (const [file, output] of Object.entries(deferred.metafile!.outputs)) {
    if (!output.entryPoint) continue;
    const entry = resolve(output.entryPoint);
    const paths = sources.get(entry);
    if (!paths) continue;
    const url = config.publicPath + file.replace(/^\.\//, "");
    const module = entry + ".js";
    files[module] =
      `import { ensureStylesheets } from ${JSON.stringify(runtime)};
      await ensureStylesheets([${JSON.stringify(url)}], new AbortController().signal);`;
    for (const path of paths) modules.set(path, module);
  }
  // Redirect the import edge, not the CSS loader. A package with sideEffects
  // limited to CSS can discard JavaScript generated at the original path.
  const imports = new Map<string, Map<string, string>>();
  for (const [path, input] of Object.entries(analysis.metafile!.inputs)) {
    for (const edge of input.imports) {
      if (edge.kind !== "import-statement" || !edge.original) continue;
      const module = modules.get(resolve(edge.path));
      if (!module) continue;
      const importer = resolve(path);
      const redirects = imports.get(importer) ?? new Map<string, string>();
      redirects.set(edge.original, module);
      imports.set(importer, redirects);
    }
  }
  const specifiers = new Set(
    [...imports.values()].flatMap((edges) => [...edges.keys()]),
  );
  const filter = new RegExp(
    "^(" +
      [...specifiers].map((value) => RegExp.escape(value)).join("|") +
      ")$",
  );
  const plugin: Bun.BunPlugin = {
    name: "velveteen-deferred-styles",
    setup(build) {
      build.onResolve({ filter }, ({ importer, path, kind }) => {
        if (kind !== "import-statement") return;
        const module = imports.get(importer)?.get(path);
        if (module) return { path: module, namespace: "file" };
      });
    },
  };
  return {
    browserBuild: await Bun.build({
      ...config,
      files,
      plugins: [plugin, ...(config.plugins ?? [])],
    }),
    deferred,
  };
}
