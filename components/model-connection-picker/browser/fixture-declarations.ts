/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092). Each is one consumer of the model connection picker: an
 * installed home that can change things, and a hosted view that only reads (COR-3219). The Worker
 * list has an installed health view and a hosted environment view with fewer permissions
 * (COR-3237).
 */
export const appFixtureDeclarations = {
  'model-connection-installed': ['assertion'],
  'model-connection-hosted': ['assertion'],
  'worker-capabilities-installed': ['assertion'],
  'worker-capabilities-hosted': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
