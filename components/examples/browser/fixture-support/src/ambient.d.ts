// TypeScript 6 defaults `noUncheckedSideEffectImports` to true. This program
// type-checks `@lostgradient/cinder`, `@lostgradient/chat`, and `@lostgradient/editor` source directly as a `workspace:*`
// just-in-time dependency, so their own `import '../../../../../components/examples/browser/fixture-support/src/x.css'` statements have to
// resolve here too — an ambient declaration only applies to the program that
// contains it, which is why this is repeated per program rather than shared.
// Same caveat as the others: a wildcard ambient module satisfies the check
// without any file-existence test, so a mistyped stylesheet path still
// type-checks.
declare module '*.css' {}

// The fixture bundler imports JPEGs as browser asset URLs.
declare module '*.jpg' {
  const url: string;
  export default url;
}
