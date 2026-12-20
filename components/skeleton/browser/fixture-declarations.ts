/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  skeleton: ['assertion'],
  'skeleton-table': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
