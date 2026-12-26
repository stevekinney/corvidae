/// <reference lib="dom" />
/**
 * COR-3632: an open Tooltip is portaled to `body`, so axe's best-practice `region` rule reports it.
 * The Tooltip README says why that finding is wrong and gives the `regionMatcher` that handles it.
 * Both forms it documents run here with a tooltip open.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

const regionMatcher = 'dialog, [role=dialog], [role=alertdialog], svg, [role=tooltip]';

async function openWithTooltip(page: Page): Promise<void> {
  await page.goto(fixtureRoute('tooltip-press'), { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Save this garden' }).focus();
  await expect(page.getByRole('tooltip', { name: 'Save this garden' })).toBeVisible();
}

async function regionTargets(builder: AxeBuilder): Promise<string[]> {
  const { violations } = await builder.analyze();
  return violations.flatMap((violation) => violation.nodes.map((node) => node.html));
}

test('the open tooltip is the only content outside the landmarks, and the documented matcher takes it', async ({
  page,
}) => {
  await openWithTooltip(page);

  // Without the matcher: the finding the README describes, and nothing else on the page.
  const found = await regionTargets(new AxeBuilder({ page }).withRules(['region']));
  expect(found).toHaveLength(1);
  expect(found[0]).toContain('role="tooltip"');

  const options = {
    runOnly: { type: 'rule' as const, values: ['region'] },
    checks: { region: { options: { regionMatcher } } },
  };
  expect(await regionTargets(new AxeBuilder({ page }).options(options))).toEqual([]);

  // `axe.configure`, on the copy of axe the runs above left in the page.
  const configured = await page.evaluate(async (matcher) => {
    const { axe } = window as unknown as {
      axe: {
        configure(spec: unknown): void;
        run(context: Document, options: unknown): Promise<{ violations: unknown[] }>;
      };
    };
    axe.configure({ checks: [{ id: 'region', options: { regionMatcher: matcher } }] });
    const results = await axe.run(document, { runOnly: ['region'] });
    return results.violations;
  }, regionMatcher);
  expect(configured).toEqual([]);
});
