// Validate the coordinator's copied visual evidence without executing candidate code.
import { z } from 'zod';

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
  diffReport,
  readComparisonSourceBytes,
  sourcesPass,
} from './design-verdict.ts';
import type { Runner } from './process-runner.ts';
import { computeEvidencePlan, wholeSuiteMatches } from './verification-plan.ts';

const reviewReceipt = z.object({
  head: z.string(),
  captureScopeDigests: z.array(z.string()),
  witnesses: z.record(z.string(), z.array(specificationPath).min(1)),
});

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

function checkCaptureScopes(
  context: ComparisonContext,
  beforeSha: string,
  scopes: readonly ReturnType<typeof decodeCaptureScope>[],
  scopeDigests: readonly string[],
): string | undefined {
  const { head, worktree, runner, pathPrefix, read } = context;
  const git = (...args: string[]) => runner(['git', ...args], { cwd: worktree });
  const changed = git('diff', '--name-only', '-z', '--no-renames', beforeSha, head);
  if (changed.code !== 0) return 'capture scope changed paths could not be read';
  const allPaths = changed.stdout.split('\0').filter(Boolean).toSorted();
  const diffPaths = new Set(allPaths);
  // The hosted pathspecs also return colocated tests and Markdown files.
  if (
    !sameList(allPaths.filter(context.isInterfacePath), context.interfacePaths) ||
    scopes.some(
      ({ changedInterfacePaths: suppliedPaths }) =>
        !sameList(suppliedPaths, [...new Set(suppliedPaths)].toSorted()) ||
        suppliedPaths.some((path) => !diffPaths.has(path)) ||
        !sameList(suppliedPaths.filter(context.isInterfacePath), context.interfacePaths),
    )
  )
    return 'capture scope changed interface paths do not match the Git diff';

  const selected = new Set(scopes.flatMap((scope) => scope.selectedSpecifications));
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
    if (
      !review.success ||
      review.data.head !== head ||
      !sameList(review.data.captureScopeDigests, scopeDigests)
    )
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
  if (!sameList([...selected].toSorted(), [...required].toSorted()))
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
    const baseline = sources.capture.beforeSha;
    const scopes: ReturnType<typeof decodeCaptureScope>[] = [];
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
          scopes.push(decodeCaptureScope(scope, baseline, head));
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
    scopes.push(decodeCaptureScope(primaryScope, baseline, head));
    scopeDigests.add(captureScopeDigest);
    return checkCaptureScopes(context, baseline, scopes, [...scopeDigests].toSorted());
  } catch (error) {
    return `design comparison evidence could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}
