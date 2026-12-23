/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  'event-calendar': ['assertion', 'three-days', 'nothing-listed'],
} as const satisfies Record<string, readonly string[]>;
