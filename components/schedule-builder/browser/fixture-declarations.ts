/**
 * The application fixtures in `fixtures/`, by component, that every package's browser suite
 * serves and this one owns (COR-2092).
 */
export const appFixtureDeclarations = {
  'schedule-builder': [
    'assertion',
    'calendar-interval',
    'calendar-interval-invalid',
    'after-completion',
    'after-completion-words',
  ],
} as const satisfies Record<string, readonly string[]>;
