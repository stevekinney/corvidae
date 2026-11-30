/**
 * Make `resizeAndSettle` the only sanctioned way for a Playwright spec to resize the page.
 *
 * `page.setViewportSize` returns once the viewport has the new size, but for a few tens of
 * milliseconds after it the page lays out at the new width while its stylesheets still apply the old
 * width's media rules, and what the page builds from the width in script lands a frame or two later.
 * A geometry read in that window measures a layout that never settles on screen (COR-2725: a row's
 * first line was 220px, not 236px, at 320). `resizeAndSettle`
 * (`@lostgradient/testing/playwright/resize-and-settle`) waits for the width rule's gutter, for
 * `matchMedia` and for two frames, so a spec that resizes through it reads the settled layout.
 *
 * The guard reads every tracked TypeScript file but the helper itself and the Bun unit tests
 * (`*.test.ts`, whose pages are fakes), blanks block and line comments, and fails each call of
 * `.setViewportSize(` outside `UNSETTLED_RESIZES`. A resize before a navigation needs no settling
 * and still goes through the helper: one rule is cheaper to keep than a rule about what follows.
 *
 * `UNSETTLED_RESIZES` lists a file and how many direct calls it keeps, for a test that reads the
 * frame right after a resize on purpose. It only shrinks: a file that keeps fewer calls than it is
 * listed for fails until its count comes down, and a call beyond the count fails. Each entry needs a
 * comment in its spec that says what the unsettled read is for. Runs from `lint:guards`.
 */

import { join } from 'node:path';

const root = join(import.meta.dir, '..');

/** The helper that owns the one direct call. */
export const HELPER_FILE = 'testing/testing/src/playwright/resize-and-settle.ts';

/**
 * Files that keep a direct call on purpose, with the number of calls. Empty: no spec has been found
 * that reads the frame right after a resize on purpose (a read of the sites in the browser fixtures,
 * chat, editor and playground suites found each already waiting for its own layout). A spec that
 * proves to need one is listed here with a comment at its call. The allowlist only shrinks.
 */
export const UNSETTLED_RESIZES: Readonly<Record<string, number>> = {};

/** Replaces each comment with spaces and newlines, so line numbers stay put. */
function blankComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, ' '))
    .replace(
      /(^|[^:'"`])\/\/[^\n]*/gu,
      (match, lead: string) => lead + ' '.repeat(match.length - lead.length),
    );
}

/** The 1-based lines of `source` that call `setViewportSize` directly. */
export function directResizes(source: string): number[] {
  const found: number[] = [];
  blankComments(source)
    .split('\n')
    .forEach((line, index) => {
      if (/\.setViewportSize\(/u.test(line)) found.push(index + 1);
    });
  return found;
}

/**
 * The failures across `sources` (file path to text): a direct call outside the allowlist, a call
 * beyond an entry's count, and an entry that keeps fewer calls than it lists.
 */
export function resizeFailures(
  sources: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>> = UNSETTLED_RESIZES,
): string[] {
  const failures: string[] = [];
  for (const [file, source] of sources) {
    if (file === HELPER_FILE || file.endsWith('.test.ts')) continue;
    const lines = directResizes(source);
    const allowed = Object.hasOwn(allowlist, file) ? (allowlist[file] ?? 0) : 0;
    if (lines.length > allowed) {
      for (const line of lines.slice(allowed)) {
        failures.push(
          `${file}:${line}: a direct \`setViewportSize\` returns before the page's width rules apply, so a geometry read after it can measure an unsettled layout. Call \`resizeAndSettle(page, size)\` from \`@lostgradient/testing/playwright/resize-and-settle\`.`,
        );
      }
    }
  }
  for (const [file, count] of Object.entries(allowlist)) {
    const kept = directResizes(sources.get(file) ?? '').length;
    if (kept < count) {
      failures.push(
        `${file}: lists ${count} unsettled resizes in UNSETTLED_RESIZES but keeps ${kept}; lower or remove the entry.`,
      );
    }
  }
  return failures;
}

async function trackedSources(): Promise<Map<string, string>> {
  const listed = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
  });
  if (listed.exitCode !== 0) throw new Error('git ls-files failed');
  const sources = new Map<string, string>();
  for (const file of listed.stdout.toString().split('\n')) {
    if (!file.endsWith('.ts')) continue;
    const handle = Bun.file(join(root, file));
    if (await handle.exists()) sources.set(file, await handle.text());
  }
  return sources;
}

async function main(): Promise<void> {
  const sources = await trackedSources();
  const failures = resizeFailures(sources);
  for (const failure of failures) {
    process.stderr.write(`check-direct-viewport-resizes — ${failure}\n`);
  }
  if (failures.length > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`check-direct-viewport-resizes — OK (${sources.size} TypeScript files).\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-direct-viewport-resizes failed:', error);
    process.exitCode = 1;
  });
}
