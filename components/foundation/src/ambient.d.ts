// TypeScript 6 defaults `noUncheckedSideEffectImports` to true, so the `import './x.css'` statements
// this program reaches need a declaration to resolve against.
declare module '*.css' {}
