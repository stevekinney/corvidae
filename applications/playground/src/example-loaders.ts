type ExampleModuleLoaders = {
  component: () => Promise<unknown>;
  scenarios: Readonly<Record<string, () => Promise<unknown>>>;
};

/** Populated by the browser build. Server documents render the featured example separately. */
export const exampleLoaders: Readonly<Record<string, ExampleModuleLoaders>> = {};
