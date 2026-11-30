/**
 * Which part of the design-review capture a named request reaches, decided before any browser
 * runner starts (`.github/workflows/design-review-capture.yml`, COR-2937).
 *
 *   bun scripts/design-review-selection.ts plan    # reads CAPTURE_* from the environment
 *
 * A request may name one specification and, within it, one test title (its "case"). The plan runs
 * Playwright's own listing for that selection (no server, no browser), so a name that is not
 * registered, a title no test carries and a title more than one test carries are refused while
 * only the plan job exists. Because a specification is a whole file in exactly one shard of
 * {@link planShards}, the capture matrix then holds only that shard for each requested scheme, and
 * the merge expects exactly those artifacts.
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parseArguments } from './design-review-capture.ts';
import { planShards, SHARD_COUNT } from './design-review-shards.ts';
import {
  captureSelectionRequest,
  githubOutputPath,
  inheritedEnvironment,
} from './environment-configuration.ts';

const applicationDirectory = resolve(import.meta.dirname, '..');

/** A specification name as the workflow accepts it: one file name, with no directory. */
export const SPECIFICATION_NAME = /^[a-z0-9-]+\.spec\.ts$/;

/** The longest case title a request may carry. */
export const CASE_LENGTH_LIMIT = 400;

/** What a named request selected, as the merged receipt retains it. */
export interface CaptureSelection {
  readonly specification: string;
  readonly case: string | null;
  readonly shards: readonly number[];
  readonly schemes: readonly string[];
  readonly data: string;
}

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

/** The repository-relative specification a name registers under for the selected data, or the error to print. */
export function resolveSpecification(
  specifications: readonly string[],
  name: string,
): string | { error: string } {
  if (!SPECIFICATION_NAME.test(name)) {
    return { error: `specification must name one capture file, including .spec.ts, not "${name}"` };
  }
  const matches = specifications.filter((path) => path.split('/').at(-1) === name);
  if (matches.length === 0) {
    return { error: `Capture specification "${name}" is not registered for the selected data` };
  }
  if (matches.length > 1) return { error: `Capture specification "${name}" is ambiguous` };
  return matches[0] ?? { error: `Capture specification "${name}" is unavailable` };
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

/** The tests of a Playwright JSON listing, counted through every nested suite. */
export function countListedTests(listing: unknown): number {
  const walk = (suite: unknown): number => {
    if (typeof suite !== 'object' || suite === null) return 0;
    const { specs, suites } = suite as { specs?: unknown; suites?: unknown };
    return (
      (Array.isArray(specs) ? specs.length : 0) +
      (Array.isArray(suites) ? suites.reduce<number>((sum, inner) => sum + walk(inner), 0) : 0)
    );
  };
  const { suites } = (listing ?? {}) as { suites?: unknown };
  return Array.isArray(suites) ? suites.reduce<number>((sum, suite) => sum + walk(suite), 0) : 0;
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
  return countListedTests(listing);
}

/**
 * Plans a named standalone capture from the specifications its data selects: the one shard that
 * holds the specification, for each requested scheme. Answers the error to print for a name that is
 * not registered.
 */
export function planNamedCapture(options: {
  readonly specifications: readonly string[];
  readonly specification: string;
  readonly caseTitle: string;
  readonly schemes: readonly string[];
  readonly data: string;
}): CaptureSelection | string {
  const specification = resolveSpecification(options.specifications, options.specification);
  if (typeof specification !== 'string') return specification.error;
  const fault = options.caseTitle === '' ? undefined : caseError(options.caseTitle);
  if (fault !== undefined) return fault;
  const shard = planShards(options.specifications, SHARD_COUNT).find((candidate) =>
    candidate.specifications.includes(specification),
  );
  if (shard === undefined) return `No shard holds ${specification}`;
  return {
    specification,
    case: options.caseTitle === '' ? null : options.caseTitle,
    shards: [shard.index],
    schemes: options.schemes,
    data: options.data,
  };
}

async function planFromEnvironment(): Promise<number> {
  const { specification: name, caseTitle, scheme, data } = captureSelectionRequest();
  const plan = parseArguments(['--scheme', scheme, '--data', data]);
  if (typeof plan === 'string') {
    console.error(plan);
    return 1;
  }
  const selection = planNamedCapture({
    specifications: plan.specifications,
    specification: name,
    caseTitle,
    schemes: plan.schemes,
    data,
  });
  if (typeof selection === 'string') {
    console.error(selection);
    return 1;
  }
  if (selection.case !== null) {
    const selected = await listSelectedTests(
      applicationDirectory,
      selection.specification,
      selection.case,
    );
    const fault = judgeCaseSelection({
      specification: selection.specification,
      caseTitle: selection.case,
      selected,
    });
    if (fault !== undefined) {
      console.error(fault);
      return 1;
    }
  }
  console.log(JSON.stringify(selection));
  const output = githubOutputPath();
  if (output !== undefined) {
    appendFileSync(
      output,
      `shards=${JSON.stringify(selection.shards)}\nselection=${JSON.stringify(selection)}\n`,
    );
  }
  return 0;
}

if (import.meta.main) {
  const [command] = process.argv.slice(2);
  if (command === 'plan') process.exitCode = await planFromEnvironment();
  else {
    console.error('usage: design-review-selection.ts plan');
    process.exitCode = 2;
  }
}
