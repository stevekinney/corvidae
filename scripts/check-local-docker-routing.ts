/** Keep local Docker browser commands inside the two documented fallback sections. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const scanPatterns = [
  '.agents/**/*',
  '.claude/skills/**/*',
  '.claude/agents/**/*',
  'AGENTS.md',
  'scripts/chef/**/*',
  'documentation/repository/**/*',
  'scripts/browser-fixtures/visual-baselines.md',
  'testing/testing/README.md',
];

// These two guides document the supported fallback for a host with Docker and spare CPU capacity.
// The exception starts at the named heading and ends at the next heading of equal or higher rank.
const fallbackGuides = new Set([
  'scripts/browser-fixtures/visual-baselines.md',
  'testing/testing/README.md',
]);
const fallbackHeading = 'Local Docker fallback';
const localDockerCommand = /test:browser:(?:visual|update):docker/u;

const markdown = unified().use(remarkParse);

function routingLines(file: string, source: string): number[] {
  let fallbackStart = 0;
  let fallbackEnd = 0;
  if (fallbackGuides.has(file)) {
    const headings = markdown.parse(source).children.filter((node) => node.type === 'heading');
    const index = headings.findIndex(({ children }) => {
      const [title] = children;
      return children.length === 1 && title?.type === 'text' && title.value === fallbackHeading;
    });
    const fallback = headings[index];
    if (fallback?.position !== undefined) {
      fallbackStart = fallback.position.end.line;
      fallbackEnd =
        headings.slice(index + 1).find(({ depth }) => depth <= fallback.depth)?.position?.start
          .line ?? Infinity;
    }
  }

  const violations: number[] = [];
  for (const [index, line] of source.split(/\r?\n/u).entries()) {
    const lineNumber = index + 1;
    if (
      localDockerCommand.test(line) &&
      !(lineNumber > fallbackStart && lineNumber < fallbackEnd)
    ) {
      violations.push(lineNumber);
    }
  }
  return violations;
}

/** Return the repository-relative locations where instructions name a local Docker command. */
export function localDockerRoutingViolations(root: string): string[] {
  const violations: string[] = [];
  for (const pattern of scanPatterns) {
    const files = new Bun.Glob(pattern).scanSync({ cwd: root, dot: true });
    for (const file of files) {
      if (file.startsWith('scripts/chef/') && /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file))
        continue;
      for (const line of routingLines(file, readFileSync(join(root, file), 'utf8')))
        violations.push(`${file}:${line}`);
    }
  }
  return violations.toSorted();
}

if (import.meta.main) {
  const violations = localDockerRoutingViolations(join(import.meta.dir, '..'));
  for (const location of violations)
    console.error(
      `check-local-docker-routing — ${location}: Route browser and visual work through CI. Local Docker commands belong in the two Local Docker fallback sections.`,
    );
  if (violations.length > 0) process.exitCode = 1;
  else console.log('check-local-docker-routing — OK');
}
