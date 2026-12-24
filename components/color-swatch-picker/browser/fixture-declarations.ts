/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  'color-swatch-picker': ['assertion'],
  'color-swatch-picker-two-tone': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
