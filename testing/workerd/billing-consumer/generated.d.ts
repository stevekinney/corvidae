// What `build.ts` generates, so that the Worker type-checks before the first build.
declare module '*/velveteen-manifest.js' {
  export const manifest: import('@lostgradient/velveteen/server').ApplicationOptions['generation']['manifest'];
}

declare module '*/velveteen-registry.js' {
  export const registry: import('@lostgradient/velveteen/server').ApplicationOptions['registry'];
}
