#!/usr/bin/env bun
// The design verdict a head carries into landing (`landing-evidence.ts`).
//
// Usage:
//   bun scripts/chef/design-verdict.ts record --head <sha> --file <rows file> --capture-diff <diff-report.json>
//     [--capture-screens <file>] [--additional-captures <file>] [--fixture-diff <diff-report.json> --fixture-screens <file>]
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
// The capture scope is copied from scope.json beside the capture report after verifying its report digest.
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
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { z } from 'zod';

import { additionalCapturesFile, decodeCaptureScope } from './comparison-capture-scope.ts';
import { emitResult, parseOptions, UsageError } from './process-runner.ts';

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

const screenStatus = z.enum(['unchanged', 'changed', 'added', 'removed', 'resized']);
const commitSha = z.string().regex(/^[0-9a-f]{40}$/);
const screenCounts = z.record(screenStatus, z.number().int().nonnegative());
export const diffReport = z.object({
  beforeSha: commitSha,
  afterSha: z.string(),
  counts: screenCounts,
  screens: z.array(z.object({ viewport: z.string().min(1), status: screenStatus })),
});
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const comparisonSource = z.object({
  beforeSha: commitSha,
  reportDigest: sha256,
  screensDigest: sha256,
  counts: screenCounts,
  regressed: z.array(z.string().min(1)),
  unsure: z.array(z.string().min(1)),
});
export const comparisonRecord = z.object({
  head: commitSha,
  pass: z.boolean(),
  captureScopeDigest: sha256.optional(),
  additionalCaptures: z.object({ digest: sha256, scopeDigests: z.array(sha256).min(1) }).optional(),
  sources: z.object({ capture: comparisonSource, fixture: comparisonSource.nullable() }),
});

/** Whether every recorded source has zero adverse screen verdicts. */
export function sourcesPass(
  sources: readonly (z.infer<typeof comparisonSource> | null)[],
): boolean {
  return sources.every(
    (source) => source === null || (source.regressed.length === 0 && source.unsure.length === 0),
  );
}

/** The same-head publication fence used by the recorder and landing gate. */
export function designStagingPath(stateDirectory: string, head: string): string {
  return join(dirname(designVerdictPath(stateDirectory, head)), `.${head}.comparison-staging`);
}

function publishEvidence(
  stateDirectory: string,
  head: string,
  files: ReadonlyMap<string, Buffer | string>,
  retired: readonly string[],
): void {
  const staging = designStagingPath(stateDirectory, head);
  const directory = dirname(staging);
  mkdirSync(directory, { recursive: true });
  mkdirSync(staging);
  let keepFence = false;
  try {
    const backups = new Map<string, string | undefined>();
    // Keep publication in input order so the comparison is renamed after its evidence.
    for (const suffix of [...retired, ...files.keys()]) {
      const destination = join(directory, `${head}.${suffix}`);
      const existing = lstatSync(destination, { throwIfNoEntry: false });
      if (existing && !existing.isFile())
        throw new Error(`Expected a regular file at ${destination}`);
      const backup = existing && join(staging, `previous.${suffix}`);
      if (backup !== undefined) linkSync(destination, backup);
      backups.set(suffix, backup);
    }
    for (const [suffix, bytes] of files) writeFileSync(join(staging, suffix), bytes);

    const changed: string[] = [];
    try {
      for (const [suffix, backup] of backups) {
        const destination = join(directory, `${head}.${suffix}`);
        if (files.has(suffix)) renameSync(join(staging, suffix), destination);
        else if (backup !== undefined) unlinkSync(destination);
        else continue;
        changed.push(suffix);
      }
    } catch (publicationError) {
      const rollbackErrors: unknown[] = [];
      for (const suffix of changed.toReversed()) {
        try {
          const destination = join(directory, `${head}.${suffix}`);
          const backup = backups.get(suffix);
          if (backup === undefined) unlinkSync(destination);
          else renameSync(backup, destination);
        } catch (error) {
          rollbackErrors.push(error);
        }
      }
      keepFence = rollbackErrors.length > 0;
      if (keepFence)
        throw new AggregateError(rollbackErrors, 'Design evidence rollback failed', {
          cause: publicationError,
        });
      throw publicationError;
    }
  } finally {
    // Landing must refuse the head if any prior evidence could not be restored.
    if (!keepFence) rmSync(staging, { recursive: true, force: true });
  }
}

const fixtureFiles = ['fixture-diff.json', 'fixture-screens.txt'];

/** SHA-256 of the exact recorded evidence bytes. */
export function comparisonDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readOptionalFile(path: string | undefined): Buffer | undefined {
  if (path !== undefined) {
    try {
      return readFileSync(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }
  return undefined;
}

function readComparisonSource(head: string, reportFile: string, screensFile: string | undefined) {
  try {
    return readComparisonSourceBytes(
      head,
      readFileSync(reportFile),
      readOptionalFile(screensFile) ?? Buffer.alloc(0),
    );
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)] };
  }
}

export function readComparisonSourceBytes(head: string, report: Buffer, screensBytes: Buffer) {
  try {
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

const additionalCaptureInputs = z
  .array(
    z.strictObject({
      diff: z.string().min(1),
      screens: z.string().min(1).optional(),
    }),
  )
  .min(1);

function readAdditionalCaptures(
  list: string,
  head: string,
  beforeSha: string,
  primaryScopeDigest: string,
) {
  const directory = dirname(list);
  const parsed = additionalCaptureInputs.parse(JSON.parse(readFileSync(list, 'utf8')));
  const scopeDigests = new Set([primaryScopeDigest]);
  return parsed.map(({ diff, screens }, index) => {
    const reportFile = resolve(directory, diff);
    try {
      const capture = readComparisonSourceBytes(
        head,
        readFileSync(reportFile),
        screens === undefined ? Buffer.alloc(0) : readFileSync(resolve(directory, screens)),
      );
      if (!capture.evidence) throw new Error(capture.problems?.join('; '));
      if (capture.evidence.beforeSha !== beforeSha)
        throw new Error('report baseline does not match the primary capture');
      if (Object.values(capture.evidence.counts).every((count) => count === 0))
        throw new Error('report records an empty comparison');
      const scope = readFileSync(join(dirname(reportFile), 'scope.json'));
      decodeCaptureScope(scope, beforeSha, head, capture.evidence.reportDigest);
      const scopeDigest = comparisonDigest(scope);
      if (scopeDigests.has(scopeDigest)) throw new Error('duplicate capture scope');
      scopeDigests.add(scopeDigest);
      return {
        evidence: capture.evidence,
        scopeDigest,
        // Encode the original bytes so recording never reserializes reports or receipts.
        bytes: {
          report: capture.report.toString('base64'),
          screens: capture.screensBytes.toString('base64'),
          scope: scope.toString('base64'),
        },
      };
    } catch (error) {
      throw new Error(
        `additional capture ${index + 1} (${diff}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });
}

function recordComparison(
  head: string,
  file: string,
  stateDirectory: string,
  captureDiff: string,
  captureScreens: string | undefined,
  fixtureDiff: string | undefined,
  fixtureScreens: string | undefined,
  additionalCapturesFilePath: string | undefined,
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
  const inputs = new Map<string, Buffer | string>([
    ['verdicts', rows],
    ['capture-diff.json', capture.report],
    ['capture-screens.txt', capture.screensBytes],
  ]);
  if (fixture !== null) {
    inputs.set('fixture-diff.json', fixture.report);
    inputs.set('fixture-screens.txt', fixture.screensBytes);
  }
  let captureScopeDigest: string | undefined;
  try {
    const scope = readOptionalFile(join(dirname(captureDiff), 'scope.json'));
    if (scope !== undefined) {
      decodeCaptureScope(scope, capture.evidence.beforeSha, head, capture.evidence.reportDigest);
      captureScopeDigest = comparisonDigest(scope);
      inputs.set('capture-scope.json', scope);
    }
  } catch (error) {
    return {
      code: 1,
      output: `refused: capture scope: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let additionalCaptures;
  let pass = sourcesPass(Object.values(sources));
  if (additionalCapturesFilePath !== undefined) {
    if (captureScopeDigest === undefined)
      return { code: 1, output: 'refused: --additional-captures requires a primary capture scope' };
    try {
      const members = readAdditionalCaptures(
        additionalCapturesFilePath,
        head,
        capture.evidence.beforeSha,
        captureScopeDigest,
      );
      const bundle = Buffer.from(JSON.stringify(members.map((member) => member.bytes)));
      additionalCaptures = {
        digest: comparisonDigest(bundle),
        scopeDigests: members.map((member) => member.scopeDigest).toSorted(),
      };
      inputs.set(additionalCapturesFile, bundle);
      pass = pass && sourcesPass(members.map((member) => member.evidence));
    } catch (error) {
      return {
        code: 1,
        output: `refused: --additional-captures: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  inputs.set(
    'comparison.json',
    `${JSON.stringify({ head, pass, sources, captureScopeDigest, additionalCaptures }, null, 2)}\n`,
  );
  const state = resolve(stateDirectory);
  publishEvidence(state, head, inputs, [
    ...(captureScopeDigest === undefined ? ['capture-scope.json'] : []),
    ...(fixture === null ? fixtureFiles : []),
    ...(additionalCaptures === undefined ? [additionalCapturesFile] : []),
  ]);
  const comparisonPath = designVerdictPath(state, head).replace(/\.verdicts$/, '.comparison.json');
  return {
    code: 0,
    output: `recorded ${comparisonPath}${pass ? '' : ' (comparison blocks landing)'}`,
  };
}

export function run(argv: string[]): { code: number; output: string } {
  const comparisonOptions = [
    'capture-diff',
    'capture-screens',
    'fixture-diff',
    'fixture-screens',
    'additional-captures',
  ];
  const parsed = parseOptions(argv, {
    values: ['head', 'file', 'state-directory', ...comparisonOptions],
  });
  if (parsed.positionals[0] !== 'record' || parsed.positionals.length !== 1)
    throw new UsageError(
      'Usage: design-verdict.ts record --head <sha> --file <rows file> --state-directory <dir> --capture-diff <report> [--capture-screens <file>] [--additional-captures <file>] [--fixture-diff <report> --fixture-screens <file>]',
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
  if (captureDiff === undefined) throw new UsageError('--capture-diff is required.');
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
    parsed.values['additional-captures'],
  );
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
