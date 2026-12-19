import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { localDockerRoutingViolations } from './check-local-docker-routing';

const update = 'bun run test:browser:update:docker';

function checkFixture(files: Record<string, string>): string[] {
  const root = mkdtempSync(join(tmpdir(), 'local-docker-routing-'));
  try {
    for (const [file, contents] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    }
    return localDockerRoutingViolations(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('allows hosted CI guidance and Chef test data', () => {
  expect(
    checkFixture({
      'AGENTS.md': 'Use hosted CI for visual checks.',
      'components/examples/browser/fixture-support/visual-baselines.md':
        'Run a focused fixture comparison in CI.',
      'scripts/chef/focused-checks.test.ts': update,
    }),
  ).toEqual([]);
});

test('rejects local Docker commands including inside former fallback sections', () => {
  expect(
    checkFixture({
      'AGENTS.md': 'bun run test:browser:visual:docker',
      'components/examples/browser/fixture-support/visual-baselines.md': [
        '## Local Docker fallback',
        update,
      ].join('\n'),
      'testing/testing/README.md': update,
    }),
  ).toEqual([
    'AGENTS.md:1',
    'components/examples/browser/fixture-support/visual-baselines.md:2',
    'testing/testing/README.md:1',
  ]);
});
