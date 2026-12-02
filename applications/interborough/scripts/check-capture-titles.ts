/**
 * Every showcase specification's test titles name the routes the test captures, so a route filter
 * (`--grep '/runs/:run'`) reaches every capture it asks for. A capture whose route neither its test
 * title nor the describe around it names is skipped by the filter without a word.
 *
 * This was a repository scan inside `scripts/design-review-capture.test.ts` that no local check
 * selected for a change to a specification, so it failed in hosted CI (about 10 to 16 runs in the
 * weeks before 2026-12-01). It runs from `lint:guards` so a worker meets it locally. To be
 * reviewed on 2026-12-29 and removed if it has caught nothing by then.
 *
 * `TITLES_WITHOUT_ROUTES` lists the specifications whose titles do not yet name every route they
 * capture. It only shrinks: a specification leaves it once its titles name its routes, none may
 * join it, and an entry that no longer misses a route is reported so it can be removed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { routesMissingFromTitles, SHOWCASE_SPECIFICATION_PATHS } from './design-review-capture.ts';

const applicationDirectory = join(import.meta.dir, '..');

export const TITLES_WITHOUT_ROUTES: readonly string[] = [
  'tests/e2e/shell-chrome.spec.ts',
  'tests/e2e/shell-search.spec.ts',
  'tests/e2e/schedules-list.spec.ts',
  'tests/e2e/schedules-states.spec.ts',
  'tests/e2e/schedules-edit.spec.ts',
  'tests/e2e/schedules-detail.spec.ts',
  'tests/e2e/health-overview.spec.ts',
  'tests/e2e/health-states.spec.ts',
  'tests/e2e/health-workers-states.spec.ts',
  'tests/e2e/health-storage.spec.ts',
  'tests/e2e/health-audit.spec.ts',
  'tests/e2e/health-audit-states.spec.ts',
  'tests/e2e/settings-allowed-models.spec.ts',
  'tests/e2e/first-run.spec.ts',
  'tests/e2e/home.spec.ts',
  'tests/e2e/chat-list.spec.ts',
  'tests/e2e/chat-page.spec.ts',
  'tests/e2e/chat-responsive.spec.ts',
  'tests/e2e/chat-tool-call-turn.spec.ts',
  'tests/e2e/chat-states.spec.ts',
  'tests/e2e/chat-composer-states.spec.ts',
  'tests/e2e/chat-new.spec.ts',
  'tests/e2e/chat-new-states.spec.ts',
  'tests/e2e/chat-new-workflows.spec.ts',
  'tests/e2e/agent-duplicate.spec.ts',
  'tests/e2e/agent-plugin-editing.spec.ts',
  'tests/e2e/chat-availability.spec.ts',
  'tests/e2e/chat-archive.spec.ts',
  'tests/e2e/workflow-builder-cards.spec.ts',
];

function main(): void {
  const problems: string[] = [];
  for (const specification of SHOWCASE_SPECIFICATION_PATHS) {
    const source = readFileSync(join(applicationDirectory, specification), 'utf8');
    const missing = routesMissingFromTitles(source);
    if (TITLES_WITHOUT_ROUTES.includes(specification)) {
      if (missing.length === 0)
        problems.push(
          `${specification}: its titles now name every route; remove it from TITLES_WITHOUT_ROUTES`,
        );
      continue;
    }
    for (const { title, route } of missing)
      problems.push(`${specification}: "${title}" captures ${route} without naming it in a title`);
  }
  for (const specification of TITLES_WITHOUT_ROUTES) {
    if (!SHOWCASE_SPECIFICATION_PATHS.includes(specification))
      problems.push(
        `${specification}: is on TITLES_WITHOUT_ROUTES but is not a showcase specification`,
      );
  }
  for (const problem of problems)
    process.stderr.write(`check-capture-titles - applications/interborough/${problem}\n`);
  if (problems.length > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `check-capture-titles - OK (${SHOWCASE_SPECIFICATION_PATHS.length} specifications).\n`,
  );
}

if (import.meta.main) main();
