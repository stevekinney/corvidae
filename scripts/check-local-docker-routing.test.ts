import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { localDockerRoutingViolations } from './check-local-docker-routing';

const visual = 'bun run test:browser:visual:docker';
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

test('allows CI guidance, the two fallback sections and Chef test fixtures', () => {
  expect(
    checkFixture({
      'AGENTS.md': 'Use CI for visual checks.',
      'scripts/browser-fixtures/visual-baselines.md': [
        '## Refreshing baselines on CI',
        'gh workflow run baseline-refresh.yml',
        '## Local Docker fallback',
        '### Updating',
        '```sh',
        update,
        '```',
        '## The review report',
      ].join('\n'),
      'testing/testing/README.md': ['### Local Docker fallback', visual].join('\n'),
      'scripts/chef/focused-checks.test.ts': visual,
    }),
  ).toEqual([]);
});

test('rejects both commands throughout the scan, outside the two fallback sections', () => {
  expect(
    checkFixture({
      '.agents/skills/example/SKILL.md': visual,
      '.claude/agents/example.md': update,
      '.claude/skills/example/SKILL.md': visual,
      'AGENTS.md': update,
      'documentation/repository/browser.md': ['## Local Docker fallback', visual].join('\n'),
      'scripts/chef/example.ts': update,
      'scripts/browser-fixtures/visual-baselines.md': [
        '```md',
        '## Local Docker fallback',
        visual,
        '```',
        '## Local Docker fallback',
        update,
        '## Review',
        visual,
      ].join('\n'),
      'testing/testing/README.md': [update, '### Local Docker fallback', visual].join('\n'),
    }),
  ).toEqual([
    '.agents/skills/example/SKILL.md:1',
    '.claude/agents/example.md:1',
    '.claude/skills/example/SKILL.md:1',
    'AGENTS.md:1',
    'documentation/repository/browser.md:2',
    'scripts/browser-fixtures/visual-baselines.md:3',
    'scripts/browser-fixtures/visual-baselines.md:8',
    'scripts/chef/example.ts:1',
    'testing/testing/README.md:1',
  ]);
});

test('rejects the command in a new Setext heading outside the fallback', () => {
  expect(
    checkFixture({
      'testing/testing/README.md': [
        '## Local Docker fallback',
        visual,
        '',
        'Review instructions',
        update,
        '---',
      ].join('\n'),
    }),
  ).toEqual(['testing/testing/README.md:5']);
});
