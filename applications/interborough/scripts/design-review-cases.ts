/**
 * The case accounting of a design-review capture, and what a resumed one may reuse (COR-3015).
 *
 * Each scheme of a capture ends with every selected case marked passed, failed, skipped, lost to
 * the infrastructure or never started, and with the digest of every file each case captured, all in
 * `cases.json` beside the screenshots. A resumed capture reuses a case that finished, whose files
 * are all still there and unchanged, and runs every other one again. A product failure is a finished
 * case: it is kept as failed, never retried. Reuse is refused outright when the revision, scheme,
 * data, selection or declared viewport evidence differs, or when two cases claim one screen.
 */
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Everything that must be equal for one attempt's evidence to stand in another. */
export interface CaptureInputs {
  /** The checked-out commit, or empty when it could not be read. */
  readonly revision: string;
  /** Whether the tree matched that commit. */
  readonly clean: boolean;
  readonly data: string;
  readonly schemes: readonly string[];
  readonly specifications: readonly string[];
  readonly grep: string | null;
  readonly shard: { readonly index: number; readonly count: number } | null;
  /** The digest of the expected-captures file, which declares the viewport evidence. */
  readonly expectation: string | null;
}

type CaseOutcome = 'passed' | 'failed' | 'skipped' | 'infrastructure' | 'interrupted' | 'unstarted';

interface CaptureArtifact {
  readonly path: string;
  readonly sha256: string;
}

export interface CaseRecord {
  /** The test's file, relative to Playwright's test directory. */
  readonly file: string;
  /** Playwright's `TestCase.id`, by which a resumed run selects it. */
  readonly id: string;
  /** A joined title path, kept only for people reading diagnostics. */
  readonly title: string;
  readonly outcome: CaseOutcome;
  /** The viewport images the case captured, whether or not their files could be read. */
  readonly screens: readonly string[];
  readonly artifacts: readonly CaptureArtifact[];
  /** The attempt directory a reused record came from. */
  readonly reusedFrom?: string;
}

export interface InfrastructureFailure {
  readonly scheme: string;
  readonly kind: string;
  readonly id?: string;
  readonly title?: string;
  readonly message: string;
}

export interface CaptureCases {
  readonly version: 1;
  readonly inputs: CaptureInputs;
  readonly schemes: Record<string, CaseRecord[]>;
  readonly infrastructure: readonly InfrastructureFailure[];
}

/** The files every attempt writes. */
export const CASES_FILE = 'cases.json';
export const journalFile = (scheme: string): string => `cases-${scheme}.jsonl`;
export const CASE_CAPTURES_FILE = 'case-captures.jsonl';

const REUSABLE: ReadonlySet<CaseOutcome> = new Set(['passed', 'failed', 'skipped']);

async function jsonLines(path: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path, 'utf8').catch(() => '');
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      // A torn last line of a killed run records nothing; its case reads as unstarted.
      return [];
    }
  });
}

async function digestOf(path: string): Promise<string | undefined> {
  try {
    const bytes = await readFile(path);
    return bytes.length === 0 ? undefined : createHash('sha256').update(bytes).digest('hex');
  } catch {
    return undefined;
  }
}

/** The files one manifest line names. */
const filesOf = (line: Record<string, unknown>): string[] =>
  ['viewport', 'full', 'geometry'].flatMap((field) => {
    const path = line[field];
    return typeof path === 'string' && !path.includes('..') && !path.startsWith('/') ? [path] : [];
  });

/** One scheme's records, from the journal its run wrote and the files its cases captured. */
export async function recordScheme(
  out: string,
  scheme: string,
): Promise<{ records: CaseRecord[]; infrastructure: InfrastructureFailure[] }> {
  const journal = await jsonLines(join(out, journalFile(scheme)));
  const listed = new Map<string, { file: string; title: string }>();
  const outcomes = new Map<string, CaseOutcome>();
  const infrastructure: InfrastructureFailure[] = [];
  for (const entry of journal) {
    if (entry['event'] === 'begin')
      for (const item of entry['cases'] as { id: string; file: string; title: string }[])
        listed.set(item.id, { file: item.file, title: item.title });
    if (entry['event'] === 'end')
      outcomes.set(String(entry['id']), entry['outcome'] as CaseOutcome);
    if (entry['event'] === 'infrastructure')
      infrastructure.push({
        scheme,
        kind: String(entry['kind']),
        ...(typeof entry['id'] === 'string' ? { id: entry['id'] } : {}),
        ...(typeof entry['title'] === 'string' ? { title: entry['title'] } : {}),
        message: String(entry['message']),
      });
  }
  const lines = await jsonLines(join(out, 'manifest.jsonl'));
  const manifest = lines.filter((line) => line['colorScheme'] === scheme);
  const taken = await jsonLines(join(out, CASE_CAPTURES_FILE));
  const captured = taken.filter((line) => line['scheme'] === scheme);
  const records = await Promise.all(
    [...listed].map(async ([id, test]): Promise<CaseRecord> => {
      const screens = captured
        .filter((line) => line['id'] === id)
        .map((line) => String(line['viewport']));
      const paths = screens.flatMap((screen) => {
        const line = manifest.find((entry) => entry['viewport'] === screen);
        return line === undefined ? [screen] : filesOf(line);
      });
      const artifacts = await Promise.all(
        paths.map(async (path) => ({ path, sha256: (await digestOf(join(out, path))) ?? '' })),
      );
      return {
        id,
        ...test,
        outcome: outcomes.get(id) ?? 'unstarted',
        screens,
        artifacts,
      };
    }),
  );
  return { records, infrastructure };
}

/** Why `previous` cannot be reused by a run with `current` inputs, or nothing. */
function inputsProblem(previous: CaptureInputs, current: CaptureInputs): string | undefined {
  if (current.revision === '' || previous.revision === '')
    return 'the source revision of a capture could not be read, so nothing can be reused';
  if (!current.clean || !previous.clean)
    return 'a capture of a modified tree has no exact revision: commit, then capture again';
  const differing = (Object.keys(current) as (keyof CaptureInputs)[]).filter(
    (field) => JSON.stringify(previous[field]) !== JSON.stringify(current[field]),
  );
  return differing.length === 0
    ? undefined
    : `the earlier capture differs in ${differing.join(', ')}`;
}

export interface ResumePlan {
  /** The finished cases of each scheme, whose files are copied. */
  readonly reused: Record<string, CaseRecord[]>;
  /** The cases to run again, per scheme; absent when the earlier run listed none, so all run. */
  readonly outstanding: Record<string, CaseRecord[] | undefined>;
}

/** Whether every file a finished case captured is in `directory`, unchanged and listed. */
async function intact(
  directory: string,
  record: CaseRecord,
  manifest: ReadonlySet<unknown>,
): Promise<boolean> {
  if (!record.screens.every((screen) => manifest.has(screen))) return false;
  if (record.screens.length > 0 && record.artifacts.length === 0) return false;
  for (const artifact of record.artifacts)
    if (
      artifact.sha256 === '' ||
      (await digestOf(join(directory, artifact.path))) !== artifact.sha256
    )
      return false;
  return true;
}

/**
 * Reads the earlier attempt at `directory` and splits its cases into reused and outstanding, or
 * answers why it cannot be resumed.
 */
export async function planResume(
  directory: string,
  inputs: CaptureInputs,
): Promise<ResumePlan | string> {
  let previous: CaptureCases;
  try {
    previous = JSON.parse(await readFile(join(directory, CASES_FILE), 'utf8')) as CaptureCases;
  } catch {
    return `${directory} has no readable ${CASES_FILE}`;
  }
  if (previous.version !== 1) return `${CASES_FILE} has an unknown version`;
  const problem = inputsProblem(previous.inputs, inputs);
  if (problem !== undefined) return problem;
  const lines = await jsonLines(join(directory, 'manifest.jsonl'));
  const seen = new Set<unknown>();
  for (const line of lines) {
    if (seen.has(line['viewport'])) return `${String(line['viewport'])} is in the manifest twice`;
    seen.add(line['viewport']);
  }
  const reused: ResumePlan['reused'] = {};
  const outstanding: ResumePlan['outstanding'] = {};
  const claimed = new Set<string>();
  for (const scheme of inputs.schemes) {
    const records = previous.schemes[scheme] ?? [];
    if (
      records.some(
        (record) =>
          typeof record.id !== 'string' ||
          record.id.trim() === '' ||
          typeof record.title !== 'string' ||
          typeof record.file !== 'string',
      )
    )
      return `${CASES_FILE} has a ${scheme} case without a valid Playwright id`;
    if (new Set(records.map((record) => record.id)).size !== records.length)
      return `${CASES_FILE} lists a ${scheme} Playwright id twice`;
    for (const screen of records.flatMap((record) => record.screens)) {
      if (claimed.has(screen)) return `${screen} is claimed by two cases`;
      claimed.add(screen);
    }
    reused[scheme] = [];
    outstanding[scheme] = records.length === 0 ? undefined : [];
    for (const record of records) {
      if (REUSABLE.has(record.outcome) && (await intact(directory, record, seen)))
        reused[scheme].push({ ...record, reusedFrom: record.reusedFrom ?? directory });
      else outstanding[scheme]?.push(record);
    }
  }
  return { reused, outstanding };
}

/** Copies every reused case's files, manifest lines and case lines into the new attempt. */
export async function copyReused(
  directory: string,
  out: string,
  reused: ResumePlan['reused'],
): Promise<void> {
  const screens = new Set<unknown>();
  for (const [scheme, records] of Object.entries(reused))
    for (const record of records) {
      for (const { path } of record.artifacts) {
        await mkdir(dirname(join(out, path)), { recursive: true });
        await cp(join(directory, path), join(out, path));
      }
      for (const screen of record.screens) {
        screens.add(screen);
        await appendFile(
          join(out, CASE_CAPTURES_FILE),
          `${JSON.stringify({ id: record.id, scheme, viewport: screen })}\n`,
        );
      }
    }
  const manifest = await readFile(join(directory, 'manifest.jsonl'), 'utf8').catch(() => '');
  for (const line of manifest.split('\n')) {
    if (line.trim() === '') continue;
    if (screens.has((JSON.parse(line) as { viewport?: unknown }).viewport))
      await appendFile(join(out, 'manifest.jsonl'), `${line}\n`);
  }
}

/**
 * The `--last-failed-file` that selects exactly `records`, by the id Playwright gives each test,
 * whatever its title holds. A `--test-list` cannot: it splits a line on `›`, trims each title and
 * takes a line as the start of every title path it begins. Playwright writes its own last run over
 * the file when the run ends.
 */
export function lastRunSelection(records: readonly CaseRecord[]): string {
  return `${JSON.stringify({ status: 'failed', failedTests: records.map((record) => record.id) })}\n`;
}

/** How many cases ended each way, over every scheme. */
export function caseCounts(schemes: CaptureCases['schemes']): Record<string, number> {
  const records = Object.values(schemes).flat();
  const count = (outcome: CaseOutcome) =>
    records.filter((record) => record.outcome === outcome).length;
  return {
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    infrastructure: count('infrastructure'),
    interrupted: count('interrupted'),
    unstarted: count('unstarted'),
    reused: records.filter((record) => record.reusedFrom !== undefined).length,
  };
}
