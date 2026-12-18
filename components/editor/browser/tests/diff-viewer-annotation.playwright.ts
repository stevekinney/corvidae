import { loadManifest } from '@lostgradient/testing';
import { expect, test, type Locator, type Page } from '@playwright/test';

const manifest = loadManifest();

function fixtureRoute(slug: string): string {
  const entry = manifest.find((candidate) => candidate.slug === slug);
  const hash = entry?.fixtures?.find((fixture) => fixture.name === 'assertion')?.fixtureContentHash;
  if (hash === undefined) throw new Error(`Assertion fixture hash missing for ${slug}.`);
  return `/page/${slug}?snapshot=1&fixture=assertion&fixtureContentHash=${hash}`;
}

function control(page: Page, mountId: string, side: 'old' | 'new', line: number): Locator {
  return page.locator(
    `#${mountId} [data-cinder-annotation-control][data-cinder-side="${side}"][data-cinder-line="${line}"]`,
  );
}

test.describe('Diff review — DiffViewer annotation hooks', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('diff-viewer'), { waitUntil: 'load' });
    await page.waitForSelector('#app > *', { state: 'visible' });
  });

  test('clicking an added-side control commits a new-side selection', async ({ page }) => {
    const result = page.locator('#annotation-first-result');
    await expect(result).toHaveText('null');

    await control(page, 'example-mount-annotation-first', 'new', 3).click();

    await expect(result).toContainText('"side":"new"');
    await expect(result).toContainText('"startLine":3');
    await expect(result).toContainText('"endLine":3');
    await expect(result).toContainText('brand new');
  });

  test('a modified row exposes independent old and new selections', async ({ page }) => {
    const result = page.locator('#annotation-first-result');

    await control(page, 'example-mount-annotation-first', 'old', 2).click();
    await expect(result).toContainText('"side":"old"');
    await expect(result).toContainText('old middle');

    await control(page, 'example-mount-annotation-first', 'new', 2).click();
    await expect(result).toContainText('"side":"new"');
    await expect(result).toContainText('keep end');
  });

  test('an unchanged row is commentable on both sides', async ({ page }) => {
    const result = page.locator('#annotation-first-result');

    // The old-side control of an unchanged line is drawn only while it has focus, so it is reached
    // from the keyboard; a pointer lands on the visible new-side control over it.
    const oldSide = control(page, 'example-mount-annotation-first', 'old', 1);
    await oldSide.focus();
    // The first Enter starts a selection and the second commits it: one line, here.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(result).toContainText('"startLine":1');
    await expect(result).toContainText('keep');

    // While it has focus the old-side control is drawn over the new-side one; leaving it first
    // lets the pointer land on the new-side control.
    await oldSide.blur();
    await control(page, 'example-mount-annotation-first', 'new', 1).click();
    await expect(result).toContainText('"side":"new"');
  });

  test('keyboard Enter, Shift+ArrowDown, Enter commits a two-line same-side range', async ({
    page,
  }) => {
    const start = control(page, 'example-mount-annotation-first', 'old', 2);
    await start.focus();
    await page.keyboard.press('Enter');

    const result = page.locator('#annotation-first-result');
    // Starting a selection alone must not commit yet.
    await expect(result).toHaveText('null');

    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Enter');

    await expect(result).toContainText('"startLine":2');
    await expect(result).toContainText('"endLine":3');
    await expect(result).toContainText('old middle\\nkeep end');
  });

  test('Escape cancels a pending keyboard selection and returns focus to its origin', async ({
    page,
  }) => {
    const start = control(page, 'example-mount-annotation-first', 'new', 1);
    await start.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Escape');

    await expect(start).toBeFocused();
    await expect(page.locator('#annotation-first-result')).toHaveText('null');
  });

  test('shift-click extends from the last selection origin', async ({ page }) => {
    await control(page, 'example-mount-annotation-first', 'new', 1).click();
    await control(page, 'example-mount-annotation-first', 'new', 3).click({ modifiers: ['Shift'] });

    const result = page.locator('#annotation-first-result');
    await expect(result).toContainText('"startLine":1');
    await expect(result).toContainText('"endLine":3');
  });

  test('shift-clicking the other side is rejected without moving the origin', async ({ page }) => {
    // The old-side control of an unchanged line is drawn only while it has focus: keyboard first.
    await control(page, 'example-mount-annotation-first', 'old', 1).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await control(page, 'example-mount-annotation-first', 'new', 2).click({ modifiers: ['Shift'] });

    const result = page.locator('#annotation-first-result');
    // The origin (old:1) is untouched -- the cross-side attempt did not commit.
    await expect(result).toContainText('"side":"old"');
    await expect(result).toContainText('"startLine":1');
    await expect(result).toContainText('"endLine":1');
  });

  test('an annotation selection in one instance never affects a second instance', async ({
    page,
  }) => {
    await control(page, 'example-mount-annotation-first', 'new', 2).click();

    await expect(page.locator('#annotation-first-result')).not.toHaveText('null');
    await expect(page.locator('#annotation-second-result')).toHaveText('null');
  });

  test('the two instances never share a control id', async ({ page }) => {
    const firstIds = await page
      .locator('#example-mount-annotation-first [data-cinder-annotation-control]')
      .evaluateAll((elements) => elements.map((element) => element.id));
    const secondIds = await page
      .locator('#example-mount-annotation-second [data-cinder-annotation-control]')
      .evaluateAll((elements) => elements.map((element) => element.id));

    expect(firstIds.length).toBeGreaterThan(0);
    for (const id of firstIds) expect(secondIds).not.toContain(id);
  });

  test('the default (no annotation props) instance renders no annotation controls', async ({
    page,
  }) => {
    // The default mount is the only `.diff-viewer` rendered directly under
    // `#app`; the annotation-enabled mounts are each nested inside their own
    // wrapper div (`#example-mount-...`).
    const defaultMountControls = page.locator(
      '#app > .diff-viewer [data-cinder-annotation-control]',
    );
    await expect(defaultMountControls).toHaveCount(0);

    const enabledControls = page.locator(
      '#example-mount-annotation-first [data-cinder-annotation-control]',
    );
    await expect(enabledControls.first()).toBeVisible();
  });

  test('focusAnchor switches from final mode to unified to expose the old side, then focuses it', async ({
    page,
  }) => {
    const viewModeOutput = page.locator('#focus-anchor-view-mode');
    await expect(viewModeOutput).toHaveText('final');

    await page.getByRole('button', { name: 'Focus old line 2' }).click();

    await expect(viewModeOutput).toHaveText('unified');
    await expect(page.locator('#focus-anchor-result')).toContainText('"status":"focused"');

    const focused = control(page, 'example-mount-focus-anchor', 'old', 2);
    await expect(focused).toBeFocused();
  });

  test('a committed annotation selection survives diff-change navigation and a view-mode toggle', async ({
    page,
  }) => {
    const mountId = 'example-mount-annotation-first';
    const result = page.locator('#annotation-first-result');

    await control(page, mountId, 'new', 3).click();
    await expect(result).toContainText('"startLine":3');

    // `]` (next change) and Ctrl+Shift+D (cycle view mode) are this
    // DiffViewer instance's own keyboard shortcuts (bound on its root
    // element, not the window -- see `handleKeydown` in diff-viewer.svelte).
    // Sending them to the just-clicked control keeps focus inside the
    // instance without depending on which element the click itself left
    // focused.
    await control(page, mountId, 'new', 3).focus();
    await page.keyboard.press(']');
    await page.keyboard.press('Control+Shift+D');

    // Neither diff-change navigation (`userSelectedIndex`) nor a view-mode
    // toggle is wired to clear or resync the controlled annotation
    // selection -- it stays exactly what the host last committed until the
    // host itself changes it.
    await expect(result).toContainText('"startLine":3');
    await expect(result).toContainText('"side":"new"');
  });
});

test.describe('Diff review — DiffViewer stale-diff annotation gating', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${fixtureRoute('diff-viewer')}&stale=1`, { waitUntil: 'load' });
    await page.waitForSelector('#example-mount-stale-annotation .diff-viewer', {
      state: 'visible',
    });
  });

  test('going stale mid-session disables existing controls with a visible explanation; recompute re-enables them, and a saved marker stays visible throughout', async ({
    page,
  }) => {
    const mountId = 'example-mount-stale-annotation';
    const surface = page.locator(`#${mountId} .diff-viewer`);
    const target = control(page, mountId, 'new', 2);
    const savedMarker = page.locator(`#${mountId} [data-testid="stale-saved-comment"]`).first();

    // Realtime tier: the small document computes immediately, with an
    // enabled control and a saved-comment marker already on screen.
    await expect(surface).toHaveAttribute('data-ready', 'true');
    await expect(target).toBeEnabled();
    await expect(savedMarker).toBeVisible();

    // Push the document over the manual-tier threshold. `scheduleCompute`
    // for the manual tier only flips `isStale` -- it does not recompute --
    // so the same three rows (and the same marker) stay rendered, now stale.
    await page.getByRole('button', { name: 'Make document large' }).click();
    await expect(surface).not.toHaveAttribute('data-ready', 'true');
    await expect(target).toBeDisabled();
    await expect(page.locator(`#${mountId}`)).toContainText(
      'The diff is outdated. Recompute it to add a new comment; existing comments remain available.',
    );
    // Saved comments remain available while creation is disabled.
    await expect(savedMarker).toBeVisible();

    // Recompute (the toolbar's manual-tier "Compute Diff" trigger) clears
    // staleness and re-enables creation on the (newly recomputed) rows.
    await page.getByRole('button', { name: 'Compute Diff' }).click();
    await expect(surface).toHaveAttribute('data-ready', 'true');

    const resultBefore = await page.locator('#stale-annotation-result').textContent();
    expect(resultBefore).toBe('null');
    // The second control of an unchanged line is drawn only while focused, so a pointer press
    // targets the visible ones.
    const reenabled = page.locator(
      `#${mountId} [data-cinder-annotation-control]:not(:disabled):not([data-cinder-annotation-secondary])`,
    );
    await expect(reenabled.first()).toBeVisible();
    await reenabled.first().click();
    await expect(page.locator('#stale-annotation-result')).not.toHaveText('null');
  });
});
