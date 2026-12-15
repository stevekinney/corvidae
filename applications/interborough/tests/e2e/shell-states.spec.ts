/**
 * The shell's two page-level dead ends on the sample world (`fixtures/sample-world-seed.ts`, the
 * showcase host; COR-2015, design rows 12x, 12y, 12z, 13a): the not-found page for a run that does
 * not exist, with Runs › Not found for its breadcrumb and its two secondary buttons, and the
 * forbidden page for Hooks, with its two secondary buttons. They are read on
 * the showcase host so that `bun scripts/design-review-capture.ts --data showcase` captures them
 * without the stress data; the same states on the stress host are in `15-view-states.spec.ts`.
 * Each is captured at 1280 and 375 pixels under its own name.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { FORBIDDEN_COPY, NOT_FOUND_COPY } from '~/src/application/copy/views.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, holdBureauFeed, loggedFailedResponse, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'shell-states.spec.ts';
const WIDTHS = [1280, 375] as const;

async function captureAt(page: Page, width: number, route: string, state: string): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await captureForDesignReview(page, { route, state, source: SOURCE });
}

for (const width of WIDTHS) {
  test(`a run that does not exist is the not-found page: a search glyph, the title that names it, two secondary buttons and Runs › Not found, at ${width} pixels`, async ({
    page,
    pageErrors,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(404, /\/v1\/workflows\/no-such-run/),
      reason: 'the engine has no run called no-such-run',
    });
    await page.goto('/runs/no-such-run');

    // A run the engine does not know is the page's own empty state, not the route's not-found view.
    const frame = page.locator('main');
    await expect(frame.getByRole('heading', { level: 1 })).toHaveText('This run doesn’t exist');
    await expect(frame).toContainText(NOT_FOUND_COPY.description);
    // Row 12y: two secondary buttons and no primary one.
    const actions = frame.locator('.cinder-empty-state-action > *');
    await expect(actions).toHaveText(['Back to Runs', 'Search everything']);
    await expect(frame.locator('.button-variant-primary')).toHaveCount(0);
    // Row 12x: the neutral disc holds a search glyph, and the breadcrumb is in words.
    await expect(frame.locator('.cinder-empty-state svg.lucide-search')).toBeVisible();
    await expect(page.locator('header.weft-shell-topbar')).toContainText('Not found');
    // Row 04f: the parent keeps its whole word while the current page, which gives way first,
    // truncates; "Runs" never reads "Ru…" because a fraction of a pixel was taken from it.
    const parentCrumb = page.locator(
      width < 768 ? '.cinder-breadcrumbs__back-label' : '.cinder-breadcrumbs__link',
    );
    await expect(parentCrumb).toHaveText('Runs');
    expect(
      await parentCrumb.evaluate((element) => element.scrollWidth - element.clientWidth),
      'the parent crumb is not truncated',
    ).toBeLessThanOrEqual(0);
    await captureAt(page, width, '/runs/no-such-run', 'not-found');
  });

  test(`Hooks the sign-in cannot read shows a lock and one Back to Home action, at ${width} pixels`, async ({
    page,
    pageErrors,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await holdBureauFeed(page);
    pageErrors.expectEvery({
      pattern: loggedFailedResponse(403, /\/jsonrpc/),
      reason: 'the test answers the hooks probe with a 403',
    });
    await page.route('**/jsonrpc', async (route) => {
      if ((route.request().postData() ?? '').includes('"bureau.hooks.list"')) {
        await route.fulfill({ status: 403, json: { error: 'Forbidden' } });
        return;
      }
      await route.fallback();
    });
    await page.goto('/hooks');

    const frame = page.locator('[data-view="hooks"]');
    await expect(frame).toHaveAttribute('data-state', 'forbidden');
    await expect(frame.getByRole('heading', { level: 1 })).toHaveText(
      FORBIDDEN_COPY.title('Hooks'),
    );
    await expect(frame).toContainText(FORBIDDEN_COPY.description);
    const state = frame.locator('.cinder-empty-state');
    await expect(state.locator('.cinder-empty-state-icon svg.lucide-lock')).toBeVisible();
    await expect(state).not.toContainText('hooks:read');
    // Row 13a with the COR-2451 single-user action.
    await expect(frame.getByRole('link', { name: 'See your scopes' })).toHaveCount(0);
    await expect(frame.getByRole('link', { name: 'Back to Home' })).toBeVisible();
    await expect(frame.locator('.button-variant-primary')).toHaveCount(0);
    await expect(frame.getByRole('button', { name: /request access/i })).toHaveCount(0);
    // The denied state is centred like every empty state (COR-3142, owner 2026-12-14).
    await expect(state).toHaveCSS('justify-content', 'center');
    // Row 14z: the denied Hooks page names that state in the shell trail at both widths.
    const breadcrumb = page.locator('header.weft-shell-topbar');
    await expect(breadcrumb).toContainText(FORBIDDEN_COPY.noAccess);
    const backCrumb = page.locator(
      width < 768 ? '.cinder-breadcrumbs__back-label' : '.cinder-breadcrumbs__link',
    );
    await expect(backCrumb).toHaveText('Hooks');
    await captureAt(page, width, '/hooks', 'forbidden');
  });
}
