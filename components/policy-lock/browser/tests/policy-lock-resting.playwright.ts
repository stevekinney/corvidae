import { loadManifest } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { settlePolicyLockResting } from '@lostgradient/testing/playwright/component-sweep';

test('PolicyLock resting capture closes an open tooltip without disabling interaction', async ({
  componentPage,
}) => {
  const entry = loadManifest().find(({ slug }) => slug === 'policy-lock');
  if (entry === undefined) throw new Error('Missing PolicyLock fixture');
  const fixture = entry.fixtures?.find((candidate) => candidate.name === 'assertion');
  if (fixture === undefined) throw new Error('Missing PolicyLock assertion fixture');
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: { name: 'mobile', width: 375, height: 900 },
    fixtureName: fixture.name,
    fixtureContentHash: fixture.fixtureContentHash,
    hasTouch: true,
  });
  const trigger = page.getByRole('button', { name: 'Policy details' });
  const tooltip = page.locator('.cinder-tooltip');
  await trigger.hover();
  await expect(tooltip).toHaveAttribute('data-cinder-visible', '');
  await settlePolicyLockResting(page);
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  await trigger.hover();
  await expect(tooltip).toHaveAttribute('data-cinder-visible', '');
});
