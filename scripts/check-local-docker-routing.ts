/** Keep interactive browser and visual instructions on the hosted route. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const scanPatterns = [
  '.agents/**/*',
  '.claude/skills/**/*',
  '.claude/agents/**/*',
  'AGENTS.md',
  'scripts/chef/**/*',
  'documentation/repository/**/*',
  'components/examples/browser/fixture-support/visual-baselines.md',
  'testing/testing/README.md',
];

const localDockerCommand = /test:browser:(?:update|visual):docker/u;

/** Return the repository-relative locations where instructions name a local Docker command. */
export function localDockerRoutingViolations(root: string): string[] {
  const violations: string[] = [];
  for (const pattern of scanPatterns) {
    const files = new Bun.Glob(pattern).scanSync({ cwd: root, dot: true });
    for (const file of files) {
      if (file.startsWith('scripts/chef/') && /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file))
        continue;
      for (const [index, line] of readFileSync(join(root, file), 'utf8')
        .split(/\r?\n/u)
        .entries()) {
        if (localDockerCommand.test(line)) violations.push(`${file}:${index + 1}`);
      }
    }
  }
  return violations.toSorted();
}

if (import.meta.main) {
  const violations = localDockerRoutingViolations(join(import.meta.dir, '..'));
  for (const location of violations)
    console.error(
      `check-local-docker-routing — ${location}: Route browser and visual work through hosted CI.`,
    );
  if (violations.length > 0) process.exitCode = 1;
  else console.log('check-local-docker-routing — OK');
}
