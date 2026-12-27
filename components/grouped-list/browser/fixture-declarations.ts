/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  'grouped-list-danger-action': ['assertion'],
  'grouped-list-figures': ['assertion'],
  'grouped-list-more': ['assertion'],
  'grouped-list-settings': ['assertion'],
  'grouped-list-time-led': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
