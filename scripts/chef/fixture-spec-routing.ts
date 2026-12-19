import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Group = 'aggregate' | 'chat' | 'editor' | 'terminal';

/** Independent pilot specs run in their package; migrated specs belong to the aggregate shards. */
export function routeFixtureSpecs(
  specs: readonly string[],
  moved: ReadonlySet<string>,
): Record<Group, string[]> {
  const groups: Record<Group, string[]> = { aggregate: [], chat: [], editor: [], terminal: [] };
  for (const spec of specs) {
    const owner = /^components\/(chat|editor|terminal)\/browser\/tests\//u.exec(spec)?.[1] as
      Group | undefined;
    groups[
      owner !== undefined && !moved.has(spec) && !spec.endsWith('/components-sweep.playwright.ts')
        ? owner
        : 'aggregate'
    ].push(spec);
  }
  return groups;
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '../..');
  const files = JSON.parse(
    readFileSync(resolve(root, 'packages/component-tooling/browser-file-placement.json'), 'utf8'),
  ) as { files: Record<string, string> };
  const placement = JSON.parse(
    readFileSync(resolve(root, 'packages/component-tooling/browser-spec-placement.json'), 'utf8'),
  ) as { splitSpecs?: Record<string, string> };
  const moved = new Set([
    ...Object.values(files.files),
    ...Object.values(placement.splitSpecs ?? {}),
  ]);
  process.stdout.write(`${JSON.stringify(routeFixtureSpecs(Bun.argv.slice(2), moved))}\n`);
}
