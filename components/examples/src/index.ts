/**
 * `@lostgradient/examples` holds Cinder's examples and the tests that mount them, and no source
 * module imports it. Its root names the directory that holds each component's `examples/` folder.
 */
export const examplesComponentsDirectory = new URL('./components/', import.meta.url);
