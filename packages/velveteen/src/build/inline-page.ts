import { resolve } from "node:path";

/** What {@link buildInlinePage} is given. */
export type InlinePageOptions = {
  /** The absolute path of the browser entry, which mounts itself into `#root`. */
  entry: string;
  /** The document's title. */
  title: string;
  /** Styles placed after every stylesheet the entry imports. */
  styles?: string;
  /**
   * The Bun plugins the build runs, in order. This module imports no Svelte compiler, so a caller
   * whose entry imports a component passes one, such as `createSveltePlugin` from `./compiler`.
   */
  plugins?: readonly Bun.BunPlugin[];
};

/** One self-contained HTML document. */
export type InlinePage = {
  /** The whole document: inline script and styles, with nothing to load beside it. */
  readonly html: string;
  /** `sha256:` and the 64 hex digits of the digest of `html` as UTF-8. */
  readonly contentDigest: string;
  /** The absolute path of every file the build read. */
  readonly inputs: readonly string[];
};

/**
 * Bundle a browser entry into one HTML document whose script and styles are inline, such as the
 * page of an MCP App, which a host shows under a policy that lets it load nothing.
 *
 * The build fails when it makes more than one script or any other file, because one document cannot
 * carry it. The helpers are inside the function so that its own text is all the code that shapes a
 * page: a caller that caches pages can key them by it.
 */
export async function buildInlinePage(
  options: InlinePageOptions,
): Promise<InlinePage> {
  // An end tag matches in any case, so the escapes do too.
  const inlineScript = (code: string) =>
    code.replace(/<\/(script)/gi, "<\\/$1").replaceAll("<!--", "<\\!--");
  const inlineStyle = (css: string) => css.replace(/<\/(style)/gi, "<\\/$1");
  const escapeText = (text: string) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

  const result = await Bun.build({
    entrypoints: [options.entry],
    target: "browser",
    format: "esm",
    minify: true,
    metafile: true,
    conditions: ["browser", "svelte"],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [...(options.plugins ?? [])],
  });
  if (!result.success) {
    throw new AggregateError(
      result.logs,
      `The ${options.title} page did not build`,
    );
  }
  const scripts = result.outputs.filter(
    (output) => output.kind === "entry-point",
  );
  const stylesheets = result.outputs.filter((output) =>
    output.path.endsWith(".css"),
  );
  const others = result.outputs.filter(
    (output) => !scripts.includes(output) && !stylesheets.includes(output),
  );
  const [script] = scripts;
  if (script === undefined || scripts.length > 1 || others.length > 0) {
    throw new AggregateError(
      result.logs,
      `The ${options.title} page did not build into one script: it produced ${result.outputs
        .map((output) => `${output.kind} ${output.path}`)
        .join(", ")}`,
    );
  }
  const code = await script.text();
  const builtStyles = await Promise.all(
    stylesheets.map((output) => output.text()),
  );
  const styles = [...builtStyles, options.styles ?? ""]
    .filter((css) => css !== "")
    .join("\n");
  const html = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeText(options.title)}</title><style>${inlineStyle(styles)}</style><div id="root"></div><script type="module">${inlineScript(code)}</script>`;
  return {
    html,
    contentDigest: `sha256:${new Bun.CryptoHasher("sha256").update(html).digest("hex")}`,
    // The metafile names inputs relative to the working directory the build ran in.
    inputs: Object.keys(result.metafile?.inputs ?? {}).map((path) =>
      resolve(path),
    ),
  };
}
