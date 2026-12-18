/**
 * Which Loupe rules Cinder satisfies, and how. A claim is authored beside what satisfies the rule:
 * in a component's `<name>.meta.json` under `rules`, or, when no component owns it (a date
 * formatter, a token contrast guarantee), in a `rules.meta.json` at the root of the package that
 * does. The manifest carries both, so a consumer asks "does Cinder already handle UI-279?" and
 * gets a component, a handling and a note.
 *
 * A claim is a promise to consumers, so the reader holds it to its evidence: a rule ID must be in
 * the pinned Loupe index (`src/loupe-rules.index.json`), and a claim that Cinder handles a rule
 * itself (`default` or `option`) must cite a test file that exists.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import loupeRulesIndex from '../../src/loupe-rules.index.json' with { type: 'json' };
import { readDecisionsLedger } from './decisions-ledger.ts';

/**
 * How Cinder answers a rule: by default, through a named option, by leaving it to the page, or by
 * departing from it on purpose (a settled decision, never a defect).
 */
const RULE_HANDLINGS = ['default', 'option', 'caller', 'departs'] as const;
type RuleHandling = (typeof RULE_HANDLINGS)[number];

/**
 * The keys a claim's `conditions` may use, with the values each takes. They are the vocabulary of
 * `components/ui.decisions.json`, whose conditions read `theme: dark` and `width: container under
 * 32rem`; a claim's condition is spelled the same way. A value of `null` is free text.
 */
const CONDITION_KEYS: Readonly<Record<string, readonly string[] | null>> = {
  pointer: ['coarse', 'fine'],
  hover: ['hover', 'none'],
  theme: ['light', 'dark'],
  width: null,
  sheet: null,
};
/** The JSON Schema pattern one condition string matches: `key: value`, built from the keys. */
const CONDITION_PATTERN = `^(${Object.entries(CONDITION_KEYS)
  .map(([key, values]) => `${key}: ${values === null ? '\\S.*' : `(${values.join('|')})`}`)
  .join('|')})$`;
const CONDITION = new RegExp(CONDITION_PATTERN);
/** A settled decision's id in `components/ui.decisions.json`, or a COR issue. */
const DECISION_REFERENCE_PATTERN = '^(COR-[0-9]+|[a-z0-9]+(-[a-z0-9]+)*)$';
const DECISION_REFERENCE = new RegExp(DECISION_REFERENCE_PATTERN);
const COR_ISSUE = /^COR-[0-9]+$/;

/** A Loupe rule ID, such as `UI-279`. */
const RULE_ID_PATTERN = '^UI-[0-9]{3}$';
const RULE_ID = new RegExp(RULE_ID_PATTERN);
const RULE_NOTE_MAX_LENGTH = 280;
const RULE_SUBJECT_MAX_LENGTH = 120;
const TEST_PATH_PATTERN = '^[A-Za-z0-9_@.+/-]+$';
const TEST_PATH = new RegExp(TEST_PATH_PATTERN);

/** One claim on a rule, as a component's metadata states it. */
export type RuleClaim = {
  /** The Loupe rule, such as `UI-279`. */
  id: string;
  handling: RuleHandling;
  /** The prop or part that satisfies the rule, for `option`. */
  option?: string;
  /** What Cinder does, or what the page must do. */
  note: string;
  /** The repository path of a test that shows the claim: required for `default` and `option`. */
  test?: string;
  /**
   * When the claim holds, as `key: value` strings in the vocabulary of `ui.decisions.json`
   * (`pointer: coarse`, `hover: none`, `theme: dark`, `width: ...`, `sheet: docked`). Absent: it
   * holds always. No prose: a claim is tested, so each condition names a key.
   */
  conditions?: string[];
  /** For `departs`: the `ui.decisions.json` id, or the COR issue, that settled the departure. */
  decision?: string;
};

/** A claim that belongs to no component: it names the export or token that satisfies the rule. */
export type PackageRuleClaim = RuleClaim & {
  /** The export or token the claim is about, such as `formatTimeOfDay`. */
  subject: string;
};

/** The Loupe version the pinned index was built from, and the rules it lists. */
export const LOUPE_RULES_VERSION: string = loupeRulesIndex.loupeVersion;
const LOUPE_RULE_IDS: ReadonlySet<string> = new Set(loupeRulesIndex.rules.map((rule) => rule.id));

/** Whether `id` is a rule of the pinned Loupe index. */
export function isLoupeRule(id: string): boolean {
  return LOUPE_RULE_IDS.has(id);
}

/** Every rule ID of the pinned index, in the index's order. */
export function loupeRuleIds(): string[] {
  return loupeRulesIndex.rules.map((rule) => rule.id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JSON Schema fields of one claim, which a component's metadata and a package's file share. */
function ruleClaimSchemaProperties(withSubject: boolean): Record<string, unknown> {
  return {
    ...(withSubject
      ? {
          subject: {
            type: 'string',
            minLength: 1,
            maxLength: RULE_SUBJECT_MAX_LENGTH,
            description: 'The export or token the claim is about.',
          },
        }
      : {}),
    id: { type: 'string', pattern: RULE_ID_PATTERN, description: 'A Loupe rule, such as UI-279.' },
    handling: {
      enum: [...RULE_HANDLINGS],
      description:
        'default: Cinder satisfies the rule with no input. option: a named prop or part does. caller: the page must. departs: Cinder departs from the rule on purpose, by a settled decision.',
    },
    option: {
      type: 'string',
      minLength: 1,
      description: 'The prop or part that satisfies the rule. Required for option, and only then.',
    },
    note: { type: 'string', minLength: 1, maxLength: RULE_NOTE_MAX_LENGTH },
    test: {
      type: 'string',
      pattern: TEST_PATH_PATTERN,
      description:
        'The repository path of a test that shows the claim, in any workspace. Required for default and option, and forbidden for departs.',
    },
    conditions: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'string', pattern: CONDITION_PATTERN },
      description:
        'When the claim holds, as key: value strings in the vocabulary of ui.decisions.json: pointer (coarse, fine), hover (hover, none), theme (light, dark), and width and sheet (free text). Each is a string with a key and no prose. Absent: the claim holds always.',
    },
    decision: {
      type: 'string',
      pattern: DECISION_REFERENCE_PATTERN,
      description:
        'For departs: the id of the ui.decisions.json entry, or the COR issue, that settled the departure. Required for departs, and only then.',
    },
  };
}

/** The JSON Schema of one claim. */
function ruleClaimSchema(withSubject: boolean): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: [...(withSubject ? ['subject'] : []), 'id', 'handling', 'note'],
    properties: ruleClaimSchemaProperties(withSubject),
    allOf: [
      {
        if: { properties: { handling: { const: 'option' } }, required: ['handling'] },
        // Strict mode wants a `required` property declared beside it, so each names it in `properties`.
        // `then` is JSON Schema's keyword here, not a thenable.
        // oxlint-disable-next-line unicorn/no-thenable
        then: { properties: { option: {} }, required: ['option'] },
        else: { not: { properties: { option: {} }, required: ['option'] } },
      },
      {
        if: { properties: { handling: { enum: ['default', 'option'] } }, required: ['handling'] },
        // oxlint-disable-next-line unicorn/no-thenable
        then: { properties: { test: {} }, required: ['test'] },
      },
      {
        if: { properties: { handling: { const: 'departs' } }, required: ['handling'] },
        // A departure is settled by a decision, not shown by a test.
        // oxlint-disable-next-line unicorn/no-thenable
        then: {
          properties: { decision: {} },
          required: ['decision'],
          not: { properties: { test: {} }, required: ['test'] },
        },
        else: { not: { properties: { decision: {} }, required: ['decision'] } },
      },
    ],
  };
}

/** A non-empty list of claims. */
export function ruleClaimsSchema(withSubject: boolean): Record<string, unknown> {
  return { type: 'array', minItems: 1, items: ruleClaimSchema(withSubject) };
}

/** The JSON Schema of a package's `rules.meta.json`. */
export function buildRulesMetaSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'rules-meta.schema.json',
    title: 'Cinder package rule claims',
    description:
      'Which Loupe rules a package satisfies where no component owns the answer, in `rules.meta.json` at the root of the package. Generated from `packages/component-tooling/scripts/lib/rule-claims.ts` by `bun packages/component-tooling/scripts/convert-component-metadata.ts`; do not edit.',
    type: 'object',
    additionalProperties: false,
    required: ['$schema', 'rules'],
    properties: { $schema: { type: 'string' }, rules: ruleClaimsSchema(true) },
  };
}

/** A repository path that names a file inside the repository. */
function isRepositoryPath(path: string): boolean {
  return TEST_PATH.test(path) && !path.startsWith('/') && !path.split('/').includes('..');
}

const CLAIM_FIELDS = new Set([
  'id',
  'handling',
  'option',
  'note',
  'test',
  'conditions',
  'decision',
]);

/** What is wrong with a claim's `conditions`, or `undefined` when they are sound. */
function conditionsProblem(conditions: unknown, where: string): string | undefined {
  if (conditions === undefined) return undefined;
  if (!Array.isArray(conditions) || conditions.length === 0) {
    return `${where}.conditions must be a non-empty array of \`key: value\` strings`;
  }
  const keys = Object.keys(CONDITION_KEYS).join(', ');
  for (const condition of conditions) {
    if (typeof condition !== 'string') return `${where}.conditions holds a non-string`;
    if (CONDITION.test(condition)) continue;
    const key = condition.split(':', 1)[0]!.trim();
    return Object.hasOwn(CONDITION_KEYS, key)
      ? `${where}.conditions "${condition}" has a value the key ${key} does not take`
      : `${where}.conditions "${condition}" has an unknown key: use ${keys}, as \`key: value\``;
  }
  return new Set(conditions).size === conditions.length
    ? undefined
    : `${where}.conditions repeats a condition`;
}

/** What `departs` requires and forbids: a `decision` and no `test`; and `decision` only for it. */
function departureProblem(
  handling: string,
  decision: unknown,
  test: unknown,
  where: string,
): string | undefined {
  if (handling !== 'departs') {
    return decision === undefined
      ? undefined
      : `${where}.decision is only for the handling departs, not ${handling}`;
  }
  if (typeof decision !== 'string' || !DECISION_REFERENCE.test(decision)) {
    return `${where} has the handling departs, which must name the settled decision (a ui.decisions.json id or a COR issue) in \`decision\``;
  }
  return test === undefined
    ? undefined
    : `${where} departs from a rule by decision, so it has no \`test\``;
}

/**
 * Validate one claim with the rules its JSON Schema states, and check its ID against the pinned
 * Loupe index. Returns the claim, or a message that names the field and, for an ID, the ID.
 */
function parseRuleClaim(value: unknown, where: string, withSubject: boolean): RuleClaim | string {
  if (!isRecord(value)) return `${where} must be an object`;
  const allowed = withSubject ? new Set([...CLAIM_FIELDS, 'subject']) : CLAIM_FIELDS;
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length > 0) return `${where} has unknown field(s): ${unknown.join(', ')}`;
  const { id, handling, option, note, test, subject, conditions, decision } = value;
  if (typeof id !== 'string' || !RULE_ID.test(id)) {
    return `${where}.id ${JSON.stringify(id)} must look like UI-279`;
  }
  if (!isLoupeRule(id)) {
    return `${where}.id "${id}" is not a rule in the pinned Loupe ${LOUPE_RULES_VERSION} index`;
  }
  if (typeof handling !== 'string' || !RULE_HANDLINGS.some((candidate) => candidate === handling)) {
    return `${where}.handling ${JSON.stringify(handling)} must be one of ${RULE_HANDLINGS.join(', ')}`;
  }
  if (typeof note !== 'string' || note.trim() === '') return `${where}.note must be non-empty`;
  if (note.length > RULE_NOTE_MAX_LENGTH) {
    return `${where}.note exceeds ${RULE_NOTE_MAX_LENGTH} characters (got ${note.length})`;
  }
  if (handling === 'option') {
    if (typeof option !== 'string' || option.trim() === '') {
      return `${where} has the handling option, which must name the prop or part in \`option\``;
    }
  } else if (option !== undefined) {
    return `${where}.option is only for the handling option, not ${handling}`;
  }
  if (test !== undefined && (typeof test !== 'string' || !isRepositoryPath(test))) {
    return `${where}.test ${JSON.stringify(test)} must be a repository path, with no leading slash or ..`;
  }
  const problem =
    departureProblem(handling, decision, test, where) ?? conditionsProblem(conditions, where);
  if (problem !== undefined) return problem;
  if ((handling === 'default' || handling === 'option') && test === undefined) {
    return `${where} claims ${id} is handled (${handling}) with no \`test\` to show it`;
  }
  if (withSubject && (typeof subject !== 'string' || subject.trim() === '')) {
    return `${where}.subject must name the export or token the claim is about`;
  }
  if (withSubject && String(subject).length > RULE_SUBJECT_MAX_LENGTH) {
    return `${where}.subject exceeds ${RULE_SUBJECT_MAX_LENGTH} characters`;
  }
  return {
    id,
    handling: handling as RuleHandling,
    ...(typeof option === 'string' ? { option } : {}),
    note,
    ...(typeof test === 'string' ? { test } : {}),
    ...(Array.isArray(conditions) ? { conditions: conditions as string[] } : {}),
    ...(typeof decision === 'string' ? { decision } : {}),
    ...(withSubject ? { subject: subject as string } : {}),
  };
}

/** A component's `rules`: a non-empty list of claims, or a message naming what is wrong. */
export function parseRuleClaims(value: unknown, field: string): RuleClaim[] | string {
  if (!Array.isArray(value) || value.length === 0) return `${field} must be a non-empty array`;
  const claims: RuleClaim[] = [];
  for (const [index, entry] of value.entries()) {
    const claim = parseRuleClaim(entry, `${field}[${index}]`, false);
    if (typeof claim === 'string') return claim;
    claims.push(claim);
  }
  return claims;
}

function parsePackageRuleClaims(value: unknown, field: string): PackageRuleClaim[] | string {
  if (!Array.isArray(value) || value.length === 0) return `${field} must be a non-empty array`;
  const claims: PackageRuleClaim[] = [];
  for (const [index, entry] of value.entries()) {
    const claim = parseRuleClaim(entry, `${field}[${index}]`, true);
    if (typeof claim === 'string') return claim;
    claims.push(claim as PackageRuleClaim);
  }
  return claims;
}

/**
 * The claims whose cited test does not exist under `repositoryRoot`: a claim that Cinder handles a
 * rule is a promise, and a test that is not there shows nothing.
 */
export function claimsWithMissingTest(
  claims: readonly RuleClaim[],
  repositoryRoot: string,
): string[] {
  return claims.flatMap((claim) =>
    claim.test !== undefined && !existsSync(join(repositoryRoot, claim.test))
      ? [`the test of ${claim.id}, ${claim.test}, does not exist`]
      : [],
  );
}

/**
 * The departures whose `decision` names neither a COR issue nor an entry of the settled-decisions
 * ledger under `repositoryRoot`: a departure from a rule is only as good as the decision behind it.
 * The ledger is read only when a departure names a ledger id.
 */
export function claimsWithUnknownDecision(
  claims: readonly RuleClaim[],
  repositoryRoot: string,
): string[] {
  const named = claims.filter(
    (claim) =>
      claim.handling === 'departs' &&
      claim.decision !== undefined &&
      !COR_ISSUE.test(claim.decision),
  );
  if (named.length === 0) return [];
  const ids = new Set(readDecisionsLedger(repositoryRoot).decisions.map((entry) => entry.id));
  return named.flatMap((claim) =>
    ids.has(claim.decision!)
      ? []
      : [`the decision of ${claim.id}, ${claim.decision}, is not in components/ui.decisions.json`],
  );
}

/** The file a package keeps its claims in, at the root of the package. */
export const PACKAGE_RULES_FILE = 'rules.meta.json';

/** The `$schema` a `rules.meta.json` names. */
export const RULES_META_SCHEMA_PATH = join(
  import.meta.dir,
  '../../src/schemas/rules-meta.schema.json',
);

export type PackageRulesRead =
  { ok: true; claims: PackageRuleClaim[] } | { ok: false; file: string; reason: string };

/**
 * Read and validate the `rules.meta.json` at the root of a package. A package with none has no
 * claims. Never throws.
 */
export function readPackageRules(packageRoot: string, repositoryRoot: string): PackageRulesRead {
  const file = join(packageRoot, PACKAGE_RULES_FILE);
  if (!existsSync(file)) return { ok: true, claims: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return { ok: false, file, reason: `invalid JSON: ${(error as Error).message}` };
  }
  if (!isRecord(value)) return { ok: false, file, reason: 'the file must hold a JSON object' };
  const unknown = Object.keys(value).filter((key) => key !== '$schema' && key !== 'rules');
  if (unknown.length > 0) {
    return { ok: false, file, reason: `unknown field(s): ${unknown.join(', ')}` };
  }
  const claims = parsePackageRuleClaims(value['rules'], 'rules');
  if (typeof claims === 'string') return { ok: false, file, reason: claims };
  const missing = [
    ...claimsWithMissingTest(claims, repositoryRoot),
    ...claimsWithUnknownDecision(claims, repositoryRoot),
  ];
  if (missing.length > 0) return { ok: false, file, reason: missing.join('; ') };
  return { ok: true, claims };
}

/** The workspaces core vendors into the published `@lostgradient/cinder` package. */
export const VENDORED_WORKSPACES: readonly string[] = ['foundation', 'tokens'];

/** The roots of a package's own `rules.meta.json` and, for core, the workspaces it vendors. */
export function ruleClaimRoots(packageRoot: string, vendors: boolean): string[] {
  return [
    packageRoot,
    ...(vendors ? VENDORED_WORKSPACES.map((name) => join(dirname(packageRoot), name)) : []),
  ];
}

/** The claims, in a stable order: by rule, then subject. */
export function sortPackageClaims(claims: readonly PackageRuleClaim[]): PackageRuleClaim[] {
  return claims.toSorted(
    (left, right) => left.id.localeCompare(right.id) || left.subject.localeCompare(right.subject),
  );
}
