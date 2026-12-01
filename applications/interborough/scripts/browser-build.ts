/**
 * Bun's `unwasm` condition exposes WebAssembly modules (Shiki's Oniguruma engine) as imports.
 * Bun emits each binary as an asset, and the module's default export instantiates it from that
 * asset's URL, which is the shape consumers of the condition expect.
 */
export const wasmPlugin: Bun.BunPlugin = {
  name: 'browser-wasm',
  setup(builder) {
    builder.onLoad({ filter: /\.wasm$/, namespace: 'file' }, ({ path }) => ({
      loader: 'js',
      contents: `import url from ${JSON.stringify(`wasm-asset:${path}`)};
export default (imports) => WebAssembly.instantiateStreaming(fetch(url), imports);`,
    }));
    builder.onResolve({ filter: /^wasm-asset:/ }, ({ path }) => ({
      // Keep the binary and its JavaScript module distinct in Bun's module graph.
      path: `${path.slice('wasm-asset:'.length)}.binary.wasm`,
      namespace: 'wasm-asset',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'wasm-asset' }, async ({ path }) => ({
      contents: await Bun.file(path.slice(0, -'.binary.wasm'.length)).bytes(),
      loader: 'file',
    }));
  },
};

/**
 * The export condition that tells `@lostgradient/chat` this build names its own highlighter.
 *
 * Without it Chat falls back to Cinder's highlighter over Shiki's complete registries, whose lookup
 * tables make a bundler emit every grammar and theme Shiki ships. Every Chat in the console passes
 * `codeHighlighter` (`src/lib/code-highlighter.ts`), so the browser graphs set the condition and
 * never reach those registries.
 */
export const EXPLICIT_CODE_HIGHLIGHTER_CONDITION = 'explicit-code-highlighter';
