/**
 * Svelte's hot-update footer replaces a component through `module.default`, whose wrapper reads
 * the function it closed over. Once a parent has been replaced, the parent renders a wrapper from a
 * newer evaluation of its child, and a later update of the child no longer reaches it. Keeping one
 * wrapper per module in `import.meta.hot.data` gives every importer the same component.
 *
 * A component is replaced when its compiled script changed, and when it runs again from the same
 * source, which means a module it imports changed. A new source that compiles to the same script
 * edited only styles, so the component and its state stay.
 *
 * Svelte 5.60.1 and later open the callback with `if (!module) return;`. The rewritten footer
 * accepts without a callback, so the guard is dropped rather than carried to block scope, where
 * it would be a top-level `return`. The `$.cleanup_styles` calls that follow it are kept.
 */
const footer =
  /if \(import\.meta\.hot\) \{\n\t(\S+) = \$\.hmr\(\1\);\n\n\timport\.meta\.hot\.accept\(\(module\) => \{\n(?:\t\tif \(!module\) return;\n\n)?([\s\S]*?)\t\t\1\[\$\.HMR\]\.update\(module\.default\);\n\t\}\);\n\}/;

/** Keep one hot-update wrapper for a compiled client component. */
export function stableHotUpdate(
  code: string,
  source: string,
  filename: string,
): string {
  if (!code.includes("import.meta.hot.accept(")) return code;
  const script = JSON.stringify(String(Bun.hash(code)));
  const version = JSON.stringify(String(Bun.hash(source)));
  const rewritten = code.replace(
    footer,
    (_footer, name: string, cleanup: string) => `if (import.meta.hot) {
\t${name} = $.hmr(${name});
${cleanup}\tconst previous = import.meta.hot.data.component;
\tif (previous) {
\t\tif (import.meta.hot.data.script !== ${script} || import.meta.hot.data.version === ${version}) previous[$.HMR].update(${name});
\t\t${name} = previous;
\t} else import.meta.hot.data.component = ${name};
\timport.meta.hot.data.script = ${script};
\timport.meta.hot.data.version = ${version};
\timport.meta.hot.accept();
}`,
  );
  if (rewritten === code)
    throw new Error(
      `Svelte's hot-update code in ${filename} is not the shape Velveteen rewrites`,
    );
  return rewritten;
}
