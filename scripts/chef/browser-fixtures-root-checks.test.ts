import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { touchesRootTypecheck } from './focused-checks.ts';
import { rootOxlintTargets } from './staged-check.ts';
import { assignmentVersion, createVerificationPlan, digest } from './verification-plan.ts';

const fixturePath = 'testing/browser-fixtures/src/index.ts';

describe('the browser-fixtures workspace keeps the root checks it had under scripts/', () => {
  test('staged check lints its TypeScript with root oxlint', () => {
    expect(rootOxlintTargets([fixturePath, 'scripts/a.ts', 'components/x/y.ts'])).toEqual([
      fixturePath,
      'scripts/a.ts',
    ]);
  });

  test('an assignment that owns its paths carries the root-scripts obligation', () => {
    const plan = createVerificationPlan({
      assignment: {
        version: assignmentVersion,
        identity: {
          identifier: 'COR-7',
          revision: '2026-11-17',
          repository: 'stevekinney/corvidae',
          base: '0123456789abcdef0123456789abcdef01234567',
          digest: digest('assignment'),
        },
        criteria: [{ id: 'AC1', text: 'Works.' }],
        ownedPaths: [fixturePath],
        exclusions: [],
        dependencies: [],
        sourceReferences: [],
        designRows: [],
        deliveryBoundary: 'push branch',
        allowedConsequentialActions: ['commit'],
        classification: 'behavior',
      },
      commands: ['bun test'],
      policy: 'p',
    });
    expect(plan.risks['root-scripts']).toBe('covered');
  });

  test('the candidate preflight selects the same root-check paths as focused-checks', () => {
    const workflow = readFileSync(
      new URL('../../.github/workflows/chef-candidate-preflight.yml', import.meta.url),
      'utf8',
    );
    const programs = [...workflow.matchAll(/awk '([^']*)'/g)].map((match) => match[1]);
    expect(programs.length).toBeGreaterThan(0);
    for (const program of programs) {
      const pattern = /\|\| \/(.*)\/ \{ found=1/.exec(program ?? '')?.[1];
      if (pattern === undefined) throw new Error(`no path pattern in awk program: ${program}`);
      const selected = (path: string) =>
        !path.includes('/') || new RegExp(pattern.replaceAll('\\/', '/')).test(path);
      for (const path of [fixturePath, 'scripts/a.ts', 'components/x/y.ts', 'package.json'])
        expect(selected(path)).toBe(touchesRootTypecheck(path));
    }
  });
});
