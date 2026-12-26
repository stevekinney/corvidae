// Svelte 5 ambient types for `.svelte` module resolution under plain tsc.
declare module '*.svelte' {
  import type { Component } from 'svelte';
  const component: Component<Record<string, unknown>>;
  export default component;
}

// TypeScript 6 defaults `noUncheckedSideEffectImports` to true, so the per-component
// `import './x.css'` statements this program reaches need a declaration to resolve against. A
// wildcard ambient module satisfies the check without any file-existence test, so a mistyped
// stylesheet path still type-checks.
declare module '*.css' {}

// The fixture bundler imports JPEGs as browser asset URLs.
declare module '*.jpg' {
  const url: string;
  export default url;
}
