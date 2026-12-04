import { expect } from 'bun:test';

import { defaultRunner } from './process-runner.ts';
import { savedResultDirectory } from './saved-focused-result.ts';
import { createScenarios } from './scenario.test-support.ts';

const scenarios = createScenarios();

// COR-2972: a saved result is never committed, so Git must ignore its path in a real checkout.
scenarios.scenario('git ignores the saved focused-check results under tmp/', () => {
  const commit = 'c'.repeat(40);
  const root = process.cwd();
  const relative = savedResultDirectory(root).slice(root.length + 1);
  for (const name of [`${commit}.json`, `${commit}.running.json`]) {
    const ignored = defaultRunner(['git', 'check-ignore', `${relative}/${name}`], { cwd: root });
    expect(ignored.code).toBe(0);
  }
});

await scenarios.settled();
