import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REPOSITORY_ROOT, REQUIRED_BASELINE_ARCHITECTURE } from './baseline-provenance.ts';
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
  test('is dispatched by hand only, with no inputs', () => {
    expect(workflow).toMatch(/\non:\n {2}workflow_dispatch:\n\n/u);
    expect(workflow).not.toMatch(/\n {2}(?:push|pull_request|schedule|workflow_call):/u);
  });

  test('reads the repository and its artifacts, and writes nothing', () => {
    expect(workflow).toContain('\npermissions:\n  contents: read\n  actions: read\n\n');
  });

  test("renders on the baseline renderer's architecture, with Docker on the runner itself", () => {
    expect(REQUIRED_BASELINE_ARCHITECTURE).toBe('arm64');
    const render = jobText('render');
    expect(render).toContain('runs-on: ubuntu-24.04-arm\n');
    expect(render).not.toContain('container:');
  });

  test('renders every shard, letting each finish when another fails, within a limit', () => {
    const render = jobText('render');
    const shards = Array.from({ length: SHARD_COUNT }, (_, index) => index + 1);
    expect(render).toContain('timeout-minutes: 30\n');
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

  test('a shard uploads what it rendered, and a crashed one uploads nothing', () => {
    const render = jobText('render');
    expect(render).toContain(
      'run: bun scripts/browser-fixtures/scripts/refresh-baselines-ci.ts render --shard=',
    );
    expect(render).toContain('name: baseline-refresh-shard-${{ matrix.shard }}\n');
    expect(render).toContain('retention-days: 7\n');
    expect(render).toContain('if-no-files-found: ignore\n');
  });

  test('the merge judges every shard that finished, and uploads one artifact', () => {
    const merge = jobText('merge');
    expect(merge).toContain('needs: render\n');
    expect(merge).toContain('if: ${{ !cancelled() }}\n');
    expect(merge).toContain('runs-on: ubuntu-24.04-arm\n');
    expect(merge).toContain('timeout-minutes: 15\n');
    expect(merge).toContain('pattern: baseline-refresh-shard-*\n');
    expect(merge).toContain(
      'run: bun scripts/browser-fixtures/scripts/refresh-baselines-ci.ts merge --in ',
    );
    expect(merge).toContain('--sha ${{ github.sha }}\n');
    expect(merge).toContain('name: baseline-refresh-${{ github.run_id }}\n');
    expect(merge).toContain('retention-days: 7\n');
    expect(merge).toContain('if-no-files-found: error\n');
  });

  test('never scopes the render to components', () => {
    expect(workflow).not.toContain('CINDER_TEST_COMPONENTS');
  });
});
