import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REPOSITORY_ROOT } from './baseline-provenance.ts';
import { SHARD_COUNT } from './refresh-baselines-ci.ts';

const workflow = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/baseline-refresh.yml'),
  'utf8',
);
const browserSuites = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/browser-suites.yml'),
  'utf8',
);

/** The text of one top-level job of the workflow, from its key to the next job's. */
function jobText(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/u);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

/** The `uses:` line `browser-suites.yml` pins for an action, so this workflow runs the same one. */
function pinnedAction(action: string): string {
  const line = browserSuites.split('\n').find((entry) => entry.includes(`uses: ${action}@`));
  expect(line).toBeDefined();
  return (line ?? '').trim();
}

const SETUP = [
  pinnedAction('actions/checkout'),
  'persist-credentials: false',
  pinnedAction('oven-sh/setup-bun'),
  'bun-version-file: package.json',
  'run: bun install --frozen-lockfile',
];

// COR-2856: a full refresh renders in ephemeral arm64 runners, through the local refresh's own
// Docker wrapper, and leaves applying to a reviewed local step.
describe('the baseline refresh workflow', () => {
  test('reads the repository and its artifacts, and writes nothing', () => {
    expect(workflow).toContain('\npermissions:\n  contents: read\n  actions: read\n\n');
  });

  test('renders every shard, letting each finish when another fails, within a limit', () => {
    const render = jobText('render');
    const shards = Array.from({ length: SHARD_COUNT }, (_, index) => index + 1);
    expect(render).toContain('fail-fast: false\n');
    expect(render).toContain(`shard: [${shards.join(', ')}]\n`);
    expect(render).toContain(`--shard=\${{ matrix.shard }}/${SHARD_COUNT} `);
    expect(render).toContain(`name: Render (\${{ matrix.shard }}/${SHARD_COUNT})`);
  });

  test('each job checks out, installs the pinned Bun, and installs dependencies', () => {
    for (const job of ['render', 'merge']) {
      const text = jobText(job);
      for (const line of SETUP) expect(text).toContain(line);
    }
  });
});
