import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import ts from 'typescript';
import { sweepRendersComponent } from '../../components/examples/browser/fixture-support/src/screenshot-sweep-scope.ts';
import { computedPathSpecs, computedPathTests } from '../computed-path-tests.ts';
import { captureProducer, registeredCaptures, type CaptureData } from './capture-inventory.ts';
import {
  dependencyClosure,
  reachesPlaygroundDeployment,
  readWorkspaces,
} from './playground-deployment.ts';

const INTERFACE_PATH =
  /^(?:applications\/interborough\/src\/(?:application|routes|styles)\/|components\/[^/]+\/src\/)/;
// A documentation example (`<component>/examples/<name>.example.svelte`) is rendered by the
// playground alone: no Interborough capture or component fixture can witness it, and it carried no
// design gate while it lived in the playground (owner decision, 2026-12-12, COR-2081). A unit-test
// harness (`*.test.svelte`) and anything under a package's `src/test/` directory is rendered by
// unit tests alone, so no fixture or route can witness it (owner decision, 2026-12-16, COR-3159).
const NOT_INTERFACE =
  /\.(?:test|test-support|spec|playwright|bench)\.[cm]?[jt]sx?$|\.test\.svelte$|\.md$|\/examples\/[^/]+\.example\.svelte$|^components\/[^/]+\/src\/test\//;

/** Whether the path owns user interface behavior that requires review. */
export function isInterfacePath(path: string): boolean {
  return INTERFACE_PATH.test(path) && !NOT_INTERFACE.test(path);
}

/** The interface paths of a change: what needs a design verdict. */
export function interfacePaths(changed: readonly string[]): string[] {
  return changed.filter(isInterfacePath);
}

export const assignmentVersion = 1 as const;

export type AccessStatus = 'accessible' | 'not-read' | 'unreadable';
export type GateStatus = 'accepted' | 'blocked' | 'invalid';
export type RiskArea =
  | 'root-scripts'
  | 'shared-configuration'
  | 'transitive-consumers'
  | 'dynamic-entrypoints'
  | 'authorization'
  | 'persistence-protocols'
  | 'installed-artifacts'
  | 'shared-ui-design'
  | 'automatic-deployment';

export interface SourceReference {
  locator: string;
  digest: string;
  access: AccessStatus;
  required: boolean;
}

export interface AssignmentDependency {
  identifier: string;
  status: 'open' | 'completed' | 'unreadable';
  detail?: string;
}

export interface DesignRowMapping {
  rowId: string;
  source: string;
}

export interface Assignment {
  version: typeof assignmentVersion;
  identity: {
    identifier: string;
    revision: string;
    repository: string;
    base: string;
    digest: string;
  };
  criteria: { id: string; text: string }[];
  ownedPaths: string[];
  exclusions: string[];
  dependencies: AssignmentDependency[];
  sourceReferences: SourceReference[];
  designRows: DesignRowMapping[];
  deliveryBoundary: string;
  allowedConsequentialActions: string[];
  classification: 'behavior' | 'no-behavior';
}

export interface VerificationObligation {
  criterionId: string;
  risk: RiskArea | 'static-documentation';
  commandOrProviderJob: string;
  expectedInventory: string[];
  relevantInputs: string[];
  environmentToolchain: string;
  executionBoundary: 'worker' | 'coordinator' | 'provider';
  producer: string;
  selectionReason: string;
  evidenceKind: 'process-exit' | 'test-report';
}

export interface VerificationPlan {
  version: typeof assignmentVersion;
  obligations: VerificationObligation[];
  risks: Record<RiskArea, 'covered' | 'not-applicable' | 'unknown'>;
  invalidatedBy: { assignment: string; context: string; policy: string };
}

export interface ExecutionEvidence {
  version: typeof assignmentVersion;
  assignmentDigest: string;
  command: string;
  cwd: string;
  candidate: string;
  environment: string;
  exitCode: number | null;
  inventory: string[];
  evidencePath: string | null;
}

export interface AssignmentGate {
  status: GateStatus;
  blockers: AssignmentDependency[];
  unreadableDependencies: AssignmentDependency[];
  missingContext: SourceReference[];
  identityErrors: string[];
  claimStatus: 'none' | 'held' | 'released' | 'foreign' | 'unknown';
  dispatchable: boolean;
}

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function criterionRecords(description: string): { id: string; text: string }[] {
  const sections = [...description.matchAll(/^##\s+([^\n]+)\n([\s\S]*?)(?=^##\s|(?![\s\S]))/gim)]
    .map((match) => ({ heading: match[1] ?? '', body: match[2] ?? '' }))
    .filter((section) => /acceptance\s+criteria|\brevision\b/i.test(section.heading));
  const records: { id: string; text: string; revision: boolean }[] = [];
  for (const section of sections) {
    const revision = /\brevision\b/i.test(section.heading);
    for (const line of section.body.split('\n')) {
      const text = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)?.[1]?.trim();
      if (text === undefined || text === '') continue;
      const explicit = /^(AC[\w.-]+)\s*:\s*(.*)$/i.exec(text);
      const record =
        explicit === null
          ? { id: `AC-${digest(text).slice(0, 12)}`, text, revision }
          : { id: explicit[1] ?? '', text: explicit[2] ?? '', revision };
      const amended =
        revision && explicit !== null ? records.findIndex(({ id }) => id === record.id) : -1;
      if (amended < 0) records.push(record);
      else records[amended] = record;
    }
  }
  return records.map(({ id, text }) => ({ id, text }));
}

export function classifyRisks(
  paths: readonly string[],
  hasDesign: boolean,
): Record<RiskArea, boolean> {
  const unknown = paths.length === 0;
  const has = (pattern: RegExp) => unknown || paths.some((path) => pattern.test(path));
  let automaticDeployment =
    unknown || paths.some((path) => /(?:^\.github\/|wrangler\.|Dockerfile)/.test(path));
  if (!automaticDeployment) {
    try {
      const closure = dependencyClosure(readWorkspaces(process.cwd()), '@lostgradient/playground');
      automaticDeployment = paths.some((path) => reachesPlaygroundDeployment(path, closure));
    } catch {
      // A broken deployment map cannot justify an automatic deployment without pre-integration proof.
      automaticDeployment = true;
    }
  }
  return {
    'root-scripts': has(/^(?:scripts|components\/examples\/browser\/fixture-support)\//),
    'shared-configuration': has(/(?:^|\/)(?:package\.json|turbo\.json|.*\.(?:json|ya?ml|toml))$/),
    'transitive-consumers': has(/^packages\/|^components\//),
    'dynamic-entrypoints': has(/^applications\/|(?:^|\/)bin\//),
    authorization: has(
      /(?:^|[/_-])(?:auth(?:entication|orization)?|identity|session|access-control)(?=[/_.-]|$)/i,
    ),
    'persistence-protocols': has(
      /(?:^|[/_-])(?:storage|persistence|protocol|database)(?=[/_.-]|$)/i,
    ),
    'installed-artifacts': has(/(?:package\.json|release|publish|payload)/),
    'shared-ui-design': hasDesign || has(/^components\/|^applications\/interborough\//),
    'automatic-deployment': automaticDeployment,
  };
}

export function gateAssignment(
  assignment: Assignment,
  claimStatus: AssignmentGate['claimStatus'],
  identityErrors: readonly string[] = [],
): AssignmentGate {
  const blockers = assignment.dependencies.filter((dependency) => dependency.status === 'open');
  const unreadableDependencies = assignment.dependencies.filter(
    (dependency) => dependency.status === 'unreadable',
  );
  const missingContext = assignment.sourceReferences.filter(
    (reference) => reference.required && reference.access === 'unreadable',
  );
  const valid =
    assignment.version === assignmentVersion &&
    assignment.identity.identifier !== '' &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(assignment.identity.repository) &&
    /^[0-9a-f]{40}$/i.test(assignment.identity.base) &&
    assignment.criteria.every((criterion) => criterion.id !== '' && criterion.text !== '') &&
    new Set(assignment.criteria.map((criterion) => criterion.id)).size ===
      assignment.criteria.length &&
    identityErrors.length === 0 &&
    (assignment.criteria.length > 0 || assignment.classification === 'no-behavior');
  const blocked =
    blockers.length > 0 ||
    unreadableDependencies.length > 0 ||
    missingContext.length > 0 ||
    claimStatus === 'foreign';
  return {
    status: valid ? (blocked ? 'blocked' : 'accepted') : 'invalid',
    blockers,
    unreadableDependencies,
    missingContext,
    identityErrors: [...identityErrors],
    claimStatus,
    dispatchable: valid && !blocked,
  };
}

export function createVerificationPlan(input: {
  assignment: Assignment;
  commands: readonly string[];
  policy: string;
}): VerificationPlan {
  const riskMap = classifyRisks(
    input.assignment.ownedPaths,
    input.assignment.designRows.length > 0,
  );
  const activeRisks = (Object.entries(riskMap) as [RiskArea, boolean][])
    .filter(([, active]) => active)
    .map(([risk]) => risk);
  const criterionIds = input.assignment.criteria.map((criterion) => criterion.id);
  const obligationCriteria =
    criterionIds.length === 0 && input.assignment.classification === 'no-behavior'
      ? ['STATIC']
      : criterionIds;
  const checks =
    input.commands.length === 0 ? ['bun scripts/chef/focused-checks.ts'] : input.commands;
  const obligations: VerificationObligation[] = checks.flatMap((command) =>
    obligationCriteria.map((criterionId) => ({
      criterionId,
      risk: 'static-documentation' as const,
      commandOrProviderJob: command,
      expectedInventory: [],
      relevantInputs: [
        input.assignment.identity.digest,
        ...input.assignment.sourceReferences.map((ref) => ref.digest),
      ],
      environmentToolchain: 'Bun workspace toolchain',
      executionBoundary: 'worker' as const,
      producer: 'scripts/chef/brief.ts',
      selectionReason:
        'Required direct static and documentation verification for the assigned criterion.',
      evidenceKind: 'process-exit' as const,
    })),
  );
  for (const risk of activeRisks)
    obligations.push({
      criterionId: obligationCriteria[0] ?? 'STATIC',
      risk,
      commandOrProviderJob: 'bun scripts/chef/focused-checks.ts',
      expectedInventory: [],
      relevantInputs: input.assignment.ownedPaths,
      environmentToolchain: 'Bun workspace toolchain',
      executionBoundary:
        risk === 'automatic-deployment' || risk === 'installed-artifacts'
          ? 'provider'
          : risk === 'authorization' || risk === 'persistence-protocols'
            ? 'coordinator'
            : 'worker',
      producer: 'scripts/chef/brief.ts',
      selectionReason: `Risk map includes ${risk}.`,
      evidenceKind: 'process-exit',
    });
  return {
    version: assignmentVersion,
    obligations,
    risks: Object.fromEntries(
      (Object.entries(riskMap) as [RiskArea, boolean][]).map(([risk, active]) => [
        risk,
        active ? 'covered' : 'not-applicable',
      ]),
    ) as VerificationPlan['risks'],
    invalidatedBy: {
      assignment: input.assignment.identity.digest,
      context: digest(
        input.assignment.sourceReferences.map((reference) => reference.digest).join(','),
      ),
      policy: digest(input.policy),
    },
  };
}

// --- The evidence plan: what a diff must be verified by, computed from the changed files --------
//
// `computeEvidencePlan` is pure. The caller supplies the repository's files and the unit-test
// selection (`scripts/chef/evidence-plan.ts` wires the real ones), so a test replays a landing's
// changed-file list without a repository or a process. A `requires_full_run` plan names the rule and
// the path that set it.

export type UnitSelectionMode = 'partial' | 'full';

/** The test files one workspace must run, as `scripts/affected-tests.ts` selects them. */
export interface UnitSelection {
  /** The workspace folder (`components/core`), or '' for the repository root. */
  directory: string;
  mode: UnitSelectionMode;
  /** Repository-relative test paths. */
  tests: readonly string[];
}

export interface EvidenceContext {
  /** The slugs of the fixture manifest. */
  knownSlugs: ReadonlySet<string>;
  /** Every repository path that exists. */
  paths: ReadonlySet<string>;
  /** The text of a repository file, or undefined when it cannot be read. */
  read: (path: string) => string | undefined;
  /** The same path as it existed at the comparison base, if available. */
  readPrevious?: (path: string) => string | undefined;
  /** The unit-test selection for the changed paths, with consumers included. */
  selectUnitTests: (changed: readonly string[]) => readonly UnitSelection[];
}

export interface PlannedUnitTests {
  /** The workspace folder, or '' for the repository root. */
  workspace: string;
  /** Workspace-relative test paths. */
  paths: string[];
  /** Whether the workspace's whole suite is selected. */
  full: boolean;
}

export interface FullRunRule {
  rule: string;
  path: string;
}

export interface EvidencePlan {
  changed: string[];
  unit_tests: PlannedUnitTests[];
  /** Directly changed slow and integration tests, grouped by their owning invocation. */
  isolated_tests: PlannedUnitTests[];
  root_checks: ['lint:root', 'typecheck:root'];
  /** Every manifest slug on a token change, otherwise the changed components' slugs. */
  fixture_slugs: string[];
  fixture_specs: string[];
  /** Interborough end-to-end specs as `tests/e2e/<name>.spec.ts`. */
  e2e_specs: string[];
  /** Visual comparisons, with the route or shared interface that selected each capture. */
  visual_comparisons: VisualComparison[];
  /** Routes the change requires compared that no registered hosted capture renders. */
  missing_visual_captures: MissingCapture[];
  requires_full_run: boolean;
  full_run_rules: FullRunRule[];
}

export interface VisualComparison {
  /** An Interborough e2e spec as `tests/e2e/<name>.spec.ts`. */
  specification: string;
  /** Why this capture is required; unlike e2e_specs, this is deliberately visual-only. */
  reason: 'changed-capture' | 'route-consumer' | 'scoped-shell-overlay' | 'shared-interface';
}

/** A route a change requires compared that no registered hosted capture renders. */
export interface MissingCapture {
  /** The route table pattern. */
  route: string;
  /** The data a hosted comparison of it would select. */
  data: CaptureData;
  /** The changed files that require the route. */
  paths: string[];
  /** Specifications outside the hosted registry that capture or visit it, as `tests/…` paths. */
  unregistered: string[];
}

export interface VisualEvidencePlan {
  comparisons: VisualComparison[];
  /** Interface paths requiring a reviewer to confirm the capture witnesses cover the change. */
  review_paths: string[];
  /** Required routes with no registered capture: coverage the coordinator must supply or defer. */
  missing_captures: MissingCapture[];
}

/**
 * Cinder's source: core's, the examples workspace's, and each family workspace's extracted from
 * core (COR-2087), which is every `components/*` workspace but those named here.
 */
const CINDER_WORKSPACE = String.raw`components\/(?!(?:chat|editor|terminal|tokens|foundation)\/)[\w-]+\/src\/`;

const COMPONENT_DIRECTORIES = [
  new RegExp(String.raw`^${CINDER_WORKSPACE}components\/([\w-]+)\/`),
  /^components\/chat\/src\/lib\/components\/([\w-]+)\//,
  /^testing\/browser-fixtures\/src\/fixtures\/([\w-]+)\.svelte$/,
  // The application fixtures the chat, editor and terminal packages own (COR-2080).
  /^(?:components|packages)\/[^/]+\/browser\/fixtures\/([\w-]+)\.svelte$/,
];

const CINDER_SOURCE = new RegExp(`^${CINDER_WORKSPACE}`);
const TOKENS_SOURCE = 'components/tokens/src/';
const FOUNDATION_SOURCE = 'components/foundation/src/';
const E2E_DIRECTORY = 'applications/interborough/tests/e2e/';
const INTERBOROUGH_ROUTES = 'applications/interborough/src/routes/';
const ROUTES_FILE = 'applications/interborough/src/application/routes.ts';
const VIEWS_FILE = 'applications/interborough/src/application/views.ts';
const FIXTURE_SPEC_PATH =
  /^(?:(?:components|packages)\/[^/]+\/browser\/tests|testing\/browser-fixtures\/tests)\/[\w.-]+\.(?:playwright|spec)\.ts$/;
const ISOLATED = /\.(?:slow|integration)\.test\.ts$/;
/**
 * A Playwright specification. Every `*.spec.*` file in the repository is one (Interborough's
 * `tests/e2e` and `tests/panels`, the browser fixtures' `smoke.spec.ts`), and Playwright's `test`
 * calls throw under `bun test` ("did not expect test.beforeAll() to be called here"), so the unit
 * lanes of a dispatch never name one: the import graph selects it as a test file, but the e2e
 * lanes run it.
 */
const PLAYWRIGHT_SPEC = /\.spec\.[cm]?[jt]sx?$/;
/** Whether a selected test file can run under `bun test`: not a specification, not isolated. */
const runsUnderBunTest = (path: string): boolean =>
  !PLAYWRIGHT_SPEC.test(path) && !ISOLATED.test(path);
const TEST_FILE = /\.(?:test|test-support|spec|playwright|bench)\.[cm]?[jt]sx?$/;
const SOURCE_TEST_ID = /data-testid=(?:\{\s*)?["'`]([\w:.-]+)["'`]/g;

const TOKEN_PATH = /^components\/tokens\/src\/(?:tokens\/|styles\/tokens-base\.css$)/;

/** One-way-door paths, per AGENTS.md: persisted formats, wire protocols, published specs. */
export const oneWayDoorRules: readonly { rule: string; pattern: RegExp }[] = [
  {
    rule: 'wire golden: a wire protocol or published-spec snapshot',
    pattern: /(?:^|\/)__fixtures__\/wire-golden\//,
  },
  {
    rule: 'persisted record or checkpoint type: a stored format',
    pattern: /^packages\/[^/]+\/src\/(?:.*\/)?durable\/[^/]*(?:types|version|schema)[^/]*\.ts$/,
  },
  {
    rule: 'persistence layer or migration: a stored format',
    pattern:
      /(?:-persistence\.ts$|(?:^|\/)migrations?\/|^packages\/storage[^/]*\/src\/(?:.*\/)?[^/]*schema[^/]*\.(?:ts|sql)$)/,
  },
  {
    rule: 'protocol module, version or schemas: a versioned wire protocol',
    pattern:
      /^(?:packages|components)\/(?!.*\/tests?\/).*(?:(?:^|[/-])protocol(?:-version|-schemas|-messages|-internals)?|-protocol(?:-[\w]+)?)\.ts$/,
  },
  {
    rule: 'persisted store, ledger, record or codec module: a stored format',
    pattern:
      /^packages\/(?:bureau|memory|operative|weft|conversationalist)\/src\/(?!.*\/tests?\/)(?:.*\/)?(?:[\w-]*(?:-store|-store-core|-record|-ledger|-outbox|-receipts?|-holds|-codec)|durable-event-history|goal-state|snapshot-[\w-]+|history-snapshot|evidence-schema|evidence-projection-schema)\.ts$/,
  },
  {
    rule: 'exported document or stream format: a codec, export schema or its fixtures',
    pattern:
      /^components\/chat\/src\/lib\/session\/stream-event-codec[\w-]*\.ts$|^components\/editor\/src\/lib\/export\/(?:diff-review-export-(?:schema|types|model)\.ts$|__fixtures__\/diff-review\/)/,
  },
  {
    rule: 'worker manifest: the published manifest format a worker declares',
    pattern: /^packages\/weft\/src\/worker\/manifest\/(?!.*\.test)[\w-]+\.ts$/,
  },
  {
    rule: 'format version: a persisted or wire format version',
    pattern:
      /^(?:packages|components)\/(?!.*\/tests?\/).*(?:^|\/)(?:schema|protocol|checkpoint)-version\.ts$/,
  },
  {
    rule: 'serialization module: a persisted or wire encoding',
    pattern:
      /^packages\/(?!.*\/tests?\/).*(?:^|\/)serialization(?!-(?:retry|test-helpers))[\w-]*\.ts$|^packages\/(?!.*\/tests?\/).*\/serialization\/[\w-]+\.ts$/,
  },
  {
    rule: 'compatibility golden: a persisted checkpoint or stored-format fixture',
    pattern:
      /(?:^|\/)(?:checkpoint-compat|__fixtures__\/stored-formats|__fixtures__\/[\w-]*golden[\w-]*)\//,
  },
  {
    rule: 'wire type or protocol definition: a wire protocol',
    pattern:
      /^packages\/(?:bureau\/src\/bureau-types\/|weft\/src\/core\/types\/|armorer\/src\/protocol\/|ventriloquist\/src\/protocol\/|backchannel\/src\/openrpc)|(?:^|\/)workspace-projection-fields\.json$/,
  },
  {
    rule: 'published spec: a schema, OpenAPI, OpenRPC or AsyncAPI document, or the published exports',
    pattern:
      /^packages\/.+\.(?:schema|openapi|openrpc|asyncapi)\.json$|^scripts\/published-exports\.json$/,
  },
];

/** The first one-way-door rule each changed path matches; tests and prose never match. */
export function oneWayDoorMatches(changed: readonly string[]): FullRunRule[] {
  const matches: FullRunRule[] = [];
  for (const path of changed) {
    if (/\.(?:test|test-support)\.[cm]?[jt]sx?$|\.md$/.test(path)) continue;
    const rule = oneWayDoorRules.find(({ pattern }) => pattern.test(path));
    if (rule !== undefined) matches.push({ rule: rule.rule, path });
  }
  return matches;
}

const escapedText = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a spec's file name carries `name` as whole hyphen-separated words. */
export function fileNames(spec: string, name: string): boolean {
  return new RegExp(`(?:^|-)${escapedText(name)}(?:-|\\.)`).test(spec);
}

/** Whether a spec's source names a Cinder component, as `citation` or `Citation`. */
export function sourceNames(source: string, name: string): boolean {
  const pascal = name
    .split('-')
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join('');
  return new RegExp(`(?<![\\w-])(?:${escapedText(name)}|${pascal})(?![\\w-])`).test(source);
}

function supportStem(path: string): string {
  return path.replace(/\.ts$/, '');
}

function fixtureSpecsFor(names: ReadonlySet<string>, context: EvidenceContext): string[] {
  if (names.size === 0) return [];
  const files = [...context.paths].filter(
    (path) =>
      path.endsWith('.ts') &&
      (FIXTURE_SPEC_PATH.test(path) ||
        /^testing\/testing\/src\/playwright\/[^/]+\.ts$/.test(path) ||
        /^(?:components|packages)\/[^/]+\/browser\/tests\/[^/]+\.ts$/.test(path) ||
        /^testing\/browser-fixtures\/tests\/[^/]+\.ts$/.test(path)),
  );
  const named = (path: string): boolean => {
    const file = posix.basename(path);
    const source = context.read(path) ?? '';
    return [...names].some((name) => fileNames(file, name) || sourceNames(source, name));
  };
  // A support file (an oracle table, a helper) names a component for every spec importing it.
  const supports = new Set(
    files.filter((path) => !FIXTURE_SPEC_PATH.test(path) && named(path)).map(supportStem),
  );
  const selected = new Set<string>();
  for (const spec of files.filter((path) => FIXTURE_SPEC_PATH.test(path))) {
    if (
      spec.endsWith('/components.playwright.ts') ||
      spec.endsWith('/components-sweep.playwright.ts')
    )
      continue;
    const source = context.read(spec) ?? '';
    const imported = [...source.matchAll(/from\s+['"](\.[\w./-]+)['"]/g)].map((match) =>
      supportStem(posix.normalize(posix.join(posix.dirname(spec), match[1] ?? ''))),
    );
    if (named(spec) || imported.some((stem) => supports.has(stem))) selected.add(spec);
  }
  return [...selected].toSorted();
}

interface RouteEntry {
  pattern: string;
  /** The `src/routes` folder an inline loader imports, or '' for a named one. */
  directory: string;
  /** The `src/routes` folder a named loader imports, or '' for an inline one. */
  namedDirectory: string;
  view: string | undefined;
}

/** The route table's patterns with the `src/routes` folder each one loads from, when it names one. */
function routeEntries(source: string): RouteEntry[] {
  const entries: RouteEntry[] = [];
  const loaders = namedLoaderImports(
    ts.createSourceFile(ROUTES_FILE, source, ts.ScriptTarget.Latest, true),
  );
  for (const chunk of source.split(/^\s*pattern:\s*/m).slice(1)) {
    const pattern = /^['"`]([^'"`]+)['"`]/.exec(chunk)?.[1];
    if (pattern === undefined) continue;
    const entry = chunk.split(/^\s*\},?$/m)[0] ?? '';
    const named = loaders.get(/\bload:\s*([\w$]+)\s*(?:,|$)/m.exec(entry)?.[1] ?? '');
    entries.push({
      pattern,
      directory: /routes\/([\w-]+)\//.exec(entry)?.[1] ?? '',
      namedDirectory: /routes\/([\w-]+)\//.exec(named ?? '')?.[1] ?? '',
      view: /\bview:\s*['"`]([^'"`]+)['"`]/.exec(entry)?.[1],
    });
  }
  return entries;
}

/** Whether a route renders sources of the folder, through an inline or a named loader. */
const copyRouteOwner = (entry: RouteEntry, directory: string): boolean =>
  entry.directory === directory || entry.namedDirectory === directory;

function unwrappedExpression(expression: ts.Expression): ts.Expression {
  if (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression))
    return unwrappedExpression(expression.expression);
  return ts.isParenthesizedExpression(expression)
    ? unwrappedExpression(expression.expression)
    : expression;
}

function objectPropertyName(property: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(property)) return undefined;
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    return property.name.text;
  return undefined;
}

function viewDefinitions(source: string): Map<string, ts.ObjectLiteralExpression> | undefined {
  const parsed = ts.createSourceFile(VIEWS_FILE, source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === 'VIEWS');
  if (declaration?.initializer === undefined) return undefined;
  const initializer = unwrappedExpression(declaration.initializer);
  if (!ts.isObjectLiteralExpression(initializer)) return undefined;
  const definitions = new Map<string, ts.ObjectLiteralExpression>();
  for (const property of initializer.properties) {
    const name = objectPropertyName(property);
    if (name === undefined || !ts.isPropertyAssignment(property)) return undefined;
    const definition = unwrappedExpression(property.initializer);
    if (!ts.isObjectLiteralExpression(definition) || definitions.has(name)) return undefined;
    definitions.set(name, definition);
  }
  return definitions;
}

function definitionProperties(
  definition: ts.ObjectLiteralExpression,
): Map<string, ts.PropertyAssignment> | undefined {
  const properties = new Map<string, ts.PropertyAssignment>();
  for (const property of definition.properties) {
    const name = objectPropertyName(property);
    if (name === undefined || !ts.isPropertyAssignment(property) || properties.has(name))
      return undefined;
    properties.set(name, property);
  }
  return properties;
}

function staticStringArray(property: ts.PropertyAssignment | undefined): string[] | undefined {
  if (property === undefined) return [];
  const initializer = unwrappedExpression(property.initializer);
  if (!ts.isArrayLiteralExpression(initializer)) return undefined;
  const values: string[] = [];
  for (const element of initializer.elements) {
    if (!ts.isStringLiteral(element)) return undefined;
    values.push(element.text);
  }
  return values;
}

/**
 * The frame's route-owned loading declaration is the one app configuration change whose visual
 * reach is mechanically knowable. Every other edit in `views.ts` remains a shared shell change.
 */
function changedPageLoadingRoutes(
  before: string | undefined,
  after: string | undefined,
  routes: readonly RouteEntry[],
): string[] | undefined {
  if (before === undefined || after === undefined) return undefined;
  const previous = viewDefinitions(before);
  const current = viewDefinitions(after);
  if (previous === undefined || current === undefined || previous.size !== current.size)
    return undefined;

  let changedView: string | undefined;
  let changedPatterns: string[] | undefined;
  for (const [view, previousDefinition] of previous) {
    const currentDefinition = current.get(view);
    if (currentDefinition === undefined) return undefined;
    const previousProperties = definitionProperties(previousDefinition);
    const currentProperties = definitionProperties(currentDefinition);
    if (previousProperties === undefined || currentProperties === undefined) return undefined;
    const propertyNames = new Set([...previousProperties.keys(), ...currentProperties.keys()]);
    const changed = [...propertyNames].filter((name) => {
      if (name === 'pageOwnsLoadingOn') return false;
      return previousProperties.get(name)?.getText() !== currentProperties.get(name)?.getText();
    });
    if (changed.length > 0) return undefined;
    const previousLoading = staticStringArray(previousProperties.get('pageOwnsLoadingOn'));
    const currentLoading = staticStringArray(currentProperties.get('pageOwnsLoadingOn'));
    if (previousLoading === undefined || currentLoading === undefined) return undefined;
    if (previousLoading.join('\0') === currentLoading.join('\0')) continue;
    if (changedView !== undefined) return undefined;
    changedView = view;
    changedPatterns = [...new Set([...previousLoading, ...currentLoading])];
  }
  if (changedView === undefined || changedPatterns === undefined || changedPatterns.length === 0)
    return undefined;
  const registered = new Set(
    routes.filter((route) => route.view === changedView).map((route) => route.pattern),
  );
  return changedPatterns.every((pattern) => registered.has(pattern)) ? changedPatterns : undefined;
}

/** The `src/routes` path each named route loader (`const agentEditor = () => import(…)`) imports. */
function namedLoaderImports(parsed: ts.SourceFile): Map<string, string> {
  const loaders = new Map<string, string>();
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.initializer === undefined ||
        !ts.isArrowFunction(declaration.initializer)
      )
        continue;
      const body = declaration.initializer.body;
      if (!ts.isCallExpression(body) || body.expression.kind !== ts.SyntaxKind.ImportKeyword)
        continue;
      const [specifier] = body.arguments;
      if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
      const path = relativeImportPath(ROUTES_FILE, specifier.text);
      if (path !== undefined) loaders.set(declaration.name.text, path);
    }
  }
  return loaders;
}

function namedRouteLoaderPaths(source: string): Set<string> {
  const parsed = ts.createSourceFile(ROUTES_FILE, source, ts.ScriptTarget.Latest, true);
  const loaders = namedLoaderImports(parsed);
  const paths = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'load') {
      if (ts.isIdentifier(node.initializer)) {
        const path = loaders.get(node.initializer.text);
        if (path !== undefined) paths.add(path);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(parsed, visit);
  return paths;
}

/** A pattern's literal prefix: `/chats/:chat` is `/chats/`. */
function staticPrefix(pattern: string): string {
  const colon = pattern.indexOf(':');
  return colon < 0 ? pattern : pattern.slice(0, colon);
}

/**
 * The changes whose plan is the whole Interborough suite or every fixture slug. Neither fits a
 * targeted dispatch: `targeted-checks.yml` gives the suite one 30-minute job where `main.yml` runs
 * it as four shards of about 23 minutes, and the all-slug sweep is a 31 to 41 minute shard. Each
 * match names its rule and the first path that matched it.
 */
export function wholeSuiteMatches(changed: readonly string[]): FullRunRule[] {
  const matches: FullRunRule[] = [];
  const shared = changed.find(
    (path) =>
      (CINDER_SOURCE.test(path) ||
        path.startsWith(TOKENS_SOURCE) ||
        path.startsWith(FOUNDATION_SOURCE)) &&
      !TEST_FILE.test(path) &&
      !path.endsWith('.md') &&
      !path.includes('/documentation/'),
  );
  if (shared !== undefined)
    matches.push({
      rule: 'whole-suite: shared Cinder component or token change reaches the whole Interborough suite',
      path: shared,
    });
  if (changed.includes(ROUTES_FILE))
    matches.push({
      rule: 'whole-suite: route table change reaches the whole Interborough suite',
      path: ROUTES_FILE,
    });
  const token = changed.find((path) => TOKEN_PATH.test(path));
  if (token !== undefined)
    matches.push({
      rule: 'whole-suite: token change reaches every fixture slug',
      path: token,
    });
  return matches;
}

function e2eSpecsFor(changed: readonly string[], context: EvidenceContext): string[] {
  const specs = [...context.paths].filter(
    (path) => path.startsWith(E2E_DIRECTORY) && path.endsWith('.spec.ts'),
  );
  const specPath = (path: string) => path.slice('applications/interborough/'.length);
  // `affected-tests.ts` never reaches Playwright, so a change every page renders runs the suite.
  if (wholeSuiteMatches(changed).some(({ rule }) => rule.includes('Interborough')))
    return specs.map(specPath).toSorted();
  const selected = new Set<string>();
  for (const path of changed) if (specs.includes(path)) selected.add(specPath(path));
  // A rule in `computed-path-tests.ts` can name a specification a change needs as related evidence.
  for (const spec of computedPathSpecs(changed, (path) => specs.includes(path)))
    selected.add(specPath(spec));
  const routesSource = context.read(ROUTES_FILE);
  const directories = new Set(
    changed
      .filter((path) => path.startsWith(INTERBOROUGH_ROUTES))
      .map((path) => path.slice(INTERBOROUGH_ROUTES.length).split('/')[0] ?? ''),
  );
  const prefixes =
    routesSource === undefined
      ? []
      : routeEntries(routesSource)
          .filter((entry) => entry.directory !== '' && directories.has(entry.directory))
          .map((entry) => staticPrefix(entry.pattern));
  const ids = new Set<string>();
  for (const path of changed) {
    if (TEST_FILE.test(path) || !/\.(?:svelte|ts)$/.test(path)) continue;
    if (!path.startsWith('applications/interborough/src/') && !path.startsWith('components/'))
      continue;
    for (const match of (context.read(path) ?? '').matchAll(SOURCE_TEST_ID))
      ids.add(match[1] ?? '');
  }
  for (const spec of specs) {
    const source = context.read(spec) ?? '';
    const route = prefixes.some((prefix) =>
      prefix === '/'
        ? /['"`]\/['"`]/.test(source)
        : new RegExp(`['"\`]${escapedText(prefix.replace(/\/$/, ''))}`).test(source),
    );
    const id = [...ids].some((value) =>
      new RegExp(`['"\`]${escapedText(value)}['"\`]`).test(source),
    );
    if (route || id) selected.add(specPath(spec));
  }
  return [...selected].toSorted();
}

function capturedRoutes(source: string): string[] {
  return [...source.matchAll(/route:\s*'(\/[^']*)'/g)].map((match) => match[1] ?? '');
}

function navigatedRoutes(source: string): string[] {
  return [...source.matchAll(/(?:goto|visit)\(\s*'(\/[^']*)'/g)].map((match) => match[1] ?? '');
}

function routeMatches(pattern: string, route: string): boolean {
  const pieces = pattern.split('/').filter(Boolean);
  const expression = pieces
    .map((piece) => {
      const parameter = /^:([\w-]+)(\?)?$/.exec(piece);
      if (parameter === null) return `/${escapedText(piece)}`;
      return parameter[2] === '?' ? '(?:/[^/?]+)?' : '/[^/?]+';
    })
    .join('');
  return new RegExp(`^${expression === '' ? '/' : expression}$`).test(route);
}

/**
 * The specifications the hosted capture workflow can run, from its registry
 * (`design-review-capture.ts`). A test that merely calls a capture helper is not one of them: the
 * workflow rejects its name before any browser starts, so a comparison never names it.
 */
function visualCaptureSpecs(context: EvidenceContext): string[] {
  return [...registeredCaptures(context.read(captureProducer), context.paths).keys()].toSorted();
}

const QUICK_SETTINGS = 'applications/interborough/src/application/shell/quick-settings.svelte';
const SETTINGS_COPY = 'applications/interborough/src/application/copy/settings.ts';
const QUICK_SETTINGS_WITNESS = 'applications/interborough/tests/e2e/shell-chrome.spec.ts';
const QUICK_SETTINGS_TRIGGER_BEFORE = `    <Button
      variant="ghost"
      iconOnly
      quiet
      class="weft-shell-topbar-control"
      aria-label={QUICK_SETTINGS_COPY.trigger}
      title={QUICK_SETTINGS_COPY.trigger}
      onclick={() => (open = !open)}
    >
      <SlidersHorizontal aria-hidden="true" size={16} />
    </Button>`;
const QUICK_SETTINGS_TRIGGER_AFTER = `    <Tooltip text={QUICK_SETTINGS_COPY.triggerHelp}>
      <Button
        variant="ghost"
        iconOnly
        quiet
        class="weft-shell-topbar-control"
        aria-label={QUICK_SETTINGS_COPY.trigger}
        onclick={() => (open = !open)}
      >
        <SlidersHorizontal aria-hidden="true" size={16} />
      </Button>
    </Tooltip>`;

function isQuickSettingsTooltipOnly(
  before: string | undefined,
  after: string | undefined,
): boolean {
  if (before === undefined || after === undefined) return false;
  const withTooltipImport = before.replace(
    '    ThemeSwitch,\n',
    '    ThemeSwitch,\n    Tooltip,\n',
  );
  return (
    withTooltipImport.replace(QUICK_SETTINGS_TRIGGER_BEFORE, QUICK_SETTINGS_TRIGGER_AFTER) === after
  );
}

export interface ScopedShellOverlayWitness {
  paths: string[];
  specification: string;
}

/**
 * The shell normally needs every registered comparison. This is the one independently reviewed
 * exception: shell-chrome mounts both Quick settings states and its fine-pointer tooltip. Keep the
 * source boundary deliberately small so a navigation, layout, or unknown shell edit falls back to
 * the broad plan.
 */
export function scopedShellOverlayWitnesses(
  changed: readonly string[],
  context: EvidenceContext,
): ScopedShellOverlayWitness[] {
  const runtime = changed.filter(
    (path) => path.startsWith('applications/interborough/src/') && !TEST_FILE.test(path),
  );
  if (
    runtime.length === 0 ||
    runtime.some((path) => path !== QUICK_SETTINGS && path !== SETTINGS_COPY)
  )
    return [];
  if (
    runtime.includes(QUICK_SETTINGS) &&
    !isQuickSettingsTooltipOnly(
      context.readPrevious?.(QUICK_SETTINGS),
      context.read(QUICK_SETTINGS),
    )
  )
    return [];
  if (runtime.includes(SETTINGS_COPY)) {
    const members = changedCopyMembers(
      context.readPrevious?.(SETTINGS_COPY),
      context.read(SETTINGS_COPY),
    );
    if (
      members === undefined ||
      members.some(
        ({ binding, members: changedMembers }) =>
          binding !== 'QUICK_SETTINGS_COPY' ||
          changedMembers.some((member) => member.length !== 1 || member[0] !== 'triggerHelp'),
      )
    )
      return [];
  }
  if (!visualCaptureSpecs(context).includes(QUICK_SETTINGS_WITNESS)) return [];
  return [
    {
      paths: runtime.toSorted(),
      specification: QUICK_SETTINGS_WITNESS.slice('applications/interborough/'.length),
    },
  ];
}

/** Playwright specifications outside the registry that capture or visit a route: behavioral only. */
function unregisteredRenderers(context: EvidenceContext, registered: readonly string[]): string[] {
  return [...context.paths]
    .filter(
      (path) =>
        /^applications\/interborough\/tests\/(?:e2e|panels)\/.+\.spec\.ts$/.test(path) &&
        !registered.includes(path),
    )
    .toSorted();
}

/** A member path inside an exported copy object, such as `['toolPicker', 'title']`. */
type CopyMember = readonly string[];

/** The members one exported copy binding changed by literal text alone. */
interface CopyChange {
  binding: string;
  members: CopyMember[];
}

const propertyName = (property: ts.ObjectLiteralElementLike): string | undefined =>
  ts.isPropertyAssignment(property) &&
  (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ? property.name.text
    : undefined;

/** Text-only values: a string, or an object or array of them. These carry no logic to re-run. */
function isLiteralTree(node: ts.Expression): boolean {
  if (ts.isStringLiteral(node)) return true;
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every(
      (property) =>
        propertyName(property) !== undefined &&
        ts.isPropertyAssignment(property) &&
        isLiteralTree(property.initializer),
    );
  return ts.isArrayLiteralExpression(node) && node.elements.every(isLiteralTree);
}

const unwrapped = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)
    ? unwrapped(node.expression)
    : node;

function diffCopyObject(
  before: ts.ObjectLiteralExpression,
  after: ts.ObjectLiteralExpression,
  path: CopyMember,
  members: CopyMember[],
): boolean {
  const named = (node: ts.ObjectLiteralExpression) =>
    node.properties.flatMap((property) => {
      const name = propertyName(property);
      return name !== undefined && ts.isPropertyAssignment(property)
        ? [{ name, value: property.initializer }]
        : [];
    });
  const opaque = (node: ts.ObjectLiteralExpression) =>
    node.properties.filter((property) => propertyName(property) === undefined);
  const previous = named(before);
  const next = named(after);
  const previousNames = previous.map(({ name }) => name);
  const nextNames = next.map(({ name }) => name);
  if (new Set(previousNames).size !== previousNames.length) return false;
  if (new Set(nextNames).size !== nextNames.length) return false;
  const [leftOpaque, rightOpaque] = [opaque(before), opaque(after)];
  if (
    leftOpaque.length !== rightOpaque.length ||
    leftOpaque.some((property, index) => property.getText() !== rightOpaque[index]?.getText())
  )
    return false;
  // A reordered object changes what iterating it reads, so the common keys keep their order.
  const common = previousNames.filter((name) => nextNames.includes(name));
  if (common.join('\0') !== nextNames.filter((name) => previousNames.includes(name)).join('\0'))
    return false;
  for (const { name, value } of previous) {
    const counterpart = next.find((candidate) => candidate.name === name);
    if (counterpart === undefined) {
      if (!isLiteralTree(value)) return false;
      members.push([...path, name]);
    } else if (
      !diffCopyValue(unwrapped(value), unwrapped(counterpart.value), [...path, name], members)
    )
      return false;
  }
  for (const { name, value } of next) {
    if (previousNames.includes(name)) continue;
    if (!isLiteralTree(value)) return false;
    members.push([...path, name]);
  }
  return true;
}

/** Records each member whose literal text differs; false when anything else differs. */
function diffCopyValue(
  before: ts.Expression,
  after: ts.Expression,
  path: CopyMember,
  members: CopyMember[],
): boolean {
  if (ts.isStringLiteral(before) && ts.isStringLiteral(after)) {
    if (before.text !== after.text) members.push(path);
    return true;
  }
  if (ts.isObjectLiteralExpression(before) && ts.isObjectLiteralExpression(after))
    return diffCopyObject(before, after, path, members);
  if (ts.isArrayLiteralExpression(before) && ts.isArrayLiteralExpression(after)) {
    if (before.elements.length !== after.elements.length) return false;
    return before.elements.every((element, index) =>
      diffCopyValue(
        unwrapped(element),
        unwrapped(after.elements[index] ?? element),
        [...path, String(index)],
        members,
      ),
    );
  }
  return before.getText() === after.getText();
}

/**
 * The members of a copy module that differ by literal text alone, or undefined when anything else
 * (logic, structure, another statement) differs: only text can be narrowed through its consumers.
 */
function changedCopyMembers(
  before: string | undefined,
  after: string | undefined,
): CopyChange[] | undefined {
  if (before === undefined || after === undefined) return undefined;
  const left = ts.createSourceFile('copy.ts', before, ts.ScriptTarget.Latest, true);
  const right = ts.createSourceFile('copy.ts', after, ts.ScriptTarget.Latest, true);
  if (left.statements.length !== right.statements.length) return undefined;
  const changes: CopyChange[] = [];
  for (const [index, statement] of left.statements.entries()) {
    const counterpart = right.statements[index];
    if (counterpart === undefined) return undefined;
    if (statement.getText() === counterpart.getText()) continue;
    if (!ts.isVariableStatement(statement) || !ts.isVariableStatement(counterpart))
      return undefined;
    const oldDeclaration = statement.declarationList.declarations[0];
    const newDeclaration = counterpart.declarationList.declarations[0];
    if (
      statement.declarationList.declarations.length !== 1 ||
      counterpart.declarationList.declarations.length !== 1 ||
      oldDeclaration === undefined ||
      newDeclaration === undefined ||
      !ts.isIdentifier(oldDeclaration.name) ||
      !ts.isIdentifier(newDeclaration.name) ||
      oldDeclaration.name.text !== newDeclaration.name.text ||
      oldDeclaration.initializer === undefined ||
      newDeclaration.initializer === undefined
    )
      return undefined;
    const oldValue = unwrapped(oldDeclaration.initializer);
    const newValue = unwrapped(newDeclaration.initializer);
    // Everything around the value (`export const X = {` ... `} as const;`) must be identical.
    const around = (node: ts.Node, value: ts.Node) => [
      node.getText().slice(0, value.getStart() - node.getStart()),
      node.getText().slice(value.getEnd() - node.getStart()),
    ];
    if (around(statement, oldValue).join('\0') !== around(counterpart, newValue).join('\0'))
      return undefined;
    const members: CopyMember[] = [];
    if (!diffCopyValue(oldValue, newValue, [], members)) return undefined;
    if (members.length > 0) changes.push({ binding: oldDeclaration.name.text, members });
  }
  return changes.length > 0 ? changes : undefined;
}

/**
 * The repository path a relative specifier, or the workspace-root alias (`~/`, the importing
 * workspace's own tsconfig `paths`), names from `sourcePath`. A workspace sits two directories below
 * the repository root.
 */
function relativeImportPath(sourcePath: string, specifier: string): string | undefined {
  if (specifier.startsWith('~/')) {
    return `${sourcePath.split('/').slice(0, 2).join('/')}/${specifier.slice(2)}`;
  }
  if (!specifier.startsWith('.')) return undefined;
  const pieces = [...sourcePath.split('/').slice(0, -1), ...specifier.split('/')];
  const resolved: string[] = [];
  for (const piece of pieces) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') resolved.pop();
    else resolved.push(piece);
  }
  return resolved.join('/');
}

interface CopyImports {
  /** The local names that read each exported binding. */
  locals: Map<string, string[]>;
  ranges: { start: number; end: number }[];
}

/**
 * What a source imports from one copy module: null when the import cannot be followed (a
 * namespace, default or side-effect import), undefined when the source does not import the module.
 */
function copyImports(
  source: string,
  sourcePath: string,
  copy: string,
): CopyImports | null | undefined {
  const target = `applications/interborough/src/application/copy/${copy}.ts`;
  const parsed = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
  let found: CopyImports | undefined;
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    if (relativeImportPath(sourcePath, statement.moduleSpecifier.text) !== target) continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (clause === undefined || clause.name !== undefined || bindings === undefined) return null;
    if (!ts.isNamedImports(bindings)) return null;
    found ??= { locals: new Map(), ranges: [] };
    found.ranges.push({ start: statement.getFullStart(), end: statement.end });
    for (const element of bindings.elements) {
      const exported = (element.propertyName ?? element.name).text;
      found.locals.set(exported, [...(found.locals.get(exported) ?? []), element.name.text]);
    }
  }
  return found;
}

/** Whether a read of `chain` can reach a member: one path is a prefix of the other. */
const chainReaches = (chain: readonly string[], member: CopyMember): boolean => {
  const shared = Math.min(chain.length, member.length);
  return chain.slice(0, shared).every((segment, index) => segment === member[index]);
};

/**
 * Whether the text reads a changed member through `name`. Only statically named property reads of
 * other members rule it out: the bare binding, an alias, a destructure or a computed key reads
 * everything beneath the part of the path it names.
 */
function readsChangedMember(source: string, name: string, members: readonly CopyMember[]): boolean {
  const reference = new RegExp(
    `(?<![\\w$])(?<![^.]\\.)${escapedText(name)}(?![\\w$])((?:\\s*\\??\\.\\s*[\\w$]+|\\s*\\[\\s*(?:'[^']*'|"[^"]*")\\s*\\])*)`,
    'g',
  );
  return [...source.matchAll(reference)].some((match) => {
    const chain = [...(match[1] ?? '').matchAll(/[.[]\s*(?:'([^']*)'|"([^"]*)"|([\w$]+))/g)].map(
      (segment) => segment[1] ?? segment[2] ?? segment[3] ?? '',
    );
    return members.some((member) => chainReaches(chain, member));
  });
}

function usesChangedCopy(
  source: string,
  sourcePath: string,
  copy: string,
  changes: readonly CopyChange[] | undefined,
): boolean {
  const imports = copyImports(source, sourcePath, copy);
  if (imports === undefined) return false;
  if (changes === undefined || imports === null) return true;
  let text = source;
  for (const { start, end } of imports.ranges.toSorted((a, b) => b.start - a.start))
    text = text.slice(0, start) + text.slice(end);
  return changes.some(({ binding, members }) =>
    (imports.locals.get(binding) ?? []).some((local) => readsChangedMember(text, local, members)),
  );
}

/** Whether the copy module reads a changed member itself, as one object built from another does. */
function copyReadsItself(source: string, changes: readonly CopyChange[]): boolean {
  return changes.some(({ binding, members }) =>
    readsChangedMember(
      source.replace(new RegExp(`\\b${escapedText(binding)}\\b(?=\\s*(?::[^=]*)?=)`), ''),
      binding,
      members,
    ),
  );
}

/**
 * The visual subset of a behavioral plan. Behavioral tests deliberately over-approximate a route's
 * users (navigation, recovery and shell assertions); a before-and-after comparison instead follows
 * a changed capture, the route it captures, or an actually shared UI surface. Unknown consumers are
 * retained as an independent-review obligation rather than guessed into a broad visual sweep.
 */
export function computeVisualEvidencePlan(
  changed: readonly string[],
  context: EvidenceContext,
): VisualEvidencePlan {
  const captureSpecs = visualCaptureSpecs(context);
  const specification = (path: string) => path.slice('applications/interborough/'.length);
  const selected = new Map<string, VisualComparison['reason']>();
  const scopedOverlays = scopedShellOverlayWitnesses(changed, context);
  const scopedPaths = new Set(scopedOverlays.flatMap(({ paths }) => paths));
  const reviewPaths = new Set(
    changed.filter((path) => path.startsWith('components/') && isInterfacePath(path)),
  );
  const interboroughPaths = changed.filter((path) => path.startsWith('applications/interborough/'));
  const whole = wholeSuiteMatches(interboroughPaths).some(({ rule }) =>
    rule.includes('Interborough'),
  );
  const routesSource = context.read(ROUTES_FILE) ?? '';
  const entries = routeEntries(routesSource);
  const namedLoaders = namedRouteLoaderPaths(routesSource);
  const viewLoadingRoutes = changed.includes(VIEWS_FILE)
    ? changedPageLoadingRoutes(
        context.readPrevious?.(VIEWS_FILE),
        context.read(VIEWS_FILE),
        entries,
      )
    : undefined;
  const copyDirectories = new Map<string, string[]>();
  const sharedShell = changed.some((path) => {
    if (scopedPaths.has(path)) return false;
    if (path === 'applications/interborough/src/styles/app.css') return true;
    if (!path.startsWith('applications/interborough/src/application/') || TEST_FILE.test(path))
      return false;
    if (path === VIEWS_FILE && viewLoadingRoutes !== undefined) return false;
    const copy = /^applications\/interborough\/src\/application\/copy\/([\w-]+)\.ts$/.exec(
      path,
    )?.[1];
    if (copy === undefined) return true;

    // Literal text narrows to the sources that read the changed members. Any other change reaches
    // everything the module exports, so each importer counts and several routes are shared.
    const changes = changedCopyMembers(context.readPrevious?.(path), context.read(path));
    if (changes !== undefined && copyReadsItself(context.read(path) ?? '', changes)) return true;
    const consumers = new Set<string>();
    for (const source of context.paths) {
      if (
        source === path ||
        !source.startsWith('applications/interborough/src/') ||
        !/\.(?:svelte|ts)$/.test(source) ||
        TEST_FILE.test(source) ||
        !usesChangedCopy(context.read(source) ?? '', source, copy, changes)
      )
        continue;
      if (!source.startsWith(INTERBOROUGH_ROUTES)) return true;
      consumers.add(source.slice(INTERBOROUGH_ROUTES.length).split('/')[0] ?? '');
      if (changes === undefined && consumers.size > 1) return true;
    }
    const directories = consumers.size > 0 ? [...consumers].toSorted() : [copy];
    if (directories.some((name) => !entries.some((entry) => copyRouteOwner(entry, name))))
      return true;
    copyDirectories.set(path, directories);
    return false;
  });
  if (whole || sharedShell) {
    for (const path of captureSpecs) selected.set(specification(path), 'shared-interface');
    return {
      comparisons: [...selected].map(([path, reason]) => ({ specification: path, reason })),
      review_paths: [...reviewPaths].toSorted(),
      missing_captures: [],
    };
  }

  for (const overlay of scopedOverlays) {
    selected.set(overlay.specification, 'scoped-shell-overlay');
    for (const path of overlay.paths) reviewPaths.add(path);
  }

  const changedCaptures = changed.filter((path) => captureSpecs.includes(path));
  for (const path of changedCaptures) selected.set(specification(path), 'changed-capture');
  const ownedRoutes = changedCaptures.flatMap((path) => capturedRoutes(context.read(path) ?? ''));
  const requiredPatterns = new Map<string, Set<string>>();
  for (const path of changed) {
    if (!path.startsWith('applications/interborough/src/') || TEST_FILE.test(path)) continue;
    if (namedLoaders.has(path)) reviewPaths.add(path);
    if (path === VIEWS_FILE && viewLoadingRoutes !== undefined) {
      reviewPaths.add(path);
      for (const pattern of viewLoadingRoutes) {
        const files = requiredPatterns.get(pattern) ?? new Set<string>();
        files.add(path);
        requiredPatterns.set(pattern, files);
      }
      continue;
    }
    const copied = copyDirectories.get(path);
    const directories = path.startsWith(INTERBOROUGH_ROUTES)
      ? [path.slice(INTERBOROUGH_ROUTES.length).split('/')[0] ?? '']
      : (copied ?? [
          /^applications\/interborough\/src\/styles\/([\w-]+)\.css$/.exec(path)?.[1] ?? '',
        ]);
    // A route file edit reaches the routes that load it inline. Copy read by a folder's sources
    // reaches every route that renders any of them, including through a named shared loader.
    const patterns = entries
      .filter((entry) =>
        copied === undefined
          ? directories.some((name) => name === entry.directory)
          : directories.some((name) => copyRouteOwner(entry, name)),
      )
      .map((entry) => entry.pattern);
    if (patterns.length === 0) reviewPaths.add(path);
    for (const pattern of patterns) {
      // An owner capture narrows only the route it actually renders, and a reviewer must still
      // confirm that the changed behavior is visible there. Other routes retain their consumers.
      if (ownedRoutes.some((route) => routeMatches(pattern, route))) {
        reviewPaths.add(path);
        continue;
      }
      const files = requiredPatterns.get(pattern) ?? new Set<string>();
      files.add(path);
      requiredPatterns.set(pattern, files);
    }
  }

  const matchedPatterns = new Set<string>();
  for (const path of captureSpecs) {
    const routes = capturedRoutes(context.read(path) ?? '');
    for (const pattern of requiredPatterns.keys()) {
      if (!routes.some((route) => routeMatches(pattern, route))) continue;
      matchedPatterns.add(pattern);
      selected.set(specification(path), selected.get(specification(path)) ?? 'route-consumer');
    }
  }
  // A route no registered capture renders cannot be compared on the hosted workflow. Report it with
  // the behavioral specifications that do render it, and keep its files for an independent witness.
  const renderers = unregisteredRenderers(context, captureSpecs);
  const missing: MissingCapture[] = [];
  for (const [pattern, files] of requiredPatterns) {
    if (matchedPatterns.has(pattern)) continue;
    for (const path of files) reviewPaths.add(path);
    missing.push({
      route: pattern,
      data: 'showcase',
      paths: [...files].toSorted(),
      unregistered: renderers
        .filter((path) => {
          const source = context.read(path) ?? '';
          return [...capturedRoutes(source), ...navigatedRoutes(source)].some((route) =>
            routeMatches(pattern, route),
          );
        })
        .map(specification),
    });
  }
  return {
    comparisons: [...selected]
      .map(([path, reason]) => ({ specification: path, reason }))
      .toSorted((left, right) => left.specification.localeCompare(right.specification)),
    review_paths: [...reviewPaths].toSorted(),
    missing_captures: missing.toSorted((left, right) => left.route.localeCompare(right.route)),
  };
}

function unitTestsFor(changed: readonly string[], context: EvidenceContext): PlannedUnitTests[] {
  const byWorkspace = new Map<string, { paths: Set<string>; full: boolean }>();
  const lane = (directory: string) => {
    const existing = byWorkspace.get(directory);
    if (existing !== undefined) return existing;
    const created = { paths: new Set<string>(), full: false };
    byWorkspace.set(directory, created);
    return created;
  };
  const strip = (directory: string, path: string) =>
    directory === '' ? path : path.slice(directory.length + 1);
  for (const selection of context.selectUnitTests(changed)) {
    const target = lane(selection.directory);
    if (selection.mode === 'full') target.full = true;
    for (const test of selection.tests)
      if (runsUnderBunTest(test)) target.paths.add(strip(selection.directory, test));
  }
  // The import graph misses tests that read workspace files by a computed path, such as Cinder's
  // `api-contract.test.ts`; `scripts/computed-path-tests.ts` lists them for both planners.
  for (const { path, workspace } of computedPathTests(changed, context.paths))
    if (runsUnderBunTest(path)) lane(workspace).paths.add(strip(workspace, path));
  return [...byWorkspace]
    .filter(([, { paths, full }]) => paths.size > 0 || full)
    .map(([workspace, { paths, full }]) => ({ workspace, paths: [...paths].toSorted(), full }))
    .toSorted((a, b) => a.workspace.localeCompare(b.workspace));
}

/**
 * The isolated tests edited by this change. Unlike unit selection, this deliberately does not
 * follow consumers: the hosted isolated lane proves the exact regression through its owner's
 * `test:slow` (or root `test:self:slow`) invocation and must not grow into a broad suite.
 */
function isolatedTestsFor(
  changed: readonly string[],
  context: EvidenceContext,
): PlannedUnitTests[] {
  const changedIsolated = new Set(
    changed.filter((path) => ISOLATED.test(path) && context.paths.has(path)),
  );
  const byWorkspace = new Map<string, Set<string>>();
  for (const selection of context.selectUnitTests(changed)) {
    for (const test of selection.tests) {
      if (!changedIsolated.has(test)) continue;
      const workspace = selection.directory;
      const paths = byWorkspace.get(workspace) ?? new Set<string>();
      paths.add(workspace === '' ? test : test.slice(workspace.length + 1));
      byWorkspace.set(workspace, paths);
    }
  }
  // An edited root test normally appears in the selector above. Keep it accountable if a narrow
  // selector implementation omits it: it is owned by the root invocation, not silently dropped.
  for (const path of changedIsolated) {
    const found = [...byWorkspace.entries()].some(([workspace, paths]) =>
      paths.has(workspace === '' ? path : path.slice(workspace.length + 1)),
    );
    if (!found) {
      const root = byWorkspace.get('') ?? new Set<string>();
      root.add(path);
      byWorkspace.set('', root);
    }
  }
  return [...byWorkspace]
    .map(([workspace, paths]) => ({ workspace, paths: [...paths].toSorted(), full: false }))
    .toSorted((left, right) => left.workspace.localeCompare(right.workspace));
}

function fixtureComponentNames(changed: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const path of changed)
    for (const pattern of COMPONENT_DIRECTORIES) {
      const slug = pattern.exec(path)?.[1];
      if (slug !== undefined) names.add(slug);
    }
  return names;
}

/** Whether a visual diff can select a fixture, including one available only at its base. */
export function needsFixtureInventory(changed: readonly string[]): boolean {
  return fixtureComponentNames(changed).size > 0 || changed.some((path) => TOKEN_PATH.test(path));
}

/** Fixture slugs selected directly by changed paths, including in a mixed wildcard plan. */
export function concreteFixtureSlugs(
  changed: readonly string[],
  knownSlugs: ReadonlySet<string>,
): string[] {
  return [...fixtureComponentNames(changed)].filter((slug) => knownSlugs.has(slug)).toSorted();
}

/**
 * The fixture slugs a diff plans: every known slug for a token change, otherwise the components
 * its paths name. The one derivation behind the evidence plan and the fixture selection, so a
 * caller that drops identical moves from `changed` plans from the same paths the gate checks.
 */
function plannedFixtureSlugs(
  changed: readonly string[],
  knownSlugs: ReadonlySet<string>,
): string[] {
  return changed.some((path) => TOKEN_PATH.test(path))
    ? [...knownSlugs].toSorted()
    : concreteFixtureSlugs(changed, knownSlugs);
}

/**
 * The fixture slugs a fixture comparison of a diff must select: those it plans (only those its
 * paths name, under a wildcard plan) that the component screenshot sweep renders. Terminal and Chat
 * stress capture their own cases outside the sweep, so a comparison renders no image for either;
 * the fixture suite still runs them from the plan.
 */
export function comparedFixtureSlugs(
  changed: readonly string[],
  knownSlugs: ReadonlySet<string>,
  wildcard: boolean,
): string[] {
  const planned = wildcard
    ? concreteFixtureSlugs(changed, knownSlugs)
    : plannedFixtureSlugs(changed, knownSlugs);
  return planned.filter(sweepRendersComponent);
}

/** The evidence a diff requires, computed from its changed files. Pure. */
export function computeEvidencePlan(
  changed: readonly string[],
  context: EvidenceContext,
  visual: { paths: readonly string[]; slugs: ReadonlySet<string> } = {
    paths: changed,
    slugs: context.knownSlugs,
  },
): EvidencePlan {
  const names = fixtureComponentNames(changed);
  const fixtureSpecs = new Set(fixtureSpecsFor(names, context));
  for (const path of changed) if (FIXTURE_SPEC_PATH.test(path)) fixtureSpecs.add(path);
  const matches = [...oneWayDoorMatches(changed), ...wholeSuiteMatches(changed)];
  const visualEvidence = computeVisualEvidencePlan(changed, context);
  return {
    changed: [...changed],
    unit_tests: unitTestsFor(changed, context),
    isolated_tests: isolatedTestsFor(changed, context),
    root_checks: ['lint:root', 'typecheck:root'],
    fixture_slugs: plannedFixtureSlugs(visual.paths, visual.slugs),
    fixture_specs: [...fixtureSpecs].toSorted(),
    e2e_specs: e2eSpecsFor(changed, context),
    visual_comparisons: visualEvidence.comparisons,
    missing_visual_captures: visualEvidence.missing_captures,
    requires_full_run: matches.length > 0,
    full_run_rules: matches,
  };
}

/** An automatic receipt can prove a scoped plan with no browser lanes. */
export function supportsAutomaticPullRequestEvidence(plan: EvidencePlan): boolean {
  return (
    !plan.requires_full_run &&
    plan.fixture_slugs.length === 0 &&
    plan.fixture_specs.length === 0 &&
    plan.e2e_specs.length === 0
  );
}
