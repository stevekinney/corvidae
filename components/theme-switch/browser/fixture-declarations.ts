/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  'theme-switch': ['assertion', 'every-value', 'invalid', 'stretched'],
} as const satisfies Record<string, readonly string[]>;
