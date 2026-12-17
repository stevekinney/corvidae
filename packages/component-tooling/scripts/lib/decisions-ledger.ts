/**
 * The settled-decisions ledger, `components/ui.decisions.json`: what the owner and the audit's
 * adjudication already decided about Cinder's interface, in Loupe's decisions schema. Loupe owns
 * that schema (`src/verify/decisions.ts` in the Loupe repository); this repository validates only
 * the fields the Cinder MCP reads, and otherwise passes an entry through as the file wrote it.
 *
 * Nothing edits the file here: an entry changes only through an owner decision or an adjudication,
 * in the audit session's flow. Read it through `readDecisionsLedger`, which names the entry and
 * field that are wrong.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The kinds of decision Loupe's schema allows. */
export const DECISION_KINDS = ['owner', 'design', 'accepted-debt', 'reviewed'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** One entry of the ledger: the fields the MCP reads, and the rest passed through unchanged. */
export type LedgerDecision = {
  id: string;
  decision: string;
  kind: DecisionKind;
  source: string;
  /** The date the decision was made, `YYYY-MM-DD`. */
  decidedAt: string;
  subject: string;
  /** Loupe rule ids the decision settles. */
  rules?: string[];
  /** Text for the judges: when the decision holds. Code never evaluates it. */
  conditions?: string[];
  [field: string]: unknown;
};

export type DecisionsLedger = { version: 1; decisions: LedgerDecision[] };

/** The ledger's path from the repository root. */
export const DECISIONS_LEDGER_PATH = 'components/ui.decisions.json';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isFilledList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isFilled);
}

/** The first problem with one entry, or `undefined` when it is sound. */
function entryProblem(entry: unknown, index: number): string | undefined {
  if (!isRecord(entry)) return `decisions[${index}] must be an object`;
  const where = `decisions[${index}]${isFilled(entry['id']) ? ` (${entry['id']})` : ''}`;
  for (const field of ['id', 'decision', 'source', 'subject'] as const) {
    if (!isFilled(entry[field])) return `${where}.${field} must be a non-empty string`;
  }
  const { kind, decidedAt, rules, conditions } = entry;
  if (!DECISION_KINDS.some((candidate) => candidate === kind)) {
    return `${where}.kind ${JSON.stringify(kind)} must be one of ${DECISION_KINDS.join(', ')}`;
  }
  if (typeof decidedAt !== 'string' || !DATE_PATTERN.test(decidedAt)) {
    return `${where}.decidedAt ${JSON.stringify(decidedAt)} must look like 2026-12-17`;
  }
  for (const [field, value] of [
    ['rules', rules],
    ['conditions', conditions],
  ] as const) {
    if (value !== undefined && !isFilledList(value)) {
      return `${where}.${field} must be a non-empty list of non-empty strings`;
    }
  }
  return undefined;
}

/** Validate a parsed ledger, or return a message that names the entry and the field. */
export function parseDecisionsLedger(value: unknown): DecisionsLedger | string {
  if (!isRecord(value)) return 'the ledger must hold a JSON object';
  if (value['version'] !== 1)
    return `the ledger's version ${JSON.stringify(value['version'])} must be 1`;
  const decisions = value['decisions'];
  if (!Array.isArray(decisions) || decisions.length === 0) {
    return 'decisions must be a non-empty array';
  }
  const seen = new Set<string>();
  for (const [index, entry] of decisions.entries()) {
    const problem = entryProblem(entry, index);
    if (problem !== undefined) return problem;
    const { id } = entry as { id: string };
    if (seen.has(id)) return `decisions[${index}].id "${id}" is a duplicate: ids are unique`;
    seen.add(id);
  }
  return { version: 1, decisions: decisions as LedgerDecision[] };
}

/** Read and validate the ledger under `repositoryRoot`. Throws a message naming what is wrong. */
export function readDecisionsLedger(repositoryRoot: string): DecisionsLedger {
  const file = join(repositoryRoot, DECISIONS_LEDGER_PATH);
  if (!existsSync(file)) throw new Error(`${file} does not exist`);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  const ledger = parseDecisionsLedger(value);
  if (typeof ledger === 'string') throw new Error(`${file}: ${ledger}`);
  return ledger;
}
