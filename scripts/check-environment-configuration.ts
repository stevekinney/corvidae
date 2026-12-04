/**
 * Fail on a process environment read outside a registered boundary.
 *
 * The executable repository reads the environment only in the files `environmentBoundaries`
 * registers (`scripts/environment-configuration-policy.ts`). This was a repository-wide scan inside
 * `environment-configuration-policy.test.ts`, which no local check selected for a change elsewhere,
 * so it failed in hosted CI instead: 24 pull-request test jobs across 18 pull requests in the week
 * before 2026-12-01. It runs here, from `lint:guards`, so a worker meets it locally. To be reviewed
 * on 2026-12-29 and removed if it has caught nothing by then.
 */

import { join } from 'node:path';

import { scanEnvironmentConfigurationPolicy } from './environment-configuration-policy.ts';

async function main(): Promise<void> {
  const violations = await scanEnvironmentConfigurationPolicy(join(import.meta.dir, '..'));
  for (const { file, line, column, message } of violations)
    process.stderr.write(
      `check-environment-configuration - ${file}:${line}:${column} ${message}\n`,
    );
  if (violations.length > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    'check-environment-configuration - OK (no unregistered environment reads).\n',
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-environment-configuration failed:', error);
    process.exitCode = 1;
  });
}
