export const appFixtureDeclarations = {
  'access-gate': ['assertion'],
  'button-group': ['assertion'],
  'capability-gate': ['assertion'],
  card: ['assertion'],
  'command-menu-caret-source': ['assertion', 'menu-open', 'menu-open-inline-end'],
  drawer: ['assertion'],
  kbd: ['assertion'],
  'multi-select': ['assertion'],
  tooltip: ['assertion'],
} as const satisfies Record<string, readonly string[]>;
