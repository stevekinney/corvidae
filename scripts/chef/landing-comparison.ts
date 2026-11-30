// Validate the coordinator's copied visual evidence without executing candidate code.
import { z } from 'zod';

import { comparisonDigest, comparisonRecord, diffReport, sourcesPass } from './design-verdict.ts';
import type { Runner } from './process-runner.ts';
import { computeEvidencePlan, wholeSuiteMatches } from './verification-plan.ts';

const specificationPath = z
  .string()
  .regex(/^applications\/interborough\/tests\/(?:e2e|panels)\/(?:[\w-]+\/)*[\w.-]+\.spec\.ts$/);
const render = z.object({
  sha: z.string(),
  sourceMode: z.literal('archive'),
  specification: specificationPath,
  scheme: z.enum(['light', 'dark']),
  data: z.enum(['both', 'showcase', 'stress']),
  chromiumRasterizationFlag: z.literal('--disable-gpu-rasterization'),
});
const captureScope = z.object({
  beforeSha: z.string(),
  afterSha: z.string(),
  changedInterfacePaths: z.array(z.string()),
  selectedSpecifications: z.array(specificationPath).min(1),
  fixtureComponentSlugs: z.tuple([]),
  sourceMode: z.literal('archive'),
  scheme: z.enum(['both', 'light', 'dark']),
  data: render.shape.data,
  renders: z.object({ before: z.array(render), after: z.array(render) }),
});
const reviewReceipt = z.object({
  head: z.string(),
  captureScopeDigest: z.string(),
  witnesses: z.record(z.string(), z.array(specificationPath).min(1)),
});

function sameList(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    actual.length === expected.length && actual.every((value, index) => value === expected[index])
  );
}

type ComparisonContext = {
  head: string;
  base: string;
  worktree: string;
  pathPrefix: string;
  interfacePaths: readonly string[];
  isInterfacePath: (path: string) => boolean;
  runner: Runner;
  read: (path: string) => Uint8Array | undefined;
};

function checkCaptureScope(
  context: ComparisonContext,
  beforeSha: string,
  digest: string | undefined,
): string | undefined {
  const { head, worktree, runner, pathPrefix, read } = context;
  const git = (...args: string[]) => runner(['git', ...args], { cwd: worktree });
  const bytes = read(`${pathPrefix}.capture-scope.json`);
  if (bytes === undefined || comparisonDigest(bytes) !== digest)
    return 'missing or mismatched capture scope (.capture-scope.json)';
  const decoded = captureScope.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
  if (!decoded.success) return 'invalid capture scope or empty render selection';
  const scope = decoded.data;
  if (scope.beforeSha !== beforeSha || scope.afterSha !== head)
    return 'capture scope does not name the recorded baseline and candidate';
  const changed = git('diff', '--name-only', '-z', '--no-renames', beforeSha, head);
  if (changed.code !== 0) return 'capture scope changed paths could not be read';
  const allPaths = changed.stdout.split('\0').filter(Boolean).toSorted();
  const diffPaths = new Set(allPaths);
  const suppliedPaths = scope.changedInterfacePaths;
  // The hosted pathspecs also return colocated tests and Markdown files.
  if (
    !sameList(suppliedPaths, [...new Set(suppliedPaths)].toSorted()) ||
    suppliedPaths.some((path) => !diffPaths.has(path)) ||
    !sameList(suppliedPaths.filter(context.isInterfacePath), context.interfacePaths) ||
    !sameList(allPaths.filter(context.isInterfacePath), context.interfacePaths)
  )
    return 'capture scope changed interface paths do not match the Git diff';

  const selected = new Set(scope.selectedSpecifications);
  if (!sameList(scope.selectedSpecifications, [...selected].toSorted()))
    return 'capture scope specifications must be sorted and distinct';
  const schemes = scope.scheme === 'both' ? ['light', 'dark'] : [scope.scheme];
  const expected = scope.selectedSpecifications
    .flatMap((specification) => schemes.map((scheme) => `${specification} ${scheme}`))
    .toSorted();
  for (const [side, sha] of [
    ['before', beforeSha],
    ['after', head],
  ] as const) {
    const receipts = scope.renders[side];
    if (
      receipts.some((receipt) => receipt.sha !== sha || receipt.data !== scope.data) ||
      !sameList(
        receipts.map(({ specification, scheme }) => `${specification} ${scheme}`).toSorted(),
        expected,
      )
    )
      return `capture scope ${side} renders do not match the selection`;
  }

  // Use the evidence planner's rules with the candidate's committed sources as data.
  const tree = git('ls-tree', '-r', '--name-only', '-z', head);
  if (tree.code !== 0) return 'capture evidence plan candidate tree could not be read';
  const paths = new Set(tree.stdout.split('\0').filter(Boolean));
  const sources = new Map<string, string>();
  const planContext = {
    paths,
    knownSlugs: new Set<string>(),
    selectUnitTests: () => [],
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
  const required = new Set<string>();
  const shared: string[] = [];
  // Keep concrete requirements even when another changed path has whole-suite coverage.
  for (const path of allPaths.filter((file) => paths.has(file) || context.isInterfacePath(file))) {
    const wholeSuite = wholeSuiteMatches([path]).some(({ rule }) => rule.includes('Interborough'));
    if (wholeSuite) {
      if (context.isInterfacePath(path)) shared.push(path);
      continue;
    }
    const plan = computeEvidencePlan([path], planContext);
    for (const spec of plan.e2e_specs) required.add(`applications/interborough/${spec}`);
    if (plan.e2e_specs.length === 0 && context.isInterfacePath(path)) shared.push(path);
  }
  if (shared.length > 0) {
    const receipt = read(`${pathPrefix}.comparison-review.json`);
    if (receipt === undefined)
      return `missing independent comparison review witnesses for ${shared.join(', ')}`;
    const review = reviewReceipt.safeParse(JSON.parse(Buffer.from(receipt).toString('utf8')));
    if (!review.success || review.data.head !== head || review.data.captureScopeDigest !== digest)
      return 'independent comparison review does not match the candidate and capture scope';
    if (!sameList(Object.keys(review.data.witnesses).toSorted(), shared))
      return 'independent comparison review must name witnesses for every shared interface path';
    for (const specs of Object.values(review.data.witnesses)) {
      for (const spec of specs) {
        if (!paths.has(spec) || !selected.has(spec))
          return `independent comparison review witness ${spec} is outside the capture selection or candidate`;
        required.add(spec);
      }
    }
  }
  if (!sameList(scope.selectedSpecifications, [...required].toSorted()))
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
    const { pass, sources, captureScopeDigest } = parsed.data;
    if (parsed.data.head !== head || pass !== sourcesPass(sources))
      return 'invalid design comparison for the head';
    if (!pass) {
      const findings = Object.entries(sources).flatMap(([name, source]) =>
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
    return checkCaptureScope(context, sources.capture.beforeSha, captureScopeDigest);
  } catch (error) {
    return `design comparison evidence could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}
