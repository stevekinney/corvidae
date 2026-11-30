import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { manifestSlugs } from '../../chef/evidence-plan.ts';
import { interfacePaths } from '../../chef/landing-plan.ts';
import { defaultRunner } from '../../chef/process-runner.ts';
import type { EvidencePlan } from '../../chef/verification-plan.ts';
import { concreteFixtureSlugs, fixtureSlugsInTree } from '../../chef/verification-plan.ts';
import { componentSlug } from './visual-diff.ts';

const [base] = Bun.argv.slice(2);
const { COMPONENTS, GITHUB_OUTPUT, RUNNER_TEMP } = process.env;
if (!base || !COMPONENTS || !GITHUB_OUTPUT || !RUNNER_TEMP) {
  throw new Error(
    'Fixture comparison planning needs a merge base, components and workflow output.',
  );
}
const slugs = [
  ...new Set(COMPONENTS.split(',').map((slug) => componentSlug.parse(slug))),
].toSorted();
const available = manifestSlugs();
if (slugs.length === available.size) {
  throw new Error('The full fixture suite requires the scheduled Main workflow.');
}
const baselineTree = defaultRunner(['git', 'ls-tree', '-r', '--name-only', '-z', base]);
if (baselineTree.code !== 0)
  throw new Error('Could not read the merge base fixture tree', { cause: baselineTree.stderr });
const baselineSlugs = fixtureSlugsInTree(baselineTree.stdout.split('\0'));
for (const slug of slugs) {
  if (!available.has(slug)) throw new Error(`Unknown candidate fixture component ${slug}`);
  if (!baselineSlugs.has(slug)) throw new Error(`Missing merge base fixture component ${slug}`);
}
const result = defaultRunner(['git', 'diff', '--name-only', '-z', '--no-renames', base, 'HEAD']);
if (result.code !== 0)
  throw new Error('Could not read changed interface paths', { cause: result.stderr });
const changed = result.stdout.split('\0').filter(Boolean);
const changedInterfacePaths = interfacePaths(changed).toSorted();
const plan = JSON.parse(
  readFileSync(join(RUNNER_TEMP, 'evidence-plan.json'), 'utf8'),
) as EvidencePlan;
const wildcard = plan.full_run_rules.some(({ rule }) => rule.includes('fixture slug'));
const concrete = concreteFixtureSlugs(changed, available);
const required = new Set(wildcard ? concrete : [...plan.fixture_slugs, ...concrete]);
const shared = changedInterfacePaths.some(
  (path) => path.startsWith('components/') && concreteFixtureSlugs([path], available).length === 0,
);
if ([...required].some((slug) => !slugs.includes(slug))) {
  throw new Error(`Fixture selection must include ${[...required].toSorted().join(', ')}`);
}
if (!shared && required.size > 0 && slugs.some((slug) => !required.has(slug))) {
  throw new Error('Fixture selection contains components outside the evidence plan.');
}
const selection = {
  changedInterfacePaths,
  selectedSpecifications: [],
  fixtureComponentSlugs: slugs,
};
appendFileSync(
  GITHUB_OUTPUT,
  `components=${slugs.join(',')}\nselection=${JSON.stringify(selection)}\n`,
);
