import { ownSuiteOf } from '../../testing/testing/src/browser/own-suite-specs.ts';

type Group = 'aggregate' | 'chat' | 'editor' | 'terminal';

const FIXTURE_SPEC =
  /^(?:components|packages)\/[^/]+\/browser\/tests\/.+\.(?:spec|playwright)\.ts$/u;

/**
 * Groups spec paths by the Playwright configuration that runs them. Throws for a path none of them
 * runs, because Playwright drops it without a word when another path in the list matches.
 */
export function routeFixtureSpecs(specs: readonly string[]): Record<Group, string[]> {
  const groups: Record<Group, string[]> = { aggregate: [], chat: [], editor: [], terminal: [] };
  const refused: string[] = [];
  for (const spec of specs) {
    const owner = ownSuiteOf(spec);
    if (owner === 'credentials' || !FIXTURE_SPEC.test(spec)) refused.push(spec);
    else groups[owner ?? 'aggregate'].push(spec);
  }
  if (refused.length > 0) throw new Error(`No targeted browser run covers: ${refused.join(', ')}`);
  return groups;
}

if (import.meta.main) {
  const specs = Bun.argv.slice(2);
  const missing: string[] = [];
  for (const spec of specs) if (!(await Bun.file(spec).exists())) missing.push(spec);
  if (missing.length > 0) throw new Error(`No such spec: ${missing.join(', ')}`);
  process.stdout.write(`${JSON.stringify(routeFixtureSpecs(specs))}\n`);
}
