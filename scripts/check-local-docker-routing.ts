/** Keep local Docker browser commands inside the two documented fallback sections. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

function routingLines(file: string, source: string): number[] {
  const violations: number[] = [];
  let fallbackDepth: number | undefined;
  let seenFallback = false;
  let fence: string | undefined;
  const lines = source.split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    if (fallbackGuides.has(file)) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
      if (fence !== undefined) {
        if (delimiter?.[1]?.startsWith(fence) && delimiter[2]?.trim() === '') fence = undefined;
      } else if (delimiter?.[1] !== undefined) {
        fence = delimiter[1];
      } else {
        const heading = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u.exec(line);
        const setext =
          index > 0 && (lines[index - 1] ?? '').trim() !== ''
            ? /^ {0,3}(=+|-+)[ \t]*$/u.exec(line)?.[1]
            : undefined;
        const depth =
          heading?.[1]?.length ?? (setext?.startsWith('=') ? 1 : setext ? 2 : undefined);
        if (depth !== undefined && fallbackDepth !== undefined && depth <= fallbackDepth)
          fallbackDepth = undefined;
        if (!seenFallback && depth !== undefined && heading?.[2] === fallbackHeading) {
          fallbackDepth = depth;
          seenFallback = true;
        }
      }
    }
    if (fallbackDepth === undefined && localDockerCommand.test(line)) violations.push(index + 1);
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
