import { z } from 'zod';

import {
  componentSlug,
  fixtureDriftImage,
  fixtureRepeatEvidence,
  focusedFixtureScope,
  matchesFixtureRender,
} from '../browser-fixtures/scripts/visual-diff.ts';
import { sameList } from './comparison-capture-scope.ts';
import { comparisonDigest, diffReport } from './design-verdict.ts';
import type { Runner } from './process-runner.ts';
import { concreteFixtureSlugs, fixtureSlugsInTree } from './verification-plan.ts';

const reportSchema = diffReport.extend({
  scope: focusedFixtureScope,
  repeatEvidence: z.unknown().optional(),
  screens: z.array(diffReport.shape.screens.element.extend({ component: componentSlug })).min(1),
});

const fixtureReview = z.object({
  head: z.string(),
  fixtureReportDigest: z.string(),
  fixtureWitnesses: z.record(z.string(), z.array(componentSlug).min(1)).optional(),
  fixtureDrift: z
    .object({
      verdict: z.literal('approved'),
      affected: z.array(fixtureDriftImage).min(1),
    })
    .optional(),
});

type FixtureContext = {
  head: string;
  base: string;
  worktree: string;
  pathPrefix: string;
  interfacePaths: readonly string[];
  isInterfacePath: (path: string) => boolean;
  runner: Runner;
  read: (path: string) => Uint8Array | undefined;
};

/** Requires exact, symmetric fixture coverage of the concrete plan and independently named witnesses. */
export function fixtureComparisonProblem(
  bytes: Uint8Array,
  context: FixtureContext,
): string | undefined {
  const { head, base, worktree, pathPrefix, runner, read } = context;
  const git = (...args: string[]) => {
    const result = runner(['git', ...args], { cwd: worktree });
    if (result.code !== 0) throw new Error(`fixture comparison could not read git ${args[0]}`);
    return result.stdout;
  };
  const parsed = reportSchema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
  if (!parsed.success) return 'fixture report has missing scope or an empty comparison';
  const { beforeSha, afterSha, scope, screens } = parsed.data;
  const mergeBase = git('merge-base', base, head).trim();
  if (afterSha !== head || beforeSha !== mergeBase)
    return 'fixture comparison does not name the exact head and merge base';

  const allChanged = git('diff', '--name-only', '-z', '--no-renames', mergeBase, head)
    .split('\0')
    .filter(Boolean)
    .toSorted();
  const changed = allChanged.filter(context.isInterfacePath);
  if (
    !sameList(changed, scope.changedInterfacePaths) ||
    !sameList(changed, context.interfacePaths.toSorted())
  )
    return 'fixture scope changed interface paths do not match the Git diff';

  const { before, after } = scope.renders;
  const slugs = scope.fixtureComponentSlugs;
  const selection = slugs.join(',');
  if (!sameList(slugs, [...new Set(slugs)].toSorted()) || before.shards !== after.shards)
    return 'fixture scope has an invalid or asymmetric selection';
  if (
    screens.some(({ viewport, component }) => {
      const segments = viewport.split('/');
      return (
        segments.length < 2 ||
        segments[0] !== component ||
        !viewport.endsWith('.png') ||
        viewport.includes('\\') ||
        segments.some((segment) => !segment || segment === '.' || segment === '..') ||
        !slugs.includes(component)
      );
    })
  )
    return 'fixture report contains an image outside the fixture selection';
  const left = screens.filter(({ status }) => status !== 'added');
  const right = screens.filter(({ status }) => status !== 'removed');
  for (const [receipt, sha, captured] of [
    [before, mergeBase, left],
    [after, head, right],
  ] as const) {
    if (
      !matchesFixtureRender(receipt, sha, selection, captured.length) ||
      !sameList([...new Set(captured.map(({ component }) => component))].toSorted(), slugs)
    )
      return 'fixture render scope is asymmetric or does not match the fixture selection';
  }

  const repeat = fixtureRepeatEvidence.safeParse(parsed.data.repeatEvidence);
  if (!repeat.success) return 'missing or malformed fixture repeat evidence';
  const { affected, status, renders } = repeat.data;
  for (const [arm, primary, captured] of [
    ['before', before, left],
    ['after', after, right],
  ] as const) {
    if (
      renders[arm].shards !== primary.shards ||
      !matchesFixtureRender(renders[arm], primary.sha, selection, captured.length)
    )
      return 'fixture repeat receipt does not match its primary render';
  }
  const armPaths = {
    before: new Set(left.map(({ viewport }) => viewport)),
    after: new Set(right.map(({ viewport }) => viewport)),
  };
  const affectedKeys = affected.map(({ arm, viewport }) => `${arm}/${viewport}`).toSorted();
  if (
    (status === 'review-required') !== affected.length > 0 ||
    new Set(affectedKeys).size !== affected.length ||
    affected.some(({ arm, viewport }) => !armPaths[arm].has(viewport))
  )
    return 'fixture repeat evidence does not match the rendered images';

  const paths = new Set(
    git('ls-tree', '-r', '--name-only', '-z', head).split('\0').filter(Boolean),
  );
  const knownSlugs = fixtureSlugsInTree(paths);
  for (const slug of slugs) {
    if (!knownSlugs.has(slug)) return `fixture selection contains unknown component ${slug}`;
  }
  const required = new Set(concreteFixtureSlugs(allChanged, knownSlugs));
  const shared = new Set<string>();
  for (const path of allChanged) {
    const concrete = concreteFixtureSlugs([path], knownSlugs);
    if (path.startsWith('components/') && context.isInterfacePath(path) && concrete.length === 0)
      shared.add(path);
  }
  if (shared.size > 0 || affected.length > 0) {
    const receipt = read(`${pathPrefix}.comparison-review.json`);
    if (receipt === undefined) return 'missing independent fixture comparison review';
    const parsedReview = fixtureReview.safeParse(JSON.parse(Buffer.from(receipt).toString('utf8')));
    if (
      !parsedReview.success ||
      parsedReview.data.head !== head ||
      parsedReview.data.fixtureReportDigest !== comparisonDigest(bytes)
    )
      return 'independent fixture comparison review does not match the head and report';
    const { fixtureWitnesses, fixtureDrift } = parsedReview.data;
    if (affected.length > 0) {
      const approvedKeys = fixtureDrift?.affected
        .map(({ arm, viewport }) => `${arm}/${viewport}`)
        .toSorted();
      if (!approvedKeys || !sameList(approvedKeys, affectedKeys))
        return 'independent fixture comparison review must approve fixture drift for every affected arm and image';
    }
    if (shared.size > 0) {
      if (
        !fixtureWitnesses ||
        !sameList(Object.keys(fixtureWitnesses).toSorted(), [...shared].toSorted())
      )
        return 'independent fixture comparison review must name witnesses for every shared component path';
      for (const witnesses of Object.values(fixtureWitnesses))
        for (const slug of witnesses) required.add(slug);
    }
  }
  if (!sameList(slugs, [...required].toSorted()))
    return 'fixture selection does not match the evidence plan and reviewed witnesses';
  return undefined;
}
