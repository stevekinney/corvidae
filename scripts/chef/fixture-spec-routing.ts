import { ownSuiteOf } from '../../testing/testing/src/browser/own-suite-specs.ts';

type Group = 'aggregate' | 'chat' | 'editor' | 'terminal';

/** Groups spec paths by the Playwright configuration that runs them. */
export function routeFixtureSpecs(specs: readonly string[]): Record<Group, string[]> {
  const groups: Record<Group, string[]> = { aggregate: [], chat: [], editor: [], terminal: [] };
  for (const spec of specs) {
    const owner = ownSuiteOf(spec);
    groups[owner === undefined || owner === 'credentials' ? 'aggregate' : owner].push(spec);
  }
  return groups;
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify(routeFixtureSpecs(Bun.argv.slice(2)))}\n`);
}
