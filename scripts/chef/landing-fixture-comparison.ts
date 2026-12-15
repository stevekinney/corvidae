import { z } from 'zod';

import { fixtureSlugsAtRevision } from '../../testing/browser-fixtures/scripts/visual-diff-selection.ts';
import {
  componentSlug,
  fixtureDriftImage,
  fixtureRepeatEvidence,
  focusedFixtureScope,
  matchesFixtureRender,
} from '../../testing/browser-fixtures/scripts/visual-diff.ts';
import { sameList } from './comparison-capture-scope.ts';
import { comparisonDigest, diffReport } from './design-verdict.ts';
import type { Runner } from './process-runner.ts';
import { concreteFixtureSlugs } from './verification-plan.ts';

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
  /** The interface test with identical moves left out (owner decision, 2026-12-13). */
  isInterfacePath: (path: string) => boolean;
  /** Both sides of every exact rename between the merge base and `head`. */
  identicalMoves: ReadonlySet<string>;
  runner: Runner;
  read: (path: string) => Uint8Array | undefined;
  /** The changed component paths no Interborough source renders (`interborough-reach.ts`). */
  unreachedPaths: ReadonlySet<string>;
};

/** Requires exact Git-proven fixture coverage of the concrete plan and independently named witnesses. */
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

  // A moved file asks for no fixture witness: it is neither a required slug nor shared interface.
  const allChanged = git('diff', '--name-only', '-z', '--no-renames', mergeBase, head)
    .split('\0')
    .filter((path) => path !== '' && !context.identicalMoves.has(path))
    .toSorted();
  const changed = allChanged.filter(context.isInterfacePath);
  if (
    !sameList(changed, scope.changedInterfacePaths) ||
    !sameList(changed, context.interfacePaths.toSorted())
  )
    return 'fixture scope changed interface paths do not match the Git diff';

  const baselineSlugs = fixtureSlugsAtRevision(runner, mergeBase, worktree);
  const candidateSlugs = fixtureSlugsAtRevision(runner, head, worktree);
  const knownSlugs = new Set([...baselineSlugs, ...candidateSlugs]);
  const slugs = scope.fixtureComponentSlugs;
  if (!sameList(slugs, [...new Set(slugs)].toSorted()))
    return 'fixture scope has an invalid selection';
  for (const slug of slugs) {
    if (!knownSlugs.has(slug)) return `fixture selection contains unknown component ${slug}`;
  }
  const { before, after } = scope.renders;
  if ('shards' in before && 'shards' in after && before.shards !== after.shards)
    return 'fixture renders have asymmetric shard counts';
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
  const repeat = fixtureRepeatEvidence.safeParse(parsed.data.repeatEvidence);
  if (!repeat.success) return 'missing or malformed fixture repeat evidence';
  const { affected, status, renders } = repeat.data;
  for (const [arm, sha, declared, captured] of [
    ['before', mergeBase, baselineSlugs, left],
    ['after', head, candidateSlugs, right],
  ] as const) {
    const expected = slugs.filter((slug) => declared.has(slug));
    const selection = expected.join(',');
    const primary = scope.renders[arm];
    const repeated = renders[arm];
    if (
      !sameList(scope.armComponentSlugs[arm], expected) ||
      !sameList([...new Set(captured.map(({ component }) => component))].toSorted(), expected) ||
      !matchesFixtureRender(primary, sha, selection, captured.length)
    )
      return `fixture render scope is asymmetric or does not match the ${arm} Git tree`;
    if (
      !matchesFixtureRender(repeated, sha, selection, captured.length) ||
      ('shards' in primary && (!('shards' in repeated) || repeated.shards !== primary.shards))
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

  const required = new Set(concreteFixtureSlugs(allChanged, knownSlugs));
  // A shared path (no single fixture owns it) and a component path Interborough never renders both
  // need the review to name their fixture witnesses. The latter has no capture witness to name
  // (owner decision, 2026-12-15, COR-3150), so this binds it to the verified fixture report.
  const shared = new Set<string>();
  for (const path of allChanged) {
    if (!path.startsWith('components/') || !context.isInterfacePath(path)) continue;
    if (concreteFixtureSlugs([path], knownSlugs).length === 0 || context.unreachedPaths.has(path))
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
        return 'independent fixture comparison review must name witnesses for every shared component path or component path Interborough does not render';
      for (const witnesses of Object.values(fixtureWitnesses))
        for (const slug of witnesses) required.add(slug);
    }
  }
  if (!sameList(slugs, [...required].toSorted()))
    return 'fixture selection does not match the evidence plan and reviewed witnesses';
  return undefined;
}
