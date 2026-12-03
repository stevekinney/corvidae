/**
 * The receipts of one merged capture, after `design-review-merge.ts`: one `capture-source.json`
 * naming the exact revision, scheme, data and case each screen was rendered from, and, for a named
 * capture with a declared expectation, the coverage `design-rounds.ts` reads (COR-2986).
 * `design-review-capture.yml` and `design-review-compare.yml` run it from the revision that
 * dispatched them, because the candidate may predate it, so it imports no local module.
 *
 *   bun design-review-source-receipts.ts --out <merged directory> --shards <directory of shard directories>
 *       --sha <revision> --schemes light,dark --data <data> [--case <title>]
 *   bun design-review-source-receipts.ts check --specification <name> --case <title> --data <data>
 *       --scheme <light|dark|both>
 *   bun design-review-source-receipts.ts cover <the check flags> --out <dir> --shards <dir> --sha <revision>
 *
 * `check` and `cover` read the declared expectation from `CAPTURE_EXPECTATION`.
 */

/** What a merged `summary.json` says about its shards. */
interface MergedSummary {
  readonly shards: readonly { readonly name: string; readonly captures: number }[];
  readonly clean: boolean;
  readonly problems?: readonly string[];
}

/**
 * What a named hosted capture must show before a design round may use it (COR-2986): the case, the
 * fixture data it runs on, and every declared state at every width in every scheme. It is declared
 * at dispatch, never read back from what the run captured.
 */
export interface CaptureExpectationDeclaration {
  readonly version: 1;
  readonly specification: string;
  readonly case: string;
  readonly data: 'showcase' | 'stress';
  readonly schemes: readonly ('light' | 'dark')[];
  readonly widths: readonly number[];
  readonly states: readonly {
    readonly route: string;
    readonly state: string;
    readonly tab?: string;
  }[];
}

/** The dispatch inputs an expectation has to name exactly. */
export interface CaptureSelection {
  readonly specification: string;
  readonly case: string;
  readonly data: string;
  readonly scheme: string;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const distinct = (values: readonly unknown[]): boolean =>
  new Set(values.map((value) => JSON.stringify(value))).size === values.length;

/** The declared expectation, or why it is not a complete one for this selection. */
export function parseExpectation(
  declared: string,
  selection: CaptureSelection,
): CaptureExpectationDeclaration | string {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(declared) as Record<string, unknown>;
  } catch {
    return 'the expectation is not JSON';
  }
  if (typeof value !== 'object' || value === null || value['version'] !== 1)
    return 'the expectation needs version 1';
  const known = ['version', 'specification', 'case', 'data', 'schemes', 'widths', 'states'];
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > 0) return `the expectation has unknown fields: ${unknown.join(', ')}`;
  for (const field of ['specification', 'case', 'data'] as const)
    if (!text(selection[field]) || value[field] !== selection[field])
      return `the expectation's ${field} is not the one this capture selects`;
  if (selection.data !== 'showcase' && selection.data !== 'stress')
    return 'an expectation names one fixture: showcase or stress';
  const wanted = selection.scheme === 'both' ? ['dark', 'light'] : [selection.scheme];
  const schemes = value['schemes'];
  if (
    !Array.isArray(schemes) ||
    JSON.stringify(schemes.map(String).toSorted((a, b) => a.localeCompare(b))) !==
      JSON.stringify(wanted)
  )
    return `the expectation's schemes must be exactly ${wanted.join(' and ')}`;
  const widths = value['widths'];
  if (
    !Array.isArray(widths) ||
    widths.length === 0 ||
    !widths.every((width) => Number.isSafeInteger(width) && width > 0) ||
    !distinct(widths)
  )
    return 'the expectation needs distinct positive widths';
  const states = value['states'];
  if (
    !Array.isArray(states) ||
    states.length === 0 ||
    !states.every((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const { route, state, tab, ...rest } = entry as Record<string, unknown>;
      return (
        text(route) && text(state) && (tab === undefined || text(tab)) && !Object.keys(rest).length
      );
    }) ||
    !distinct(
      (states as { route: string; state: string; tab?: string }[]).map((entry) => [
        entry.route,
        entry.tab ?? null,
        entry.state,
      ]),
    )
  )
    return 'the expectation needs distinct states, each with a route and a state';
  return value as unknown as CaptureExpectationDeclaration;
}

/** A declared screen the capture does not show exactly once. */
interface MissingScreen {
  readonly route: string;
  readonly state: string;
  readonly width: number;
  readonly theme: string;
}

interface CaptureCoverage {
  readonly candidate: string;
  readonly specification: string;
  readonly case: string;
  readonly data: string;
  readonly expected: number;
  readonly missing: readonly MissingScreen[];
  readonly problems: readonly string[];
  readonly complete: boolean;
}

/** The merged manifest's lines; a line that cannot be read is a problem, never skipped. */
async function manifestLines(out: string, problems: string[]): Promise<Record<string, unknown>[]> {
  const file = Bun.file(`${out}/manifest.jsonl`);
  if (!(await file.exists())) return [];
  const content = await file.text();
  return content
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        problems.push('the manifest has a line that is not JSON');
        return [];
      }
    });
}

/**
 * Holds the merged capture at `out` to the declared expectation and writes `coverage` into its
 * `summary.json`, bound to the exact revision rendered. Coverage is complete only when the run was
 * clean, every scheme's render receipt names this revision, case and fixture, every line is from the
 * declared specification, and each declared screen has exactly one viewport image on disk.
 */
async function writeCoverage(options: {
  readonly out: string;
  readonly shardsDirectory: string;
  readonly sha: string;
  readonly expectation: CaptureExpectationDeclaration;
}): Promise<CaptureCoverage> {
  const { out, shardsDirectory, sha, expectation } = options;
  const summary = (await Bun.file(`${out}/summary.json`).json()) as MergedSummary;
  const problems: string[] = [];
  if (!/^[0-9a-f]{40}$/.test(sha)) problems.push('the captured revision is not a full SHA');
  // A summary read from disk may hold no verdict at all, which is not a clean one.
  if (!summary.clean)
    problems.push(`the capture was not clean: ${(summary.problems ?? []).join('; ')}`);
  try {
    await mergeSourceReceipts({
      out,
      shardsDirectory,
      sha,
      schemes: expectation.schemes,
      data: expectation.data,
      caseTitle: expectation.case,
    });
    const renders = (await Bun.file(`${out}/capture-source.json`).json()) as {
      specification: string;
    }[];
    if (
      renders.some((render) => render.specification.split('/').at(-1) !== expectation.specification)
    )
      problems.push('a render receipt names another specification');
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  const lines = await manifestLines(out, problems);
  if (lines.some((line) => line['source'] !== expectation.specification))
    problems.push('the manifest holds captures from another specification');
  const missing: MissingScreen[] = [];
  let expected = 0;
  for (const state of expectation.states)
    for (const width of expectation.widths)
      for (const theme of expectation.schemes) {
        expected += 1;
        const screen = { route: state.route, state: state.state, width, theme };
        const shown = lines.filter(
          (line) =>
            line['route'] === state.route &&
            line['state'] === state.state &&
            (line['tab'] ?? undefined) === state.tab &&
            line['width'] === width &&
            line['colorScheme'] === theme,
        );
        const [only] = shown;
        const viewport = only?.['viewport'];
        const image =
          typeof viewport === 'string' &&
          /^screens\/[^/\\]+\.png$/.test(viewport) &&
          !viewport.endsWith('.full.png') &&
          (await Bun.file(`${out}/${viewport}`).exists());
        if (shown.length > 1)
          problems.push(
            `${state.route} ${state.state} at ${width} ${theme} is captured ${shown.length} times`,
          );
        if (shown.length !== 1 || !image) missing.push(screen);
      }
  const coverage: CaptureCoverage = {
    candidate: sha,
    specification: expectation.specification,
    case: expectation.case,
    data: expectation.data,
    expected,
    missing,
    problems,
    complete: missing.length === 0 && problems.length === 0,
  };
  await Bun.write(`${out}/summary.json`, `${JSON.stringify({ ...summary, coverage }, null, 2)}\n`);
  return coverage;
}

export async function mergeSourceReceipts(options: {
  readonly out: string;
  readonly shardsDirectory: string;
  readonly sha: string;
  readonly schemes: readonly string[];
  readonly data: string;
  readonly caseTitle?: string | null;
}): Promise<void> {
  const { out, shardsDirectory, sha, data, caseTitle = null } = options;
  const { shards, clean } = (await Bun.file(`${out}/summary.json`).json()) as MergedSummary;
  if (!clean) throw new Error('Archived capture has an unclean shard');
  const renders: unknown[] = [];
  for (const scheme of options.schemes) {
    const populated = shards.filter(
      ({ name, captures }) => captures > 0 && name.includes(`-${scheme}-`),
    );
    const [only] = populated;
    if (populated.length !== 1 || only === undefined)
      throw new Error(`Expected one ${scheme} render shard`);
    const file = Bun.file(`${shardsDirectory}/${only.name}/capture-source.json`);
    if (!(await file.exists()))
      throw new Error(`Missing archived render receipt from ${only.name}`);
    const receipt = (await file.json()) as Record<string, unknown> | null;
    if (
      receipt?.['sha'] !== sha ||
      receipt['sourceMode'] !== 'archive' ||
      receipt['scheme'] !== scheme ||
      receipt['data'] !== data ||
      (receipt['case'] ?? null) !== caseTitle ||
      typeof receipt['specification'] !== 'string'
    )
      throw new Error(`Invalid archived render receipt from ${only.name}`);
    renders.push(receipt);
  }
  await Bun.write(`${out}/capture-source.json`, JSON.stringify(renders) + '\n');
}

/**
 * The command line. `check` refuses an incomplete expectation before any runner starts; `cover`
 * writes the coverage of a merged capture and fails unless it is complete; without a subcommand it
 * joins the render receipts. The expectation is read from `CAPTURE_EXPECTATION`.
 */
export async function runReceipts(
  argv: readonly string[],
  environment: Record<string, string | undefined> = process.env,
): Promise<number> {
  const command = argv[0]?.startsWith('--') ? undefined : argv[0];
  const rest = command === undefined ? argv : argv.slice(1);
  const values = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2)
    values.set(rest[index] ?? '', rest[index + 1] ?? '');
  const required = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value === '') throw new Error(`${name} is required`);
    return value;
  };
  if (command === undefined) {
    await mergeSourceReceipts({
      out: required('--out'),
      shardsDirectory: required('--shards'),
      sha: required('--sha'),
      schemes: required('--schemes').split(','),
      data: required('--data'),
      caseTitle: values.get('--case') || null,
    });
    return 0;
  }
  if (command !== 'check' && command !== 'cover') throw new Error(`unknown command ${command}`);
  const expectation = parseExpectation(environment['CAPTURE_EXPECTATION'] ?? '', {
    specification: required('--specification'),
    case: required('--case'),
    data: required('--data'),
    scheme: required('--scheme'),
  });
  if (typeof expectation === 'string') {
    process.stderr.write(`design review expectation: ${expectation}\n`);
    return 1;
  }
  if (command === 'check') return 0;
  const coverage = await writeCoverage({
    out: required('--out'),
    shardsDirectory: required('--shards'),
    sha: required('--sha'),
    expectation,
  });
  for (const problem of coverage.problems) process.stderr.write(`design review: ${problem}\n`);
  for (const screen of coverage.missing)
    process.stderr.write(`design review: missing ${JSON.stringify(screen)}\n`);
  return coverage.complete ? 0 : 1;
}

if (import.meta.main) process.exitCode = await runReceipts(process.argv.slice(2));
