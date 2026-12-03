#!/usr/bin/env bun
// Chef design ledger: maps every row of an agreed design canvas to the Linear issues that carry it,
// so a design programme cannot lose a row between scoping, a readiness split and delivery. On the
// Oct 29 Interborough canvas, issues listed their rows under "Design source" while their
// acceptance criteria tested behaviour, and a Nov 2 audit found 309 misses; this is the check that
// would have shown it before delivery.
//
// Usage:
//   bun scripts/chef/design-ledger.ts --index <file> --canvas <artifact id>
//                                     [--rows-out <file> [--board-map <file>]] [--json]
//
// `--index` is the canvas's index board saved locally (its `Main.dc.html`, read with the Artifact
// tool's read action), or a Markdown list of `- <id> | <area> | <text> | <status>` lines.
// `--canvas` is the artifact ID the issues link (`claude.ai/artifact/<id>`). Every COR issue whose
// description names it is read, open or closed, and each row is classified:
//   - criterion: the row ID appears in some issue's "Acceptance criteria" section;
//   - deferred: some issue has a line saying the row is deferred (`Deferred: 19b, because …`);
//   - context-only: the row appears in an issue only outside its criteria (a "Design source" list);
//   - unassigned: no issue names the row;
//   - rule: a ticketing-rule row, which governs scoping and is never built.
// Context-only and unassigned rows are gaps. Dated revision sections apply in order (`brief.ts`
// `rowCarriage`): a revision clause naming a row carries it unless it says the row moved, was
// dropped or was removed.
//
// A design programme records its approved index once per revision on one of its issues, so the
// closeout reads the same content from a clean checkout or a later session (COR-2912). The record
// is a Linear comment (several when long), so it keeps the workspace's access rules; the repository
// is public and holds none of it.
//
//   bun scripts/chef/design-ledger.ts --canvas <id> --record <ID> --revision <label>
//                                     --approved <reference> (--index <file> | --from-issues) [--json]
//   bun scripts/chef/design-ledger.ts --canvas <id> --source <ID> [--revision <label>]
//                                     [--rows-out <file> [--board-map <file>]] [--json]
//
// `--index` records the exported rows. `--from-issues` is the fallback when the canvas cannot be
// exported: the rows the programme's issues name, each with its owning issues and their criteria and
// deferral lines. `--source` runs this ledger on a recorded source and reports which kind it is and
// what an issue-derived one cannot show. Without `--revision` it reads the newest recorded.
//
// `--rows-out` also writes the design-review skill's rows file for a drift audit: every index row,
// `row-id | board | requirement text [Status]`. `--board-map` names each row's board, from
// `row-id | board` lines or a drift report's `## Board (index rows: …)` headings; unmapped rows
// go to `Main`.
//
// Exit codes: 0 every row is a criterion, deferred or a rule; 1 gaps, or a Linear failure;
// 2 invalid CLI usage.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { designRowIds, mentionsRow, rowCarriage } from './brief.ts';
import {
  createClient,
  fetchComments,
  type LinearClient,
  type LinearDependencies,
  LinearError,
  postComment,
} from './linear.ts';
import { emitResult, parseOptions, UsageError } from './process-runner.ts';

export interface CanvasRow {
  id: string;
  area: string;
  text: string;
  status: string;
}

export type Coverage = 'criterion' | 'deferred' | 'context-only' | 'unassigned' | 'rule';

export interface LedgerRow extends CanvasRow {
  coverage: Coverage;
  criterionIssues: string[];
  deferredIssues: string[];
  contextIssues: string[];
}

export interface Ledger {
  rows: LedgerRow[];
  gaps: LedgerRow[];
  issueCount: number;
}

export interface LedgerIssue {
  identifier: string;
  title: string;
  description: string | null;
  state: { name: string };
}

const rowIdPattern = /^\d{2}[a-z]$/;

/** The rows of a canvas index: the board's `var rows = [...]` array, or `- id | area | text | status` lines. */
export function parseCanvasRows(text: string): CanvasRow[] {
  const rows: CanvasRow[] = [];
  const quoted =
    /\[\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'((?:[^'\\]|\\.)*)'(?:\s*,\s*'([^']*)')?\s*\]/g;
  for (const match of text.matchAll(quoted)) {
    const id = match[1] ?? '';
    if (rowIdPattern.test(id))
      rows.push({ id, area: match[2] ?? '', text: match[3] ?? '', status: match[4] ?? '' });
  }
  if (rows.length > 0) return rows;
  for (const line of text.split('\n')) {
    const cells = /^\s*-\s+(.*)$/
      .exec(line)?.[1]
      ?.split('|')
      .map((cell) => cell.trim());
    if (cells === undefined || !rowIdPattern.test(cells[0] ?? '')) continue;
    rows.push({
      id: cells[0] ?? '',
      area: cells[1] ?? '',
      text: cells[2] ?? '',
      status: cells[3] ?? '',
    });
  }
  return rows;
}

/** Classifies every canvas row by where the issues carry it. Pure. */
export function buildLedger(rows: CanvasRow[], issues: LedgerIssue[]): Ledger {
  const ids = rows.map((row) => row.id);
  const carried = issues.map((issue) => ({
    issue,
    description: issue.description ?? '',
    carriage: rowCarriage(issue.description ?? '', ids),
  }));
  const ledgerRows = rows.map((row): LedgerRow => {
    const criterionIssues: string[] = [];
    const deferredIssues: string[] = [];
    const contextIssues: string[] = [];
    for (const { issue, description, carriage } of carried) {
      if (carriage.criteria.has(row.id)) criterionIssues.push(issue.identifier);
      else if (carriage.deferred.has(row.id)) deferredIssues.push(issue.identifier);
      else if (mentionsRow(description, row.id)) contextIssues.push(issue.identifier);
    }
    const coverage: Coverage = /ticketing rule/i.test(row.area)
      ? 'rule'
      : criterionIssues.length > 0
        ? 'criterion'
        : deferredIssues.length > 0
          ? 'deferred'
          : contextIssues.length > 0
            ? 'context-only'
            : 'unassigned';
    return { ...row, coverage, criterionIssues, deferredIssues, contextIssues };
  });
  return {
    rows: ledgerRows,
    gaps: ledgerRows.filter(
      (row) => row.coverage === 'context-only' || row.coverage === 'unassigned',
    ),
    issueCount: issues.length,
  };
}

/** One line per row (`<id> | <coverage> | <issues>`), then a summary line. */
export function renderLedger(ledger: Ledger): string {
  const issuesOf = (row: LedgerRow) =>
    [...row.criterionIssues, ...row.deferredIssues, ...row.contextIssues].join(', ');
  const counts = new Map<Coverage, number>();
  for (const row of ledger.rows) counts.set(row.coverage, (counts.get(row.coverage) ?? 0) + 1);
  const summary = [...counts].map(([coverage, count]) => `${count} ${coverage}`).join(', ');
  return [
    ...ledger.rows.map((row) => `${row.id} | ${row.coverage} | ${issuesOf(row)}`),
    '',
    `${ledger.rows.length} rows across ${ledger.issueCount} issues: ${summary}. ${ledger.gaps.length} gaps${ledger.gaps.length > 0 ? `: ${ledger.gaps.map((row) => row.id).join(', ')}` : ''}.`,
  ].join('\n');
}

/**
 * Which board each row belongs to, from a map file: `row-id | board` lines, or the drift audit's
 * Markdown headings (`## ChatSession (index rows: 12a, 12c)`), where a board named `…Before` yields
 * to any other board that names the row. A row the map does not name is drawn on the index board
 * itself, `Main`.
 */
export function parseBoardMap(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split('\n')) {
    const pair = /^\s*(\d{2}[a-z])\s*\|\s*([\w.-]+)\s*$/.exec(line);
    if (pair !== null) {
      map.set(pair[1] ?? '', (pair[2] ?? '').replace(/\.dc\.html$/, ''));
      continue;
    }
    const heading = /^#{1,6}\s+([\w.-]+)\s+\(index rows?:\s*([^)]*)\)/.exec(line);
    if (heading === null) continue;
    for (const id of (heading[2] ?? '').match(/\b\d{2}[a-z]\b/g) ?? [])
      // The first board that names a row wins, except that a "before" board yields to any other.
      if (!map.has(id) || /before$/i.test(map.get(id) ?? ''))
        map.set(id, (heading[1] ?? '').replace(/\.dc\.html$/, ''));
  }
  return map;
}

/**
 * The design-review rows file for a drift audit: every index row, in index order, as
 * `row-id | board | requirement text [Status]`, with any `|` in the text written as `/`.
 */
export function renderRowsFile(rows: CanvasRow[], boards: Map<string, string>): string {
  return rows
    .map((row) => {
      const status = row.status === '' ? 'Prototyped' : row.status;
      const text = `${row.text} [${status}]`.replaceAll('|', '/');
      return `${row.id} | ${boards.get(row.id) ?? 'Main'} | ${text}`;
    })
    .join('\n')
    .concat('\n');
}

/** Pages of 100 issues read before `searchIssues` gives up rather than return a partial list. */
export const issuePageLimit = 50;

/** Every issue, open or closed, whose description contains `term`. */
export async function searchIssues(client: LinearClient, term: string): Promise<LedgerIssue[]> {
  const found: LedgerIssue[] = [];
  let after: string | null = null;
  for (let page = 0; page < issuePageLimit; page += 1) {
    const data: {
      issues: {
        nodes: LedgerIssue[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await client.request(
      `query DesignLedger($term: String!, $after: String) { issues(first: 100, after: $after, includeArchived: true, filter: { description: { contains: $term } }) { nodes { identifier title description state { name } } pageInfo { hasNextPage endCursor } } }`,
      { term, after },
    );
    found.push(...data.issues.nodes);
    if (!data.issues.pageInfo.hasNextPage) return found;
    after = data.issues.pageInfo.endCursor;
  }
  throw new LinearError(
    `More than ${issuePageLimit * 100} issues name ${term}; refusing to report a partial ledger.`,
  );
}

/** One issue's hold on a row, as the issue-derived fallback preserves it. */
interface RowOwner {
  issue: string;
  coverage: 'criterion' | 'deferred' | 'context';
  /** The issue's criteria lines, or its deferral line, naming the row. */
  text: string[];
}

export interface DesignSource {
  mode: 'archive' | 'issues';
  canvas: string;
  revision: string;
  approved: string;
  sha256: string;
  rows: CanvasRow[];
  /** Present for an issue-derived source. */
  owners?: Record<string, RowOwner[]>;
}

const issueSourceLimits = [
  'only rows an issue names are listed, so a row no issue carries cannot show as unassigned',
  'no board text, area or status is recorded; each row keeps the issues’ own criteria and deferral lines',
];

const byIdentifier = (issues: LedgerIssue[]): LedgerIssue[] =>
  issues.toSorted((a, b) => a.identifier.localeCompare(b.identifier, 'en', { numeric: true }));

/** The rows an issue's text names: listed or bold IDs, and any on a deferral or revision line. */
function namedRows(description: string): string[] {
  let revision = false;
  const found = new Set(designRowIds(description));
  for (const line of description.split('\n')) {
    if (/^#{1,6}\s/.test(line)) revision = /\brevision\b/i.test(line);
    if (revision || /\bdeferred\b/i.test(line))
      for (const id of line.match(/(?<![\w-])\d{2}[a-z](?![\w-])/g) ?? []) found.add(id);
  }
  return [...found];
}

/** The fallback source: every row the programme's issues name, with who holds it and how. */
function issueOwners(issues: LedgerIssue[]): Record<string, RowOwner[]> {
  const ids = [
    ...new Set(issues.flatMap((entry) => namedRows(entry.description ?? ''))),
  ].toSorted();
  return Object.fromEntries(
    ids.map((id) => [
      id,
      byIdentifier(issues).flatMap((entry): RowOwner[] => {
        const description = entry.description ?? '';
        if (!mentionsRow(description, id)) return [];
        const carriage = rowCarriage(description, [id]);
        const lines = description.split('\n').filter((line) => mentionsRow(line, id));
        const deferral = carriage.deferred.get(id);
        const coverage = carriage.criteria.has(id)
          ? 'criterion'
          : deferral === undefined
            ? 'context'
            : 'deferred';
        const text =
          coverage === 'context'
            ? []
            : deferral === undefined
              ? lines.map((line) => line.trim())
              : [deferral];
        return [{ issue: entry.identifier, coverage, text }];
      }),
    ]),
  );
}

/** The record's lines: what it is, then one row per line. Its checksum is over exactly these. */
function sourceLines(source: Omit<DesignSource, 'sha256'>): string[] {
  const { mode, canvas, revision, approved } = source;
  return [
    JSON.stringify({ version: 1, mode, canvas, revision, approved }),
    ...(mode === 'archive'
      ? source.rows.map((row) => JSON.stringify(row))
      : Object.entries(source.owners ?? {}).map(([id, owners]) => JSON.stringify({ id, owners }))),
  ];
}

const checksumOf = (lines: readonly string[]): string =>
  createHash('sha256').update(lines.join('\n')).digest('hex');

/** Characters of rows one comment holds, comfortably under what Linear accepts. */
const PART_CHARACTERS = 50_000;

const partHeader =
  /^Design index: canvas (\S+), revision (\S+), part (\d+)\/(\d+), sha256 ([0-9a-f]{64})$/;

interface RecordedPart {
  revision: string;
  part: number;
  parts: number;
  sha256: string;
  createdAt: string;
  lines: string[];
}

async function recordedParts(
  client: LinearClient,
  issue: string,
  canvas: string,
): Promise<RecordedPart[]> {
  const comments = await fetchComments(client, issue);
  return comments.flatMap((comment) => {
    const [first = '', ...rest] = comment.body.split('\n');
    const header = partHeader.exec(first.trim());
    if (header === null || header[1] !== canvas) return [];
    const open = rest.findIndex((line) => line.startsWith('```'));
    const close = rest.findLastIndex((line) => line.startsWith('```'));
    return [
      {
        revision: header[2] ?? '',
        part: Number(header[3]),
        parts: Number(header[4]),
        sha256: header[5] ?? '',
        createdAt: comment.createdAt,
        lines: open >= 0 && close > open ? rest.slice(open + 1, close) : [],
      },
    ];
  });
}

/**
 * The design source recorded for `canvas` on `issue`: the named revision, else the newest. Throws a
 * `LinearError` when there is none, a part is missing, the content does not match its checksum, or
 * a revision holds two different contents.
 */
export async function readRecordedSource(
  client: LinearClient,
  issue: string,
  canvas: string,
  revision?: string,
): Promise<DesignSource> {
  const parts = await recordedParts(client, issue, canvas);
  const wanted = revision ?? parts.at(-1)?.revision;
  const chosen = parts.filter((part) => part.revision === wanted);
  const [first] = chosen;
  if (first === undefined)
    throw new LinearError(
      `${issue} holds no design source for canvas ${canvas}${revision === undefined ? '' : ` at revision ${revision}`}.`,
    );
  const refuse = (reason: string): never => {
    throw new LinearError(`The design source on ${issue}, revision ${first.revision}, ${reason}.`);
  };
  if (chosen.some((part) => part.sha256 !== first.sha256)) refuse('holds two different contents');
  const lines = Array.from({ length: first.parts }, (_value, index) => {
    const found = chosen.find((part) => part.part === index + 1);
    return found === undefined ? refuse(`is missing part ${index + 1}`) : found.lines;
  }).flat();
  if (checksumOf(lines) !== first.sha256) refuse('does not match its checksum');
  const [head = '{}', ...entries] = lines;
  const meta = JSON.parse(head) as Pick<DesignSource, 'mode' | 'canvas' | 'revision' | 'approved'>;
  if (meta.canvas !== canvas || meta.revision !== first.revision)
    refuse('names another canvas or revision');
  const shared = {
    mode: meta.mode,
    canvas: meta.canvas,
    revision: meta.revision,
    approved: meta.approved,
    sha256: first.sha256,
  };
  if (meta.mode === 'archive')
    return { ...shared, rows: entries.map((line) => JSON.parse(line) as CanvasRow) };
  const owners = Object.fromEntries(
    entries.map((line) => {
      const entry = JSON.parse(line) as { id: string; owners: RowOwner[] };
      return [entry.id, entry.owners];
    }),
  );
  const rows = Object.entries(owners).map(([id, held]) => ({
    id,
    area: '',
    text: held.flatMap((owner) => owner.text)[0] ?? '',
    status: '',
  }));
  return { ...shared, rows, owners };
}

/** Posts `source` on `issue` unless that revision is already there, and reads it back. */
async function recordSource(
  client: LinearClient,
  issue: string,
  source: Omit<DesignSource, 'sha256'>,
): Promise<string> {
  const lines = sourceLines(source);
  const sha256 = checksumOf(lines);
  const parts = await recordedParts(client, issue, source.canvas);
  const existing = parts.filter((part) => part.revision === source.revision);
  if (existing.some((part) => part.sha256 !== sha256))
    throw new LinearError(
      `${issue}: revision ${source.revision} is already recorded with other content; record a new revision.`,
    );
  const chunks: string[][] = [[]];
  let size = 0;
  for (const line of lines) {
    if (size > 0 && size + line.length > PART_CHARACTERS) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)?.push(line);
    size += line.length;
  }
  for (const [index, chunk] of chunks.entries()) {
    if (existing.some((part) => part.part === index + 1)) continue;
    await postComment(
      client,
      issue,
      [
        `Design index: canvas ${source.canvas}, revision ${source.revision}, part ${index + 1}/${chunks.length}, sha256 ${sha256}`,
        '',
        '```json',
        ...chunk,
        '```',
      ].join('\n'),
    );
  }
  // The record counts only as it reads back, whatever the write reported.
  const back = await readRecordedSource(client, issue, source.canvas, source.revision);
  if (back.sha256 !== sha256) throw new LinearError(`${issue}: the record did not read back.`);
  return `recorded the ${source.mode === 'archive' ? 'archived' : 'issue-derived'} index on ${issue}: canvas ${source.canvas}, revision ${source.revision}, ${source.rows.length} rows, sha256 ${sha256}`;
}

function sourceReport(source: DesignSource, issue: string): string[] {
  const kind =
    source.mode === 'archive'
      ? 'archived index'
      : 'issue-derived index (the canvas export was unavailable)';
  return [
    `source: ${kind} recorded on ${issue}, revision ${source.revision}, sha256 ${source.sha256}, approved ${source.approved}`,
    ...(source.mode === 'issues' ? issueSourceLimits.map((limit) => `limit: ${limit}`) : []),
  ];
}

const usage =
  'Usage: design-ledger.ts --canvas <artifact id> (--index <file> | --source <ID> [--revision <label>]) [--rows-out <file> [--board-map <file>]] [--json]\n       design-ledger.ts --canvas <artifact id> --record <ID> --revision <label> --approved <reference> (--index <file> | --from-issues) [--json]';

export async function run(
  argv: string[],
  dependencies: LinearDependencies = {},
): Promise<{ code: number; output: string }> {
  const parsed = parseOptions(argv, {
    values: [
      'index',
      'canvas',
      'rows-out',
      'board-map',
      'record',
      'source',
      'revision',
      'approved',
    ],
    flags: ['from-issues', 'json'],
  });
  const { index: indexPath, canvas, record, source: sourceIssue, revision } = parsed.values;
  const { approved } = parsed.values;
  const fromIssues = parsed.flags.has('from-issues');
  const json = parsed.flags.has('json');
  if (canvas === undefined || !/^[\w-]+$/.test(canvas) || parsed.positionals.length > 0)
    throw new UsageError(usage);
  // Exactly one source: a saved index, a recorded one, or (recording only) the issues.
  if ([indexPath !== undefined, sourceIssue !== undefined, fromIssues].filter(Boolean).length !== 1)
    throw new UsageError(usage);
  if (revision !== undefined && !/^[\w.-]+$/.test(revision)) throw new UsageError(usage);
  if (
    record === undefined
      ? fromIssues ||
        approved !== undefined ||
        // A revision names a recorded source; a saved index file has none.
        (revision !== undefined && sourceIssue === undefined)
      : sourceIssue !== undefined ||
        revision === undefined ||
        approved === undefined ||
        !/^[^\r\n]+$/.test(approved)
  )
    throw new UsageError(usage);
  const exported =
    indexPath === undefined ? undefined : parseCanvasRows(readFileSync(indexPath, 'utf8'));
  if (exported?.length === 0) throw new UsageError(`No design rows found in ${indexPath}.`);
  const writeRows = (rows: CanvasRow[]): void => {
    const rowsOut = parsed.values['rows-out'];
    if (rowsOut === undefined) return;
    const mapPath = parsed.values['board-map'];
    const boards =
      mapPath === undefined
        ? new Map<string, string>()
        : parseBoardMap(readFileSync(mapPath, 'utf8'));
    writeFileSync(rowsOut, renderRowsFile(rows, boards));
  };
  try {
    const client = createClient(dependencies);
    if (record !== undefined && revision !== undefined && approved !== undefined) {
      const owners = fromIssues ? issueOwners(await searchIssues(client, canvas)) : undefined;
      const rows =
        exported ?? Object.keys(owners ?? {}).map((id) => ({ id, area: '', text: '', status: '' }));
      if (rows.length === 0) throw new LinearError(`No issue naming ${canvas} names a design row.`);
      const summary = await recordSource(client, record, {
        mode: owners === undefined ? 'archive' : 'issues',
        canvas,
        revision,
        approved,
        rows,
        ...(owners === undefined ? {} : { owners }),
      });
      return { code: 0, output: json ? JSON.stringify({ ok: true, summary }) : summary };
    }
    const recorded =
      sourceIssue === undefined
        ? undefined
        : await readRecordedSource(client, sourceIssue, canvas, revision);
    const rows = recorded?.rows ?? exported ?? [];
    writeRows(rows);
    const issues = await searchIssues(client, canvas);
    // A recorded source gives the same ownership output however Linear orders the issues.
    const ledger = buildLedger(rows, recorded === undefined ? issues : byIdentifier(issues));
    const code = ledger.gaps.length === 0 ? 0 : 1;
    const preamble = recorded === undefined ? [] : sourceReport(recorded, sourceIssue ?? '');
    return {
      code,
      output: json
        ? JSON.stringify({
            ok: code === 0,
            ...ledger,
            ...(recorded === undefined
              ? {}
              : {
                  source: {
                    mode: recorded.mode,
                    issue: sourceIssue,
                    revision: recorded.revision,
                    sha256: recorded.sha256,
                    limits: recorded.mode === 'issues' ? issueSourceLimits : [],
                  },
                }),
          })
        : [...preamble, renderLedger(ledger)].join('\n'),
    };
  } catch (error) {
    if (!(error instanceof LinearError)) throw error;
    return {
      code: 1,
      output: json ? JSON.stringify({ ok: false, error: error.message }) : error.message,
    };
  }
}

if (import.meta.main) {
  try {
    const { code, output } = await run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), { code, output });
    process.exitCode = code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
