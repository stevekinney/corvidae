import type { ComponentMatrix } from './component-matrix-axes.ts';

type ExampleModuleLoaders = {
  component: () => Promise<unknown>;
  scenarios: Readonly<Record<string, () => Promise<unknown>>>;
  /** The variant-by-size grid its schema allows, worked out at build time; null for none. */
  matrix?: ComponentMatrix | null;
};

/** Populated by the browser build. Server documents render the featured example separately. */
export const exampleLoaders: Readonly<Record<string, ExampleModuleLoaders>> = {};
