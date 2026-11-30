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
import {
  caseError,
  judgeCaseSelection,
  listSelectedTests,
  SPECIFICATION_NAME,
} from './design-review-case-check.ts';
import { planShards, SHARD_COUNT } from './design-review-shards.ts';

const applicationDirectory = resolve(import.meta.dirname, '..');

/** What a named request selected, as the merged receipt retains it. */
export interface CaptureSelection {
  readonly specification: string;
  readonly case: string | null;
  readonly shards: readonly number[];
  readonly schemes: readonly string[];
  readonly data: string;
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
  const { CAPTURE_SPECIFICATION: name = '', CAPTURE_CASE: caseTitle = '' } = process.env;
  const { CAPTURE_SCHEME: scheme = 'both', CAPTURE_DATA: data = 'both' } = process.env;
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
  const output = process.env['GITHUB_OUTPUT'];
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
