// Validate the coordinator's copied visual evidence without executing candidate code.
//
// A comparison binds to the exact head that was captured. A successor commit that only edits unit
// tests has the same capture inputs, so `carry` records a receipt that names both commits and what
// was checked, and the verifier then holds the approved head's own evidence to its existing checks.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import {
  applicationPath,
  captureInventory,
  captureProducer,
  selectableSpecifications,
} from './capture-inventory.ts';
import {
  additionalCaptureBundle,
  additionalCapturesFile,
  decodeCaptureScope,
  sameList,
  specificationPath,
} from './comparison-capture-scope.ts';
import {
  comparisonDigest,
  comparisonRecord,
  designVerdictPath,
  diffReport,
  readComparisonSourceBytes,
  sourcesPass,
} from './design-verdict.ts';
import { unreachedComponentPaths } from './interborough-reach.ts';
import { fixtureComparisonProblem } from './landing-fixture-comparison.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  requireOption,
  UsageError,
  type Runner,
} from './process-runner.ts';
import { computeVisualEvidencePlan, scopedShellOverlayWitnesses } from './verification-plan.ts';

const captureModes = ['showcase', 'stress', 'both'] as const;

const reviewReceipt = z.object({
  head: z.string(),
  captureScopeDigests: z.array(z.string()),
  witnesses: z.record(z.string(), z.array(specificationPath).min(1)),
  fixtureWitnesses: z.record(z.string(), z.array(z.string()).min(1)).optional(),
  mountedOverlayWitnesses: z
    .record(
      z.string(),
      z.object({
        closed: z.object({ light: z.string().min(1), dark: z.string().min(1) }),
        opened: z.object({ light: z.string().min(1), dark: z.string().min(1) }),
      }),
    )
    .default({}),
  behavioralGaps: z.unknown().default({}),
});

const overlayState = {
  closed: 'shell-home',
  opened: 'quick-settings-tooltip-open',
} as const;

function exactOverlayFrames(
  report: z.infer<typeof diffReport>,
  specification: string,
): Record<keyof typeof overlayState, Record<'light' | 'dark', string>> | undefined {
  const frames = {} as Record<keyof typeof overlayState, Record<'light' | 'dark', string>>;
  const stem = specification.slice(specification.lastIndexOf('/') + 1).replace(/\.spec\.ts$/, '');
  for (const [state, slug] of Object.entries(overlayState) as [
    keyof typeof overlayState,
    string,
  ][]) {
    const schemes = {} as Record<'light' | 'dark', string>;
    for (const scheme of ['light', 'dark'] as const) {
      const matching = report.screens
        .filter(({ status }) => status !== 'removed')
        .map(({ viewport }) => viewport)
        .filter((viewport) =>
          new RegExp(`${stem}--.+--${slug}--\\d+--${scheme}\\.png$`).test(viewport),
        );
      if (matching.length !== 1 || matching[0] === undefined) return undefined;
      schemes[scheme] = matching[0];
    }
    frames[state] = schemes;
  }
  return frames;
}

/**
 * What the review receipt owes each unresolved interface path. A path Interborough renders needs a
 * capture witness in `witnesses`. A component path no Interborough source reaches
 * (`interborough-reach.ts`) can have none, so it needs a fixture witness in `fixtureWitnesses`
 * instead (owner decision, 2026-12-15, COR-3150); `landing-fixture-comparison.ts` then holds that
 * witness to the verified fixture report. Naming a capture witness for it too is refused.
 */
export function reviewWitnessProblem(
  review: Pick<z.infer<typeof reviewReceipt>, 'witnesses' | 'fixtureWitnesses'>,
  paths: { review: ReadonlySet<string>; fixtureOnly: ReadonlySet<string> },
): string | undefined {
  const capture = [...paths.review].filter((path) => !paths.fixtureOnly.has(path));
  if (!sameList(Object.keys(review.witnesses).toSorted(), capture.toSorted()))
    return 'independent comparison review must name witnesses for every unresolved interface path';
  for (const path of paths.review) {
    if (paths.fixtureOnly.has(path) && review.fixtureWitnesses?.[path] === undefined)
      return `independent comparison review must name a fixture witness for ${path}, which no Interborough source renders`;
  }
  return undefined;
}

type ComparisonContext = {
  head: string;
  base: string;
  worktree: string;
  pathPrefix: string;
  interfacePaths: readonly string[];
  /** The interface test with identical moves left out (owner decision, 2026-12-13). */
  isInterfacePath: (path: string) => boolean;
  /** Both sides of every exact rename between the merge base and `head`. */
  identicalMoves: ReadonlySet<string>;
  runner: Runner;
  read: (path: string) => Uint8Array | undefined;
};

function checkCaptureScopes(
  context: ComparisonContext,
  beforeSha: string,
  captures: readonly {
    scope: ReturnType<typeof decodeCaptureScope>;
    report: z.infer<typeof diffReport>;
  }[],
  scopeDigests: readonly string[],
  fixtureOnlyPaths: ReadonlySet<string>,
): string | undefined {
  const { head, worktree, runner, pathPrefix, read } = context;
  const git = (...args: string[]) => runner(['git', ...args], { cwd: worktree });
  const changed = git('diff', '--name-only', '-z', '--no-renames', beforeSha, head);
  if (changed.code !== 0) return 'capture scope changed paths could not be read';
  const allPaths = changed.stdout.split('\0').filter(Boolean).toSorted();
  const diffPaths = new Set(allPaths);
  const interfacePaths = context.interfacePaths.toSorted();
  // The hosted pathspecs also return colocated tests and Markdown files.
  if (
    !sameList(allPaths.filter(context.isInterfacePath), interfacePaths) ||
    captures.some(
      ({ scope: { changedInterfacePaths: suppliedPaths } }) =>
        !sameList(suppliedPaths, [...new Set(suppliedPaths)].toSorted()) ||
        suppliedPaths.some((path) => !diffPaths.has(path)) ||
        !sameList(suppliedPaths.filter(context.isInterfacePath), interfacePaths),
    )
  )
    return 'capture scope changed interface paths do not match the Git diff';

  const selected = new Set(captures.flatMap(({ scope }) => scope.selectedSpecifications));
  // Use the evidence planner's rules with the candidate's committed sources as data.
  const tree = git('ls-tree', '-r', '--name-only', '-z', head);
  if (tree.code !== 0) return 'capture evidence plan candidate tree could not be read';
  const paths = new Set(tree.stdout.split('\0').filter(Boolean));
  const baselineTree = git('ls-tree', '-r', '--name-only', '-z', beforeSha);
  if (baselineTree.code !== 0) return 'capture evidence plan baseline tree could not be read';
  const baselinePaths = new Set(baselineTree.stdout.split('\0').filter(Boolean));
  const readInventory = (revision: string) => {
    const file = git('show', `${revision}:${captureProducer}`);
    if (file.code !== 0)
      throw new Error(`capture producer inventory could not be read at ${revision}`);
    return captureInventory(file.stdout);
  };
  const candidateInventory = readInventory(head);
  const baselineInventory = readInventory(beforeSha);
  const selectableByMode = {
    showcase: new Set<string>(),
    stress: new Set<string>(),
    both: new Set<string>(),
  };
  const captureCapable = new Set<string>();
  for (const mode of captureModes) {
    const candidate = selectableSpecifications(candidateInventory[mode], paths);
    const baseline = selectableSpecifications(baselineInventory[mode], baselinePaths);
    const common = candidate.intersection(baseline);
    selectableByMode[mode] = common;
    for (const spec of common) captureCapable.add(spec);
  }
  for (const { scope } of captures) {
    const unavailable = scope.selectedSpecifications.find(
      (spec) => !selectableByMode[scope.data].has(spec),
    );
    if (unavailable !== undefined)
      return `capture specification ${unavailable} is unavailable or ambiguous on an archived revision for ${scope.data}`;
  }

  const sources = new Map<string, string>();
  const planContext = {
    paths,
    knownSlugs: new Set<string>(),
    selectUnitTests: () => [],
    readPrevious(path: string) {
      if (!baselinePaths.has(path)) return undefined;
      const file = git('show', `${beforeSha}:${path}`);
      return file.code === 0 ? file.stdout : undefined;
    },
    read(path: string) {
      if (!paths.has(path)) return undefined;
      const cached = sources.get(path);
      if (cached !== undefined) return cached;
      const file = git('show', `${head}:${path}`);
      if (file.code !== 0) throw new Error(`capture evidence plan could not read ${path}`);
      sources.set(path, file.stdout);
      return file.stdout;
    },
  };
  // A moved file asks for no capture, whichever side of the move it is.
  const planPaths = allPaths.filter(
    (file) =>
      !context.identicalMoves.has(file) && (paths.has(file) || context.isInterfacePath(file)),
  );
  const visualPlan = computeVisualEvidencePlan(planPaths, planContext);
  const scopedOverlays = scopedShellOverlayWitnesses(planPaths, planContext);
  const required = new Set<string>();
  const reviewPaths = new Set(visualPlan.review_paths);
  for (const { specification } of visualPlan.comparisons) {
    const spec = `${applicationPath}/${specification}`;
    if (captureCapable.has(spec)) required.add(spec);
    else for (const path of context.interfacePaths) reviewPaths.add(path);
  }
  const missing = [...required].filter((spec) => !selected.has(spec)).toSorted();
  if (missing.length > 0)
    return `capture scope specifications do not match the evidence plan: missing required capture for ${missing.join(', ')}`;
  const receipt = read(`${pathPrefix}.comparison-review.json`);
  if (receipt === undefined && reviewPaths.size > 0)
    return `missing independent comparison review witnesses for ${[...reviewPaths].join(', ')}`;
  if (receipt !== undefined) {
    const review = reviewReceipt.safeParse(JSON.parse(Buffer.from(receipt).toString('utf8')));
    if (
      !review.success ||
      review.data.head !== head ||
      !sameList(review.data.captureScopeDigests, scopeDigests)
    )
      return 'independent comparison review does not match the candidate and capture scope';
    const witnessProblem = reviewWitnessProblem(review.data, {
      review: reviewPaths,
      fixtureOnly: fixtureOnlyPaths,
    });
    if (witnessProblem !== undefined) return witnessProblem;
    for (const specs of Object.values(review.data.witnesses)) {
      for (const spec of specs) {
        if (!selected.has(spec))
          return `independent comparison review witness ${spec} is outside the capture selection`;
        required.add(spec);
      }
    }
    const mountedCaptures = scopedOverlays.map(({ specification }) => {
      const witness = `${applicationPath}/${specification}`;
      return {
        witness,
        report: captures.find(
          ({ scope }) => scope.scheme === 'both' && scope.selectedSpecifications.includes(witness),
        )?.report,
      };
    });
    const expectedMounted = Object.fromEntries(
      mountedCaptures.map(({ witness, report }) => [
        witness,
        report === undefined
          ? undefined
          : exactOverlayFrames(report, witness.slice(applicationPath.length + 1)),
      ]),
    );
    if (
      scopedOverlays.some(
        ({ specification }) =>
          !captures.some(
            ({ scope }) =>
              scope.scheme === 'both' &&
              scope.selectedSpecifications.includes(`${applicationPath}/${specification}`),
          ),
      )
    )
      return 'authenticated capture scope does not select the mounted overlay witness in both schemes';
    if (Object.values(expectedMounted).some((frames) => frames === undefined))
      return 'authenticated capture report does not prove both schemes of the closed and opened overlay';
    if (!isDeepStrictEqual(review.data.mountedOverlayWitnesses, expectedMounted))
      return 'independent comparison review must attest the closed and opened mounted overlay witness';
    for (const overlay of scopedOverlays) {
      const witness = `${applicationPath}/${overlay.specification}`;
      if (overlay.paths.some((path) => !review.data.witnesses[path]?.includes(witness)))
        return `independent comparison review must assign ${witness} to every scoped shell overlay path`;
    }
  }
  if (reviewPaths.size === 0 && !sameList([...selected].toSorted(), [...required].toSorted()))
    return 'capture scope specifications do not match the evidence plan and reviewed witnesses';
  return undefined;
}

/** Verify the marker and the evidence it binds before accepting a landing comparison. */
export function landingComparisonProblem(
  text: string,
  context: ComparisonContext,
): string | undefined {
  const { head, base, worktree, runner, pathPrefix, read } = context;
  try {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return 'invalid design comparison for the head';
    }
    const parsed = comparisonRecord.safeParse(value);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((issue) => issue.path.join('.'));
      return `invalid design comparison for the head: ${fields.join(', ')}`;
    }
    const { pass, sources, captureScopeDigest, additionalCaptures } = parsed.data;
    if (parsed.data.head !== head) return 'invalid design comparison for the head';
    const needsFixture = context.interfacePaths.some((path) => path.startsWith('components/'));
    const baseline = sources.capture.beforeSha;
    const captures: {
      scope: ReturnType<typeof decodeCaptureScope>;
      report: z.infer<typeof diffReport>;
    }[] = [];
    const scopeDigests = new Set<string>();
    const reviewedSources = Object.entries(sources);
    if (additionalCaptures !== undefined) {
      const bundlePath = `${pathPrefix}.${additionalCapturesFile}`;
      const bytes = read(bundlePath);
      if (bytes === undefined || comparisonDigest(bytes) !== additionalCaptures.digest)
        return `missing or mismatched digest for ${bundlePath}`;
      const bundle = additionalCaptureBundle.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
      for (const [index, member] of bundle.entries()) {
        const name = `additional capture ${index + 1}`;
        const capture = readComparisonSourceBytes(
          head,
          Buffer.from(member.report, 'base64'),
          Buffer.from(member.screens, 'base64'),
        );
        if (!capture.evidence) return `${name}: ${capture.problems?.join('; ')}`;
        // All capture members share the primary baseline verified against head and base below.
        if (capture.evidence.beforeSha !== baseline)
          return `${name} report baseline does not match the primary capture`;
        if (Object.values(capture.evidence.counts).every((count) => count === 0))
          return `${name} report records an empty comparison`;
        const scope = Buffer.from(member.scope, 'base64');
        const digest = comparisonDigest(scope);
        if (digest === captureScopeDigest || scopeDigests.has(digest))
          return `${name} repeats a capture scope`;
        try {
          captures.push({
            scope: decodeCaptureScope(scope, baseline, head, capture.evidence.reportDigest),
            report: diffReport.parse(JSON.parse(capture.report.toString('utf8'))),
          });
        } catch (error) {
          return `${name}: ${error instanceof Error ? error.message : String(error)}`;
        }
        scopeDigests.add(digest);
        reviewedSources.push([name, capture.evidence]);
      }
      if (!sameList(additionalCaptures.scopeDigests, [...scopeDigests].toSorted()))
        return `capture scope digests do not match ${bundlePath}`;
    }
    if (pass !== sourcesPass(reviewedSources.map(([, source]) => source)))
      return 'invalid design comparison for the head';
    if (!pass) {
      const findings = reviewedSources.flatMap(([name, source]) =>
        source === null
          ? []
          : [
              ...source.regressed.map((screen) => `${name} regressed: ${screen}`),
              ...source.unsure.map((screen) => `${name} unsure: ${screen}`),
            ],
      );
      return `the design comparison blocks landing: ${findings.join(', ')}`;
    }
    for (const [name, source] of Object.entries(sources)) {
      if (source === null) continue;
      for (const target of [head, base]) {
        if (
          runner(['git', 'merge-base', '--is-ancestor', source.beforeSha, target], {
            cwd: worktree,
          }).code !== 0
        )
          return `${name} comparison beforeSha ${source.beforeSha} is not a verified ancestor of ${target}`;
      }
      const reportPath = `${pathPrefix}.${name}-diff.json`;
      const screensPath = `${pathPrefix}.${name}-screens.txt`;
      const report = read(reportPath);
      const screens = read(screensPath);
      if (report === undefined || comparisonDigest(report) !== source.reportDigest)
        return `missing or mismatched reportDigest for ${reportPath}`;
      if (screens === undefined || comparisonDigest(screens) !== source.screensDigest)
        return `missing or mismatched screensDigest for ${screensPath}`;
      const decoded = diffReport.safeParse(JSON.parse(Buffer.from(report).toString('utf8')));
      if (
        !decoded.success ||
        decoded.data.afterSha !== head ||
        decoded.data.beforeSha !== source.beforeSha
      )
        return `${reportPath} does not name the candidate and recorded baseline`;
      if (decoded.data.screens.length === 0) return `${reportPath} records an empty comparison`;
    }
    const primaryScope = read(`${pathPrefix}.capture-scope.json`);
    if (primaryScope === undefined || captureScopeDigest !== comparisonDigest(primaryScope))
      return 'missing or mismatched capture scope (.capture-scope.json)';
    const primaryReport = read(`${pathPrefix}.capture-diff.json`);
    if (primaryReport === undefined)
      return `missing or mismatched reportDigest for ${pathPrefix}.capture-diff.json`;
    const primaryEvidence = diffReport.safeParse(
      JSON.parse(Buffer.from(primaryReport).toString('utf8')),
    );
    if (!primaryEvidence.success)
      return `${pathPrefix}.capture-diff.json does not name the candidate and recorded baseline`;
    captures.push({
      scope: decodeCaptureScope(primaryScope, baseline, head, sources.capture.reportDigest),
      report: primaryEvidence.data,
    });
    scopeDigests.add(captureScopeDigest);
    // Read once at the candidate head and shared by the capture and fixture checks.
    const unreachedPaths = needsFixture
      ? unreachedComponentPaths(
          context.interfacePaths.filter((path) => path.startsWith('components/')),
          { runner, worktree, head },
        )
      : new Set<string>();
    const captureProblem = checkCaptureScopes(
      context,
      baseline,
      captures,
      [...scopeDigests].toSorted(),
      unreachedPaths,
    );
    if (captureProblem !== undefined || !needsFixture) return captureProblem;
    if (sources.fixture === null) return 'component changes require a focused fixture comparison';
    const fixtureReport = read(`${pathPrefix}.fixture-diff.json`);
    const fixtureScreens = read(`${pathPrefix}.fixture-screens.txt`);
    if (!fixtureReport || !fixtureScreens) return 'missing focused fixture comparison files';
    const verified = readComparisonSourceBytes(
      head,
      Buffer.from(fixtureReport),
      Buffer.from(fixtureScreens),
    );
    if (!verified.evidence || JSON.stringify(verified.evidence) !== JSON.stringify(sources.fixture))
      return 'fixture screen verdicts do not match the recorded comparison';
    return fixtureComparisonProblem(fixtureReport, { ...context, unreachedPaths });
  } catch (error) {
    return `design comparison evidence could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** What a changed path is to the visual capture: only a unit test leaves the capture's inputs alone. */
export type CaptureInputClass =
  | 'unit-test'
  | 'capture-spec'
  | 'playwright-setup'
  | 'fixture'
  | 'build-config'
  | 'lockfile'
  | 'verifier-policy'
  | 'runtime-source'
  | 'unclassified';

const verifierPolicy =
  /^(?:scripts\/chef\/|\.agents\/skills\/(?:chef|design-review)\/|applications\/interborough\/scripts\/design-review-|\.github\/workflows\/design-review-)/;
const dependencyManifest = /(?:^|\/)(?:bun\.lock|bun\.lockb|package\.json)$/;
const captureSpecPath = /^applications\/interborough\/tests\/(?:e2e|panels)\/.*\.spec\.ts$/;
const playwrightSetup =
  /^applications\/interborough\/tests\/(?:e2e|panels)\/|(?:^|\/)playwright[\w.-]*\.(?:config\.)?[cm]?[jt]s$/;
const fixturePath = /(?:^|\/)(?:fixtures?|__fixtures__)\/|-fixtures?\.[cm]?[jt]s$/;
const buildConfiguration =
  /(?:^|\/)(?:tsconfig[\w.-]*\.json|svelte\.config\.[cm]?[jt]s|bunfig[\w.-]*\.toml|turbo\.json|[\w-]+\.config\.[cm]?[jt]s)$|^(?:configuration|\.github)\//;
const unitTestPath = /\.test\.[cm]?[jt]s$/;
const runtimeSource = /^(?:applications|components|packages|plugins)\/[^/]+\/(?:src|scripts)\//;

/**
 * Classify one changed path by the capture input it could alter. The rules run most specific first
 * and every path no rule names is `unclassified`, so a new kind of input fails closed.
 */
export function classifyCaptureInput(path: string): CaptureInputClass {
  if (verifierPolicy.test(path)) return 'verifier-policy';
  if (dependencyManifest.test(path)) return 'lockfile';
  if (captureSpecPath.test(path)) return 'capture-spec';
  if (playwrightSetup.test(path)) return 'playwright-setup';
  if (fixturePath.test(path)) return 'fixture';
  if (buildConfiguration.test(path)) return 'build-config';
  if (unitTestPath.test(path)) return 'unit-test';
  return runtimeSource.test(path) ? 'runtime-source' : 'unclassified';
}

const commitSha = z.string().regex(/^[0-9a-f]{40}$/);
const digestText = z.string().regex(/^[0-9a-f]{64}$/);

/** The receipt that carries an approved comparison to a successor commit: it records, never rewrites. */
const carryReceipt = z.strictObject({
  schema: z.literal(1),
  approvedHead: commitSha,
  successorHead: commitSha,
  equivalence: z.literal('unit-tests-only'),
  checked: z.array(z.strictObject({ path: z.string().min(1), class: z.literal('unit-test') })),
  approvedBy: z.string().trim().min(1),
  comparisonDigest: digestText,
  verdictsDigest: digestText,
});

export const carryReceiptSuffix = 'comparison-carry.json';

interface CarryObservation {
  problem?: string;
  checked: { path: string; class: 'unit-test' }[];
}

/**
 * Whether `successor` provably has the capture inputs of `approved`: it descends from it and every
 * path between them is a unit test. The tree diff is the evidence, read from Git's own objects.
 */
export function carryEquivalence(
  runner: Runner,
  worktree: string,
  approved: string,
  successor: string,
): CarryObservation {
  const git = (...args: string[]) => runner(['git', ...args], { cwd: worktree });
  if (git('merge-base', '--is-ancestor', approved, successor).code !== 0)
    return {
      checked: [],
      problem: `${successor} does not descend from the approved head ${approved}`,
    };
  const diff = git('diff', '--name-only', '-z', '--no-renames', approved, successor);
  if (diff.code !== 0)
    return {
      checked: [],
      problem: `the paths between ${approved} and ${successor} could not be read`,
    };
  const paths = diff.stdout.split('\0').filter(Boolean).toSorted();
  const outside = paths
    .map((path) => ({ path, class: classifyCaptureInput(path) }))
    .filter((entry) => entry.class !== 'unit-test');
  if (outside.length > 0)
    return {
      checked: [],
      problem: `${successor} changes capture inputs that need new captures: ${outside
        .slice(0, 5)
        .map((entry) => `${entry.path} (${entry.class})`)
        .join(', ')}`,
    };
  return { checked: paths.map((path) => ({ path, class: 'unit-test' as const })) };
}

/**
 * Verify a carry receipt for `successor`: the commits are the receipt's, the equivalence holds
 * again from Git, and the approved head's recorded comparison and verdicts are the exact bytes the
 * receipt bound. It names the head whose archived evidence the caller must then verify unmodified.
 */
export function carriedComparisonProblem(
  text: string,
  context: {
    successor: string;
    worktree: string;
    runner: Runner;
    /** The state-directory path prefix of a head's evidence (`<state>/design-verdicts/<head>`). */
    pathPrefix: (head: string) => string;
    read: (path: string) => Uint8Array | undefined;
  },
): { problem: string } | { approvedHead: string } {
  let parsed: ReturnType<typeof carryReceipt.safeParse>;
  try {
    parsed = carryReceipt.safeParse(JSON.parse(text));
  } catch {
    return { problem: 'invalid design comparison carry receipt' };
  }
  if (!parsed.success)
    return {
      problem: `invalid design comparison carry receipt: ${parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    };
  const receipt = parsed.data;
  if (receipt.successorHead !== context.successor)
    return { problem: 'the design comparison carry receipt names another successor commit' };
  const observed = carryEquivalence(
    context.runner,
    context.worktree,
    receipt.approvedHead,
    context.successor,
  );
  if (observed.problem !== undefined) return { problem: observed.problem };
  if (JSON.stringify(observed.checked) !== JSON.stringify(receipt.checked))
    return { problem: 'the design comparison carry receipt does not match the commits it names' };
  const prefix = context.pathPrefix(receipt.approvedHead);
  const comparison = context.read(`${prefix}.comparison.json`);
  const verdicts = context.read(`${prefix}.verdicts`);
  if (comparison === undefined || comparisonDigest(comparison) !== receipt.comparisonDigest)
    return { problem: 'the approved comparison is missing or differs from the carry receipt' };
  if (verdicts === undefined || comparisonDigest(verdicts) !== receipt.verdictsDigest)
    return { problem: 'the approved verdicts are missing or differ from the carry receipt' };
  return { approvedHead: receipt.approvedHead };
}

/** Record the carry receipt for a successor after checking the equivalence it will be held to. */
export function recordCarry(options: {
  approved: string;
  successor: string;
  approvedBy: string;
  stateDirectory: string;
  worktree: string;
  runner?: Runner;
}): { code: number; output: string } {
  const prefix = (head: string) =>
    designVerdictPath(options.stateDirectory, head).replace(/\.verdicts$/, '');
  const observed = carryEquivalence(
    options.runner ?? defaultRunner,
    options.worktree,
    options.approved,
    options.successor,
  );
  if (observed.problem !== undefined) return { code: 1, output: `refused: ${observed.problem}` };
  try {
    const comparison = readFileSync(`${prefix(options.approved)}.comparison.json`);
    const verdicts = readFileSync(`${prefix(options.approved)}.verdicts`);
    const receipt = carryReceipt.parse({
      schema: 1,
      approvedHead: options.approved,
      successorHead: options.successor,
      equivalence: 'unit-tests-only',
      checked: observed.checked,
      approvedBy: options.approvedBy,
      comparisonDigest: comparisonDigest(comparison),
      verdictsDigest: comparisonDigest(verdicts),
    });
    const destination = `${prefix(options.successor)}.${carryReceiptSuffix}`;
    mkdirSync(dirname(destination), { recursive: true });
    // The approved head's hosted evidence stays exactly as recorded; only this receipt is new.
    writeFileSync(destination, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
    return { code: 0, output: `recorded ${destination}` };
  } catch (error) {
    return {
      code: 1,
      output: `refused: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

if (import.meta.main) {
  // Usage: landing-comparison.ts carry --from <approved sha> --head <successor sha>
  //   --approved-by <name> --state-directory <dir> [--worktree <dir>]
  try {
    const argv = Bun.argv.slice(2);
    const parsed = parseOptions(argv, {
      values: ['from', 'head', 'approved-by', 'state-directory', 'worktree'],
    });
    if (parsed.positionals[0] !== 'carry' || parsed.positionals.length !== 1)
      throw new UsageError(
        'Usage: landing-comparison.ts carry --from <approved sha> --head <successor sha> --approved-by <name> --state-directory <dir> [--worktree <dir>]',
      );
    const from = requireOption(parsed, 'from');
    const head = requireOption(parsed, 'head');
    if (!/^[0-9a-f]{40}$/.test(from) || !/^[0-9a-f]{40}$/.test(head))
      throw new UsageError('--from and --head must be full commit SHAs.');
    const result = recordCarry({
      approved: from,
      successor: head,
      approvedBy: requireOption(parsed, 'approved-by'),
      stateDirectory: resolve(requireOption(parsed, 'state-directory')),
      worktree: resolve(parsed.values['worktree'] ?? process.cwd()),
    });
    emitResult(argv, result);
    process.exitCode = result.code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
