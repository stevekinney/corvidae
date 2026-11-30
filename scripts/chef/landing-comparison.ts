// Validate the coordinator's copied visual evidence without executing candidate code.
import ts from 'typescript';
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
import { fixtureComparisonProblem } from './landing-fixture-comparison.ts';
import type { Runner } from './process-runner.ts';
import { computeEvidencePlan, wholeSuiteMatches } from './verification-plan.ts';

const applicationPath = 'applications/interborough';
const captureProducer = `${applicationPath}/scripts/design-review-capture.ts`;
const captureModes = ['showcase', 'stress', 'both'] as const;

function containsSyntaxError(node: ts.Node): boolean {
  return (
    (node.flags & ts.NodeFlags.ThisNodeHasError) !== 0 ||
    ts.forEachChild(node, (child) => containsSyntaxError(child) || undefined) === true
  );
}

function literalInventory(source: ts.SourceFile, name: string): ts.Expression {
  const declarations = source.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
  );
  const matches = declarations.filter(
    (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name,
  );
  const declaration = matches[0];
  if (
    matches.length !== 1 ||
    declaration?.initializer === undefined ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  )
    throw new Error(`expected one literal const ${name} in the capture producer inventory`);
  const value = declaration.initializer;
  return ts.isAsExpression(value) && value.type.getText(source) === 'const'
    ? value.expression
    : value;
}

function literalSpecification(value: ts.Expression): string {
  if (
    !ts.isStringLiteral(value) ||
    !specificationPath.safeParse(`${applicationPath}/${value.text}`).success
  )
    throw new Error('expected a literal specification path in the capture producer inventory');
  return value.text;
}

/** Read the hosted producer's unsharded mode lists from committed source without importing it. */
export function captureInventory(text: string) {
  const source = ts.createSourceFile(captureProducer, text, ts.ScriptTarget.Latest, true);
  if (containsSyntaxError(source))
    throw new Error('invalid TypeScript in the capture producer inventory');
  const showcase = literalInventory(source, 'SHOWCASE_SPECIFICATIONS');
  const stress = literalInventory(source, 'SPECIFICATIONS');
  if (!ts.isArrayLiteralExpression(showcase) || !ts.isObjectLiteralExpression(stress))
    throw new Error('expected a literal array and object in the capture producer inventory');
  const showcasePaths = [...new Set(showcase.elements.map(literalSpecification))];
  const keys = new Set<string>();
  const stressPaths = [
    ...new Set(
      stress.properties.map((property) => {
        // The producer uses Object.values, so accept its literal named properties in source order.
        if (
          !ts.isPropertyAssignment(property) ||
          !ts.isIdentifier(property.name) ||
          property.name.text === '__proto__' ||
          keys.has(property.name.text)
        )
          throw new Error(
            'expected distinct literal stress properties in the capture producer inventory',
          );
        keys.add(property.name.text);
        return literalSpecification(property.initializer);
      }),
    ),
  ];
  if (showcasePaths.length === 0 || stressPaths.length === 0)
    throw new Error('empty capture producer inventory');
  return {
    showcase: showcasePaths,
    stress: stressPaths,
    both: [...new Set([...showcasePaths, ...stressPaths])],
  };
}

function selectableSpecifications(specifications: readonly string[], paths: ReadonlySet<string>) {
  const byBasename = new Map<string, string[]>();
  for (const spec of specifications) {
    const name = spec.slice(spec.lastIndexOf('/') + 1);
    const matching = byBasename.get(name) ?? [];
    matching.push(`${applicationPath}/${spec}`);
    byBasename.set(name, matching);
  }
  return new Set(
    [...byBasename.values()].flatMap((matches) =>
      matches.length === 1 && matches[0] !== undefined && paths.has(matches[0]) ? matches : [],
    ),
  );
}

const behavioralGapList = z.record(z.string(), z.array(specificationPath));
const reviewReceipt = z.object({
  head: z.string(),
  captureScopeDigests: z.array(z.string()),
  witnesses: z.record(z.string(), z.array(specificationPath).min(1)),
  behavioralGaps: z.unknown().default({}),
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
  const interfacePaths = context.interfacePaths.toSorted();
  // The hosted pathspecs also return colocated tests and Markdown files.
  if (
    !sameList(allPaths.filter(context.isInterfacePath), interfacePaths) ||
    scopes.some(
      ({ changedInterfacePaths: suppliedPaths }) =>
        !sameList(suppliedPaths, [...new Set(suppliedPaths)].toSorted()) ||
        suppliedPaths.some((path) => !diffPaths.has(path)) ||
        !sameList(suppliedPaths.filter(context.isInterfacePath), interfacePaths),
    )
  )
    return 'capture scope changed interface paths do not match the Git diff';

  const selected = new Set(scopes.flatMap((scope) => scope.selectedSpecifications));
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
  for (const scope of scopes) {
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
  const reviewPaths = new Set<string>();
  const gaps = new Map<string, string[]>();
  // Keep concrete requirements even when another changed path has whole-suite coverage.
  for (const path of allPaths.filter((file) => paths.has(file) || context.isInterfacePath(file))) {
    const wholeSuite = wholeSuiteMatches([path]).some(({ rule }) => rule.includes('Interborough'));
    if (wholeSuite) {
      if (context.isInterfacePath(path)) reviewPaths.add(path);
      continue;
    }
    const plan = computeEvidencePlan([path], planContext);
    const specs = plan.e2e_specs.map((spec) => `${applicationPath}/${spec}`);
    const behaviorOnly = specs.filter((spec) => !captureCapable.has(spec));
    for (const spec of specs) if (captureCapable.has(spec)) required.add(spec);
    if (behaviorOnly.length > 0) {
      reviewPaths.add(path);
      gaps.set(path, behaviorOnly.toSorted());
    }
    if (specs.length === 0 && context.isInterfacePath(path)) reviewPaths.add(path);
  }
  const missing = [...required].filter((spec) => !selected.has(spec)).toSorted();
  if (missing.length > 0)
    return `capture scope specifications do not match the evidence plan: missing required capture for ${missing.join(', ')}`;
  const expectedGaps = Object.fromEntries(gaps);
  const describeGaps = () => `expected behavioralGaps ${JSON.stringify(expectedGaps)}`;
  const receipt = read(`${pathPrefix}.comparison-review.json`);
  if (receipt === undefined && reviewPaths.size > 0)
    return (
      `missing independent comparison review witnesses for ${[...reviewPaths].join(', ')}` +
      (gaps.size === 0 ? '' : `; ${describeGaps()}`)
    );
  if (receipt !== undefined) {
    const review = reviewReceipt.safeParse(JSON.parse(Buffer.from(receipt).toString('utf8')));
    if (
      !review.success ||
      review.data.head !== head ||
      !sameList(review.data.captureScopeDigests, scopeDigests)
    )
      return 'independent comparison review does not match the candidate and capture scope';
    if (!sameList(Object.keys(review.data.witnesses).toSorted(), [...reviewPaths].toSorted()))
      return 'independent comparison review must name witnesses for every shared interface path and behavioral gap';
    const suppliedGaps = behavioralGapList.safeParse(review.data.behavioralGaps);
    if (
      !suppliedGaps.success ||
      !sameList(Object.keys(suppliedGaps.data).toSorted(), [...gaps.keys()].toSorted()) ||
      [...gaps].some(([path, specs]) => !sameList(suppliedGaps.data[path] ?? [], specs))
    )
      return `independent comparison review does not match the planned behavioral gaps: ${describeGaps()}`;
    for (const specs of Object.values(review.data.witnesses)) {
      for (const spec of specs) {
        if (!selected.has(spec))
          return `independent comparison review witness ${spec} is outside the capture selection`;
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
    const needsFixture = context.interfacePaths.some((path) => path.startsWith('components/'));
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
          scopes.push(decodeCaptureScope(scope, baseline, head, capture.evidence.reportDigest));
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
    scopes.push(decodeCaptureScope(primaryScope, baseline, head, sources.capture.reportDigest));
    scopeDigests.add(captureScopeDigest);
    const captureProblem = checkCaptureScopes(
      context,
      baseline,
      scopes,
      [...scopeDigests].toSorted(),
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
    return fixtureComparisonProblem(fixtureReport, context);
  } catch (error) {
    return `design comparison evidence could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}
