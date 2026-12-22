import { join, resolve } from "node:path";

// Bun includes CSS across dynamic imports in the importing entry's cssBundle.
// Walk only static edges from each entry, including every route wrapper. A sheet
// needed by any initial render stays in the normal route cascade.
function stylesheetGroups(
  metadata: Bun.BuildMetafile,
  entrypoints: string[],
  shared?: ReadonlySet<string>,
) {
  const { inputs } = metadata;
  const roots = new Set(entrypoints.map((path) => resolve(path)));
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
    if (
      roots.has(resolve(path)) ||
      shared?.has(resolve(path)) ||
      path.endsWith(".module.css")
    )
      visit(path, eager);
  // Only replace side-effect imports from JavaScript. Leave CSS @imports
  // inside their parent so media conditions, layers and asset URLs survive.
  const direct = new Set<string>();
  for (const input of Object.values(inputs)) {
    for (const edge of input.imports)
      if (edge.kind === "import-statement") direct.add(edge.path);
  }
  const sequences = new Map<string, string[]>();
  for (const entry of lazy) {
    const seen = new Set<string>();
    visit(entry, seen);
    const paths = [...seen].filter(
      (path) => direct.has(path) && !eager.has(path) && path.endsWith(".css"),
    );
    sequences.set(entry, paths);
    for (const path of paths) {
      const list = owners.get(path) ?? [];
      list.push(entry);
      owners.set(path, list);
    }
  }

  // Combine only consecutive imports in every feature that uses them.
  // A shared reset and theme may bracket a feature-specific override.
  const groups = new Map<string, string[]>();
  for (const [path, entries] of owners) {
    const previous = entries.map((entry) => {
      const paths = sequences.get(entry)!;
      return paths[paths.indexOf(path) - 1];
    });
    const prior = previous[0];
    const group =
      prior &&
      previous.every((value) => value === prior) &&
      owners.get(prior)!.length === entries.length
        ? groups.get(prior)!
        : [];
    group.push(resolve(path));
    groups.set(path, group);
  }
  const order = new Map<string[], Set<string[]>>();
  for (const paths of sequences.values()) {
    const sequence = [...new Set(paths.map((path) => groups.get(path)!))];
    for (const [index, group] of sequence.entries()) {
      const later = order.get(group) ?? new Set();
      for (const next of sequence.slice(index + 1)) later.add(next);
      order.set(group, later);
    }
  }
  return order;
}

export async function buildBrowser(
  config: Bun.BuildConfig,
  wrappers: string,
  defer: boolean,
  shared?: ReadonlySet<string>,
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
  const order = stylesheetGroups(
    analysis.metafile!,
    config.entrypoints,
    shared,
  );
  for (const paths of order.keys()) {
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
  const urls = new Map<string[], string>();
  for (const [file, output] of Object.entries(deferred.metafile!.outputs)) {
    if (!output.entryPoint) continue;
    const entry = resolve(output.entryPoint);
    const paths = sources.get(entry);
    if (!paths) continue;
    const url = config.publicPath + file.replace(/^\.\//, "");
    urls.set(paths, url);
  }
  for (const [entry, paths] of sources) {
    const url = urls.get(paths);
    if (!url) throw new Error("Missing deferred stylesheet output");
    const later = [...order.get(paths)!].map((group) => urls.get(group)!);
    const module = entry + ".js";
    files[module] =
      `import { ensureStylesheets } from ${JSON.stringify(runtime)};
      await ensureStylesheets([${JSON.stringify(url)}], new AbortController().signal, ${JSON.stringify(later)});`;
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
