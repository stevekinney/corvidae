#!/usr/bin/env bun
// The design verdict a head carries into landing (`landing-evidence.ts`).
//
// Usage:
//   bun scripts/chef/design-verdict.ts record --head <sha> --file <rows file> --capture <capture directory>
//     --ledger <coverage ledger> --state-directory <dir>
//   bun scripts/chef/design-verdict.ts record --head <sha> --file <rows file> --capture-diff <diff-report.json>
//     [--capture-screens <file>] [--fixture-diff <diff-report.json> --fixture-screens <file>]
//     --state-directory <dir>
//
// The comparison form records one verdict per changed, added, removed or resized screen:
// `viewport | better/same/regressed/unsure | evidence`, with evidence required for regressed
// and unsure. A report with no such screens can omit the screens file (supply its path when
// using --fixture-diff). A comparison passes when neither source has regressed or unsure screens.
// It copies the rows to `<head>.verdicts` and the source inputs to `<head>.capture-diff.json`,
// `<head>.capture-screens.txt` and, when supplied, `<head>.fixture-diff.json` and
// `<head>.fixture-screens.txt` under `<state directory>/design-verdicts/`. It writes
// `<head>.comparison.json` last, with each report's baseline SHA and both input digests.
// The comparison form cannot be combined with --capture, --ledger, --exclusions or --base.
// Exit 0 recorded (including a blocking comparison), 1 refused, 2 invalid usage.
//
// The coordinator runs `record` after the design-reviewer's verdict. `--file` is the verdicts file of
// the design-review skill (`row-id | verdict | evidence`, one row per line, no header). It is
// validated (three fields, a known verdict word, evidence for anything but `matches`) and written to
// `<state directory>/design-verdicts/<head>.verdicts`, the coordinator's execution-state directory
// (the `--state-directory` of its verification request), never the worktree. Landing passes only
// when every row is `matches` or `deferred`; `record` accepts every known word, because a failing
// verdict is a verdict too.
//
// The review's coverage ledger (`design-coverage.ts`) comes with it. An incomplete ledger is refused,
// because a review that never judged a capture has not happened. A complete ledger that blocks
// approval (a screen judged wrong or unsure, a sweep that found something, a state not captured) is
// recorded as one more failing row, `coverage-ledger`, so landing refuses the head. The ledger is
// kept beside the verdicts as `<head>.ledger`. Exit 0 recorded, 1 refused, 2 invalid usage.
//
// Optional `--base <sha> --exclusions <json>` accepts a coordinator attestation. Its JSON contains
// `head`, `base`, `verdictDigest`, `ledgerDigest`, and `exclusions`. Digests are SHA-256 of the
// exact file bytes. Each entry contains `fingerprint`, `baselineEvidence`, `ownerApproval`, and
// `issue`. Fingerprint is SHA-256 of `verdict\n<exact row>` or `ledger\n<exact row>`. The owner
// approval is a Linear comment URL and the issue is a lost-gradient Linear issue URL. The trusted
// coordinator must verify the owner comment, issue and baseline evidence before attesting. Only
// individual drifted, wrong or found rows can be excluded; all other blockers still block. Landing
// rechecks the base and the full evidence bindings, and the original review remains in the state.
// An exclusion covers its whole row: attest it only when every defect in that row has the same
// exact approval and linked issue. A mixed row with an unapproved or differently tracked defect
// must remain unexcluded and blocking.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { z } from 'zod';

import { checkLedger } from './design-coverage.ts';
import { designDigest, exclusionResult } from './design-exclusions.ts';
import { emitResult, parseOptions, UsageError } from './process-runner.ts';

export { UsageError };

/** Every verdict word a row can carry (`.agents/skills/design-review/references/findings.md`). */
export const verdictWords = [
  'matches',
  'drifted',
  'partial',
  'missing',
  'superseded',
  'deferred',
  'unverified',
] as const;

const PASSING_VERDICTS: ReadonlySet<string> = new Set(['matches', 'deferred']);
const MAXIMUM_EVIDENCE_LENGTH = 300;

/** Where a head's design verdicts are recorded, beside the execution state. */
export function designVerdictPath(stateDirectory: string, head: string): string {
  return join(stateDirectory, 'design-verdicts', `${head}.verdicts`);
}

/** The problems that make a verdicts file unrecordable; empty when it is well formed. */
export function verdictFileProblems(text: string): string[] {
  const rows = text.split('\n').filter((line) => line.trim() !== '');
  if (rows.length === 0) return ['the verdicts file has no rows'];
  const problems: string[] = [];
  for (const [index, line] of rows.entries()) {
    const label = `row ${index + 1}`;
    const fields = line.split('|').map((field) => field.trim());
    if (fields.length !== 3 || fields[0] === '') {
      problems.push(`${label}: expected "row-id | verdict | evidence", got "${line}"`);
      continue;
    }
    const [, verdict = '', evidence = ''] = fields;
    if (!(verdictWords as readonly string[]).includes(verdict))
      problems.push(`${label}: "${verdict}" is not one of ${verdictWords.join(', ')}`);
    else if (verdict !== 'matches' && evidence === '')
      problems.push(`${label}: ${verdict} needs evidence`);
    if (evidence.length > MAXIMUM_EVIDENCE_LENGTH)
      problems.push(`${label}: evidence is longer than ${MAXIMUM_EVIDENCE_LENGTH} characters`);
  }
  return problems;
}

/** The rows of a verdicts file that are not a pass; a file with no rows is one failing row. */
export function failingVerdictRows(text: string): string[] {
  const rows = text.split('\n').filter((line) => line.trim() !== '');
  if (rows.length === 0) return ['the verdicts file has no rows'];
  return rows.flatMap((line) => {
    const [id = '', verdict = ''] = line.split('|').map((field) => field.trim());
    return id !== '' && PASSING_VERDICTS.has(verdict) ? [] : [`${id || line}: ${verdict || '?'}`];
  });
}

/** The failing row a blocking coverage ledger adds, kept within the evidence limit. */
function coverageRow(blocking: readonly string[]): string {
  const evidence = `approval blocked by the coverage ledger: ${blocking.join('; ')}`.replaceAll(
    '|',
    '/',
  );
  const short =
    evidence.length <= MAXIMUM_EVIDENCE_LENGTH
      ? evidence
      : `${evidence.slice(0, MAXIMUM_EVIDENCE_LENGTH - 3)}...`;
  return `coverage-ledger | unverified | ${short}`;
}

const screenStatus = z.enum(['unchanged', 'changed', 'added', 'removed', 'resized']);
const diffReport = z.object({
  beforeSha: z.string().regex(/^[0-9a-f]{40}$/),
  afterSha: z.string(),
  counts: z.record(screenStatus, z.number().int().nonnegative()),
  screens: z.array(z.object({ viewport: z.string().min(1), status: screenStatus })),
});

function comparisonDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readScreens(path: string | undefined): Buffer {
  if (path !== undefined) {
    try {
      return readFileSync(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }
  return Buffer.alloc(0);
}

function readComparisonSource(head: string, reportFile: string, screensFile: string | undefined) {
  try {
    const report = readFileSync(reportFile);
    const decoded = diffReport.safeParse(JSON.parse(report.toString('utf8')));
    if (!decoded.success)
      return {
        problems: decoded.error.issues.map(
          (issue) => `invalid report ${issue.path.join('.')}: ${issue.message}`,
        ),
      };
    const { beforeSha, afterSha, counts, screens } = decoded.data;
    if (afterSha !== head)
      return { problems: [`report afterSha ${afterSha} does not match ${head}`] };

    const observed = { unchanged: 0, changed: 0, added: 0, removed: 0, resized: 0 };
    const viewports = new Map<string, z.infer<typeof screenStatus>>();
    for (const { viewport, status } of screens) {
      if (viewports.has(viewport))
        return { problems: [`duplicate viewport ${viewport} in report`] };
      viewports.set(viewport, status);
      observed[status] += 1;
    }
    if (screenStatus.options.some((status) => observed[status] !== counts[status]))
      return { problems: ['report counts do not match its screens'] };

    const screensBytes = readScreens(screensFile);
    const problems: string[] = [];
    const seen = new Set<string>();
    const regressed: string[] = [];
    const unsure: string[] = [];
    for (const [index, line] of screensBytes.toString('utf8').split('\n').entries()) {
      if (line.trim() === '') continue;
      const fields = line.split('|').map((field) => field.trim());
      const [viewport = '', verdict = '', evidence = ''] = fields;
      const label = `line ${index + 1}`;
      if (fields.length !== 3 || viewport === '') {
        problems.push(`${label}: expected "viewport | verdict | evidence"`);
        continue;
      }
      const status = viewports.get(viewport);
      if (status === undefined) problems.push(`${label}: unknown viewport ${viewport}`);
      if (status === 'unchanged') problems.push(`${label}: unchanged viewport ${viewport}`);
      if (seen.has(viewport)) problems.push(`${label}: duplicate verdict for ${viewport}`);
      seen.add(viewport);
      if (verdict === 'regressed' || verdict === 'unsure') {
        if (evidence === '') problems.push(`${label}: ${verdict} needs evidence for ${viewport}`);
        (verdict === 'regressed' ? regressed : unsure).push(viewport);
      } else if (verdict !== 'better' && verdict !== 'same') {
        problems.push(`${label}: unknown verdict "${verdict}" for ${viewport}`);
      }
    }
    for (const [viewport, status] of viewports) {
      if (status !== 'unchanged' && !seen.has(viewport))
        problems.push(`missing verdict for ${viewport}`);
    }
    if (problems.length > 0) return { problems };
    return {
      report,
      screensBytes,
      evidence: {
        beforeSha,
        reportDigest: comparisonDigest(report),
        screensDigest: comparisonDigest(screensBytes),
        counts,
        regressed,
        unsure,
      },
    };
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)] };
  }
}

function recordComparison(
  head: string,
  file: string,
  stateDirectory: string,
  captureDiff: string,
  captureScreens: string | undefined,
  fixtureDiff: string | undefined,
  fixtureScreens: string | undefined,
): { code: number; output: string } {
  const rows = readFileSync(file);
  const problems = verdictFileProblems(rows.toString('utf8'));
  const capture = readComparisonSource(head, captureDiff, captureScreens);
  const fixture =
    fixtureDiff === undefined ? null : readComparisonSource(head, fixtureDiff, fixtureScreens);
  problems.push(...(capture.problems ?? []).map((problem) => `capture: ${problem}`));
  problems.push(...(fixture?.problems ?? []).map((problem) => `fixture: ${problem}`));
  if (problems.length > 0 || !capture.evidence || (fixture !== null && !fixture.evidence))
    return { code: 1, output: `refused: ${problems.join('; ')}` };

  const sources = { capture: capture.evidence, fixture: fixture?.evidence ?? null };
  const pass = Object.values(sources).every(
    (source) => source === null || (source.regressed.length === 0 && source.unsure.length === 0),
  );
  const inputs = new Map([
    [`${head}.verdicts`, rows],
    [`${head}.capture-diff.json`, capture.report],
    [`${head}.capture-screens.txt`, capture.screensBytes],
  ]);
  const fixtureReportName = `${head}.fixture-diff.json`;
  const fixtureScreensName = `${head}.fixture-screens.txt`;
  if (fixture !== null) {
    inputs.set(fixtureReportName, fixture.report);
    inputs.set(fixtureScreensName, fixture.screensBytes);
  }

  const directory = dirname(designVerdictPath(resolve(stateDirectory), head));
  const comparisonName = `${head}.comparison.json`;
  const comparisonPath = join(directory, comparisonName);
  const staging = join(directory, `.${head}.comparison-staging`);
  mkdirSync(directory, { recursive: true });
  // An exclusive staging directory keeps two comparison writers for the same head from interleaving.
  mkdirSync(staging);
  try {
    for (const [name, bytes] of inputs) writeFileSync(join(staging, name), bytes);
    writeFileSync(
      join(staging, comparisonName),
      `${JSON.stringify({ head, pass, sources }, null, 2)}\n`,
    );

    // Invalidate the old record before changing its inputs. A partial publish cannot authorize landing.
    rmSync(comparisonPath, { force: true });
    for (const name of inputs.keys()) renameSync(join(staging, name), join(directory, name));
    if (fixture === null) {
      rmSync(join(directory, fixtureReportName), { force: true });
      rmSync(join(directory, fixtureScreensName), { force: true });
    }
    renameSync(join(staging, comparisonName), comparisonPath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return {
    code: 0,
    output: `recorded ${comparisonPath}${pass ? '' : ' (comparison blocks landing)'}`,
  };
}

export function run(argv: string[]): { code: number; output: string } {
  const comparisonOptions = ['capture-diff', 'capture-screens', 'fixture-diff', 'fixture-screens'];
  const ledgerOptions = ['capture', 'ledger', 'exclusions', 'base'];
  const parsed = parseOptions(argv, {
    values: ['head', 'file', 'state-directory', ...ledgerOptions, ...comparisonOptions],
  });
  if (parsed.positionals[0] !== 'record' || parsed.positionals.length !== 1)
    throw new UsageError(
      'Usage: design-verdict.ts record --head <sha> --file <rows file> --state-directory <dir> (--capture-diff <report> [--capture-screens <file>] [--fixture-diff <report> --fixture-screens <file>] | --capture <directory> --ledger <file>)',
    );
  const head = parsed.values['head'];
  if (head === undefined || !/^[0-9a-f]{40}$/.test(head))
    throw new UsageError('--head must be a full commit SHA.');
  const file = parsed.values['file'];
  if (file === undefined) throw new UsageError('--file is required.');
  const stateDirectory = parsed.values['state-directory'];
  if (stateDirectory === undefined || stateDirectory === '')
    throw new UsageError(
      '--state-directory is required: the coordinator execution-state directory.',
    );
  const captureDiff = parsed.values['capture-diff'];
  const captureScreens = parsed.values['capture-screens'];
  const fixtureDiff = parsed.values['fixture-diff'];
  const fixtureScreens = parsed.values['fixture-screens'];
  if (captureDiff !== undefined) {
    const mixed = ledgerOptions.filter((option) => parsed.values[option] !== undefined);
    if (mixed.length > 0)
      throw new UsageError(
        `--capture-diff cannot be combined with ${mixed.map((option) => `--${option}`).join(', ')}.`,
      );
    if ((fixtureDiff === undefined) !== (fixtureScreens === undefined))
      throw new UsageError('--fixture-diff and --fixture-screens must be supplied together.');
    return recordComparison(
      head,
      file,
      stateDirectory,
      captureDiff,
      captureScreens,
      fixtureDiff,
      fixtureScreens,
    );
  }
  if (comparisonOptions.some((option) => parsed.values[option] !== undefined))
    throw new UsageError('Screen comparison options require --capture-diff.');
  const capture = parsed.values['capture'];
  const ledgerFile = parsed.values['ledger'];
  if (capture === undefined || ledgerFile === undefined)
    throw new UsageError(
      "--capture and --ledger are required: the review's capture directory and its coverage ledger (design-coverage.ts).",
    );
  const rowsText = readFileSync(resolve(file), 'utf8');
  const problems = verdictFileProblems(rowsText);
  if (problems.length > 0) return { code: 1, output: `refused: ${problems.join('; ')}` };
  const ledgerText = readFileSync(resolve(ledgerFile), 'utf8');
  const ledger = checkLedger(capture, ledgerText);
  if (ledger.problems.length > 0)
    return {
      code: 1,
      output: `refused, the coverage ledger is incomplete: ${ledger.problems.join('; ')}`,
    };
  const exclusionFile = parsed.values['exclusions'];
  const base = parsed.values['base'];
  let exclusionText: string | undefined;
  if (exclusionFile !== undefined) {
    if (base === undefined) throw new UsageError('--base is required with --exclusions.');
    exclusionText = readFileSync(resolve(exclusionFile), 'utf8');
    const result = exclusionResult(exclusionText, head, base, rowsText, ledgerText);
    if (result.includes('invalid or mismatched design exclusion attestation'))
      return { code: 1, output: `refused: ${result.join('; ')}` };
  } else if (base !== undefined) throw new UsageError('--base requires --exclusions.');
  const text =
    ledger.blocking.length === 0
      ? rowsText
      : `${rowsText.trimEnd()}\n${coverageRow(ledger.blocking)}\n`;
  const target = designVerdictPath(resolve(stateDirectory), head);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(`${target}.tmp`, text);
  renameSync(`${target}.tmp`, target);
  writeFileSync(target.replace(/\.verdicts$/, '.ledger'), ledgerText);
  const exclusionPath = target.replace(/\.verdicts$/, '.exclusions.json');
  const rowsPath = target.replace(/\.verdicts$/, '.rows');
  if (exclusionText === undefined) {
    rmSync(exclusionPath, { force: true });
    rmSync(rowsPath, { force: true });
  } else {
    writeFileSync(rowsPath, rowsText);
    writeFileSync(
      exclusionPath,
      JSON.stringify({ attestation: exclusionText, recordedDigest: designDigest(text) }),
    );
  }
  const failing =
    exclusionText === undefined
      ? failingVerdictRows(text)
      : exclusionResult(exclusionText, head, base!, rowsText, ledgerText);
  return {
    code: 0,
    output: `recorded ${target}${failing.length === 0 ? '' : ` (landing refuses: ${failing.join('; ')})`}`,
  };
}

if (import.meta.main) {
  try {
    const result = run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), result);
    process.exitCode = result.code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
