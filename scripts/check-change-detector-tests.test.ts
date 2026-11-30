import { describe, expect, test } from 'bun:test';

import { changeDetectorProblems, readsWorkflow } from './check-change-detector-tests';

describe('workflow reads in tests', () => {
  test('sees a workflow read through join, URL and readFileSync', () => {
    expect(readsWorkflow("readFileSync(join(root, '.github/workflows/main.yml'), 'utf8')")).toBe(
      true,
    );
    expect(readsWorkflow("join(root, '.github', 'workflows', name)")).toBe(true);
    expect(
      readsWorkflow("new URL('../../.github/workflows/targeted-checks.yml', import.meta.url)"),
    ).toBe(true);
    expect(readsWorkflow("readFileSync('.github/workflows/preflight.yml', 'utf8')")).toBe(true);
  });

  test('ignores a workflow path used as data', () => {
    expect(readsWorkflow("const changed = ['.github/workflows/main.yml'];")).toBe(false);
    expect(
      readsWorkflow("workflowRef: 'owner/repository/.github/workflows/pull-request.yml@refs/x'"),
    ).toBe(false);
  });
});

describe('the justified list', () => {
  const read = "readFileSync(join(root, '.github/workflows/main.yml'), 'utf8')";

  test('refuses a new test that reads a workflow without a recorded invariant', () => {
    const problems = changeDetectorProblems(new Map([['scripts/new.test.ts', read]]), {});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith('scripts/new.test.ts: reads a workflow.');
  });

  test('accepts a listed test that reads a workflow', () => {
    expect(
      changeDetectorProblems(new Map([['scripts/kept.test.ts', read]]), {
        'scripts/kept.test.ts': 'every action is pinned',
      }),
    ).toEqual([]);
  });

  test('reports a listed test that no longer reads a workflow, or no longer exists', () => {
    const problems = changeDetectorProblems(new Map([['scripts/kept.test.ts', 'no read here']]), {
      'scripts/kept.test.ts': 'every action is pinned',
      'scripts/gone.test.ts': 'every action is pinned',
    });
    expect(problems).toHaveLength(2);
    for (const problem of problems) expect(problem).toContain('Remove the entry.');
  });
});
