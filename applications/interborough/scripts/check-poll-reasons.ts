/**
 * Every poll and timer in Interborough's source says why it is still there (COR-1725). A view that
 * follows the engine asks again on an event and polls only while its feed is not live; the sites
 * that remain are few and each one is named. This reads every non-test `.ts` and `.svelte` file
 * under `src` and fails when a `refetchInterval` property, a `new PollingSource(`, a `setInterval(`
 * or a `setTimeout(` has no `// poll-reason: <reason>` comment on the line above, or when the
 * reason is not one of the six below, so a new poll cannot arrive unexplained.
 *
 * - `fallback`: polls only while its live source is not `live`.
 * - `static`: reads something that cannot change while the page is open, and polls to recover from
 *   a transient fault.
 * - `time-derived`: reads something that changes with the clock, which no event announces.
 * - `mcp-transport`: the host page of an MCP app, which has no feed to follow.
 * - `clock`: a timer that re-renders from the local clock and issues no request.
 * - `timer`: a debounce, a backoff, a reconnect, or a flush.
 *
 * This was a repository scan inside a test (`src/lib/poll-reasons.guard.test.ts`) that no local
 * check selected for a change elsewhere, so it failed in hosted CI. It runs from `lint:guards` so a
 * worker meets it locally. To be reviewed on 2026-12-29 and removed if it has caught nothing by then.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SOURCE_ROOT = join(import.meta.dir, '..', 'src');

export const POLL_REASONS: ReadonlySet<string> = new Set([
  'fallback',
  'static',
  'time-derived',
  'mcp-transport',
  'clock',
  'timer',
]);

/** A call or property that makes the page ask again, or run, on a timer. */
const POLL_SITE = /\brefetchInterval\b|\bnew PollingSource\(|\bsetInterval\(|\bsetTimeout\(/;

const REASON_COMMENT = /^\s*\/\/ poll-reason: (\S+)\s*$/;

/** A test, a test helper or a test harness: `a.test.ts`, `a.test-support.ts`, `a.test-harness.svelte`. */
const TEST_FILE = /\.test(-[a-z]+)?\.(ts|svelte)$/;

export interface PollViolation {
  readonly line: number;
  readonly text: string;
  readonly problem: string;
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

/** The sites in one file's source that have no valid reason on the line above. */
export function findUnexplainedPolls(source: string): PollViolation[] {
  const lines = source.split('\n');
  const violations: PollViolation[] = [];
  for (const [index, line] of lines.entries()) {
    if (isCommentLine(line) || !POLL_SITE.test(line.replace(/\s\/\/.*$/, ''))) continue;
    const above = index === 0 ? '' : lines[index - 1]!;
    const reason = REASON_COMMENT.exec(above)?.[1];
    if (reason === undefined) {
      violations.push({
        line: index + 1,
        text: line.trim(),
        problem: 'no `// poll-reason: <reason>` comment on the line above',
      });
    } else if (!POLL_REASONS.has(reason)) {
      violations.push({
        line: index + 1,
        text: line.trim(),
        problem: `"${reason}" is not one of ${[...POLL_REASONS].join(', ')}`,
      });
    }
  }
  return violations;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    const isSource = entry.name.endsWith('.ts') || entry.name.endsWith('.svelte');
    return isSource && !TEST_FILE.test(entry.name) ? [path] : [];
  });
}

function main(): void {
  const files = sourceFiles(SOURCE_ROOT);
  if (files.length === 0) {
    process.stderr.write(`check-poll-reasons - no source files under ${SOURCE_ROOT}.\n`);
    process.exitCode = 1;
    return;
  }
  let failures = 0;
  for (const path of files) {
    for (const violation of findUnexplainedPolls(readFileSync(path, 'utf8'))) {
      failures += 1;
      process.stderr.write(
        `check-poll-reasons - applications/interborough/src/${relative(SOURCE_ROOT, path)}:${violation.line}: ${violation.problem}: ${violation.text}\n`,
      );
    }
  }
  if (failures > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`check-poll-reasons - OK (${files.length} files).\n`);
}

if (import.meta.main) main();
