/**
 * What a named capture needs to check about one test title, with no import beyond Node and Bun so a
 * workflow can run it from a one-file checkout of the revision that dispatched it, whatever
 * revision it inspects (COR-2934). `design-review-selection.ts` plans the shards of a standalone
 * capture with it; the comparison workflow runs its `compare` command on the candidate and on its
 * merge base before any capture job starts.
 *
 *   bun design-review-case-check.ts compare --specification <name> --case <title> \
 *     --base <applications/interborough of the base checkout> --head <the candidate's>
 *
 * The title is anchored (file first, title last, after a word break) and must select exactly one
 * test in each revision, by that revision's own Playwright listing, which starts no server and no
 * browser. An absent or ambiguous title in either revision is named, and the command exits 1.
 */
import { resolve } from 'node:path';

import { inheritedEnvironment } from './environment-configuration.ts';

/** A specification name as the workflow accepts it: one file name, with no directory. */
export const SPECIFICATION_NAME = /^[a-z0-9-]+\.spec\.ts$/;

/** The longest case title a request may carry. */
const CASE_LENGTH_LIMIT = 400;

function escapePattern(text: string): string {
  return text.replaceAll(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/**
 * The Playwright title filter for a named specification, and for one case inside it. Playwright
 * matches it against `chromium <path to the file> <describe titles> <test title>`, so the file is
 * anchored at the start and the case at the end, after a word break. This is the same pattern for
 * every revision that captures the selection.
 */
export function captureGrep(specification: string, caseTitle?: string): string {
  const name = specification.split('/').at(-1) ?? specification;
  const file = `^chromium (?:[^/ ]+/)*${escapePattern(name)} `;
  return caseTitle === undefined || caseTitle === ''
    ? file
    : `${file}(?:.* )?${escapePattern(caseTitle)}$`;
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The error for a case title that cannot be a literal filter, or `undefined`. */
export function caseError(caseTitle: string): string | undefined {
  if (caseTitle.length > CASE_LENGTH_LIMIT || hasControlCharacter(caseTitle)) {
    return `case must be one line of at most ${String(CASE_LENGTH_LIMIT)} characters`;
  }
  if (caseTitle !== caseTitle.trim()) return 'case must not start or end with a space';
  return undefined;
}

/**
 * The verdict on a listing: how many tests the anchored title selected at one revision. Exactly
 * one is a selection; none and several are named faults, so a hosted run never starts a fixture to
 * discover them.
 */
export function judgeCaseSelection(options: {
  readonly specification: string;
  readonly caseTitle: string;
  readonly selected: number;
  readonly revision?: string | undefined;
}): string | undefined {
  const where = options.revision === undefined ? '' : ` at ${options.revision}`;
  if (options.selected === 0) {
    return `Capture case "${options.caseTitle}" is absent from ${options.specification}${where}`;
  }
  if (options.selected > 1) {
    return `Capture case "${options.caseTitle}" is ambiguous in ${options.specification}${where}: it selects ${String(options.selected)} tests`;
  }
  return undefined;
}

/**
 * The tests of a Playwright JSON listing, counted through every nested suite. With `exactTitle`, a
 * listing none of whose tests carries exactly that title counts as empty: the capture's filter also
 * reaches a longer title that merely ends in the case, and that is no selection of the case.
 */
export function countListedTests(listing: unknown, exactTitle?: string): number {
  const titles: unknown[] = [];
  const walk = (suite: unknown): void => {
    if (typeof suite !== 'object' || suite === null) return;
    const { specs, suites } = suite as { specs?: unknown; suites?: unknown };
    if (Array.isArray(specs)) {
      for (const spec of specs) titles.push((spec as { title?: unknown } | null)?.title);
    }
    if (Array.isArray(suites)) for (const inner of suites) walk(inner);
  };
  const { suites } = (listing ?? {}) as { suites?: unknown };
  if (Array.isArray(suites)) for (const suite of suites) walk(suite);
  if (exactTitle !== undefined && !titles.includes(exactTitle)) return 0;
  return titles.length;
}

/**
 * The environment a listing runs in. Some specifications name their tests from the widths they
 * capture (`00-showcase.spec.ts` adds 1920 while a capture directory is set), so a title is only the
 * one the capture will select when it is listed the way the capture runs: with a capture directory
 * set. The directory is never written, because a listing runs no test.
 */
export function listingEnvironment(
  base: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return {
    ...base,
    INTERBOROUGH_DESIGN_REVIEW_CAPTURE:
      base['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] || 'unwritten-listing',
    INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME:
      base['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] || 'light',
  };
}

/**
 * Lists the tests one selection reaches in the checkout whose `applications/interborough` is
 * `directory`, with that checkout's own Playwright and configuration. The listing starts no server
 * and no browser.
 */
export async function listSelectedTests(
  directory: string,
  specification: string,
  caseTitle: string,
): Promise<number> {
  const child = Bun.spawn(
    [
      'bun',
      '--bun',
      'playwright',
      'test',
      '--list',
      '--reporter=json',
      '--project=chromium',
      '--grep',
      captureGrep(specification, caseTitle),
    ],
    {
      cwd: directory,
      env: listingEnvironment(inheritedEnvironment()),
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [output, errors, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // Playwright exits 1 with "No tests found" in the JSON when the filter reaches nothing.
  let listing: unknown;
  try {
    listing = JSON.parse(output);
  } catch {
    throw new Error(
      `Playwright could not list ${specification} (exit ${String(exitCode)}): ${errors.slice(0, 500)}`,
    );
  }
  return countListedTests(listing, caseTitle === '' ? undefined : caseTitle);
}

/** One revision's listing result for the comparison verdict. */
export interface RevisionListing {
  readonly revision: string;
  readonly selected: number;
}

/**
 * Every fault of a comparison's named case: the verdict names each revision whose listing does not
 * select exactly one test, so a run never starts a capture to find out.
 */
export function judgeComparisonCase(options: {
  readonly specification: string;
  readonly caseTitle: string;
  readonly revisions: readonly RevisionListing[];
}): string[] {
  const faults: string[] = [];
  for (const { revision, selected } of options.revisions) {
    const fault = judgeCaseSelection({
      specification: options.specification,
      caseTitle: options.caseTitle,
      selected,
      revision,
    });
    if (fault !== undefined) faults.push(fault);
  }
  return faults;
}

async function compareFromArguments(argv: readonly string[]): Promise<number> {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2)
    values.set(argv[index] ?? '', argv[index + 1] ?? '');
  const specification = values.get('--specification') ?? '';
  const caseTitle = values.get('--case') ?? '';
  const base = values.get('--base');
  const head = values.get('--head');
  const invalid =
    !SPECIFICATION_NAME.test(specification) || caseTitle === ''
      ? 'compare needs --specification <name>.spec.ts and --case <title>'
      : caseError(caseTitle);
  if (invalid !== undefined || base === undefined || head === undefined) {
    console.error(invalid ?? 'compare needs --base <directory> and --head <directory>');
    return 2;
  }
  const revisions: RevisionListing[] = [];
  for (const [revision, directory] of [
    ['the merge base', base],
    ['the candidate', head],
  ] as const) {
    revisions.push({
      revision,
      selected: await listSelectedTests(resolve(directory), specification, caseTitle),
    });
  }
  const faults = judgeComparisonCase({ specification, caseTitle, revisions });
  for (const fault of faults) console.error(fault);
  if (faults.length === 0)
    console.log(
      `Capture case "${caseTitle}" selects one test in ${specification} at both revisions`,
    );
  return faults.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'compare') process.exitCode = await compareFromArguments(rest);
  else {
    console.error(
      'usage: design-review-case-check.ts compare --specification <name> --case <title> --base <dir> --head <dir>',
    );
    process.exitCode = 2;
  }
}
