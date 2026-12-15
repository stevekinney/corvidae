/**
 * Settings › Plugins (board PageSettingsSections, "Plugins, /settings/plugins", "Plugin, Save
 * configuration failed", "Demo detail", "Anthropic detail" and "Plugins loading and failing to
 * load") on the sample world, whose plugins are real: Guardrails and Inspectors run, Anthropic,
 * OpenAI, Gemini and TypeSafe need a key, and Demo, Ollama and Voyage are off. Where a board names
 * Web search, this reads Guardrails (decisions: "Plugins: the sample world uses real plugins"),
 * which has a text-list field and a number to draw the configuration form with.
 *
 * Each captioned state is captured for the design review (`design-review-capture.ts`) at the
 * widths Settings is drawn at.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { PLUGINS_COPY } from '~/src/application/copy/plugins.ts';
import { SETTINGS_COPY } from '~/src/application/copy/settings.ts';
import type { PluginsSnapshot } from '~/src/lib/host-plugins.ts';
import { assertedWidths } from './asserted-widths.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BASE_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { withSampleCatalog } from './sample-catalog.ts';

const SOURCE = 'settings-plugins.spec.ts';
const ROUTE = '/settings/plugins';

/** The wide desktops Settings › Plugins is also judged at, where its column stops growing (COR-2509). */
const WIDE_DESKTOP_WIDTHS = assertedWidths([1440, 1920] as const);

/**
 * Captures the screen at the three widths Settings is drawn at: desktop, tablet and phone, and at
 * `widths` when a scene is also judged at others. A scene whose state a resize rebuilds passes
 * `ready`, which brings the state back before each screenshot.
 */
async function captureAtEveryWidth(
  page: Page,
  state: string,
  route = ROUTE,
  widths: readonly number[] = [1280, 768, 375],
  ready?: (page: Page) => Promise<void>,
) {
  for (const width of widths) {
    await resizeAndSettle(page, { width, height: 900 });
    await captureForDesignReview(page, { route, state, source: SOURCE, ready });
  }
  await resizeAndSettle(page, { width: 1280, height: 900 });
}

async function open(page: Page, plugin: string, width = 1280, origin = E2E_SHOWCASE_URL) {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(`${origin}${ROUTE}?plugin=${plugin}`);
  await expect(page.locator(`[data-plugin-detail="${plugin}"]`)).toBeVisible();
}

const row = (page: Page, name: string) => page.locator(`[data-plugin-row="${name}"]`);
const detail = (page: Page, name: string) => page.locator(`[data-plugin-detail="${name}"]`);

test.describe('Settings › Plugins', () => {
  test.describe('on a touch phone', () => {
    test.use({ hasTouch: true, isMobile: true });

    test('matches the Checks select and names the section once (COR-2885)', async ({ page }) => {
      await resizeAndSettle(page, { width: 375, height: 900 });
      await page.goto(`${E2E_SHOWCASE_URL}/checks`);
      const kind = page
        .getByRole('search', { name: 'Filter checks' })
        .getByRole('combobox', { name: 'Kind', exact: true });
      await expect(kind).toContainText('All');
      await expect(kind).toHaveCSS('box-sizing', 'border-box');
      const checksFaceHeight = await kind.evaluate((control) =>
        Number.parseFloat(getComputedStyle(control).height),
      );

      await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);
      const section = page.getByRole('combobox', { name: 'Section', exact: true });
      await expect(section).toBeVisible();
      await expect(page.getByTestId('plugins-count')).toBeVisible();
      const target = await section.evaluate((control) => {
        const { x, y, width, height } = control.getBoundingClientRect();
        const centerX = x + width / 2;
        const centerY = y + height / 2;
        // Probe the actual hit area along the centerline, including outside the painted border.
        const offsets = Array.from({ length: 44 }, (_, index) => index - 21.5);
        return {
          height,
          coarse: matchMedia('(any-pointer: coarse)').matches,
          hitSamples: offsets.filter((offset) =>
            control.contains(document.elementFromPoint(centerX, centerY + offset)),
          ).length,
        };
      });
      await test.info().attach('phone select geometry', {
        contentType: 'application/json',
        body: JSON.stringify({
          checksFaceHeight,
          settingsFaceHeight: target.height,
          coarse: target.coarse,
          hitSamples: target.hitSamples,
        }),
      });
      expect(target.coarse).toBe(true);
      expect(Math.abs(target.height - checksFaceHeight)).toBeLessThanOrEqual(0.5);
      expect(target.hitSamples).toBe(44);

      await expect(section).toHaveText('Plugins');
      await expect(section).toHaveAttribute('aria-expanded', 'false');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Plugins', exact: true }),
      ).toBeAttached();
      await expect(
        page
          .getByRole('navigation', { name: 'Breadcrumb' })
          .getByText('Settings', { exact: true })
          .filter({ visible: true }),
      ).toHaveCount(1);
      const visibleSectionLabels = page
        .locator('.weft-shell-topbar__trail, .weft-settings__nav, .weft-settings__title-area')
        .getByText('Plugins', { exact: true })
        .filter({ visible: true })
        .and(page.locator(':not(.cinder-sr-only)'));
      await expect(visibleSectionLabels).toHaveCount(1);
      await expect(section.getByText('Plugins', { exact: true })).toBeVisible();

      await section.tap();
      await page.getByRole('option', { name: 'General', exact: true }).tap();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(section).toHaveText('General');
    });
  });

  for (const width of [1280, 768, 375]) {
    test(`list text shares its leading edge at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);
      const heading = page.getByTestId('plugins-count');
      const title = row(page, 'inspectors').locator('.ib-plugins__row-name');
      await expect(heading).toBeVisible();
      await expect(title).toBeVisible();
      const paintedLeft = (element: Element) => {
        const text = [...element.childNodes].find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        );
        if (!text) throw new Error('Missing painted text');
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect().left;
      };
      const listEdge = await heading.evaluate(paintedLeft);
      const rowEdge = await title.evaluate(paintedLeft);
      let pageEdge: number | undefined;
      if (width < 1280) {
        expect(new URL(page.url()).search).toBe('');
        const pageHeading = page.getByRole('heading', { level: 1, name: 'Plugins', exact: true });
        await expect(pageHeading).toHaveCount(1);
        const visiblePageLabel =
          width === 375 ? page.locator('label[for="weft-settings-section"]') : pageHeading;
        if (width === 375) {
          await expect(pageHeading).toHaveClass(/\bcinder-sr-only\b/);
          await expect(visiblePageLabel).toHaveText('Section');
        }
        await expect(visiblePageLabel).toBeVisible();
        pageEdge = await visiblePageLabel.evaluate(paintedLeft);
      }
      console.log(JSON.stringify({ width, listEdge, rowEdge, pageEdge }));
      expect(Math.abs(listEdge - rowEdge)).toBeLessThanOrEqual(0.5);
      if (pageEdge !== undefined) expect(Math.abs(listEdge - pageEdge)).toBeLessThanOrEqual(0.5);
      await row(page, 'inspectors').click();
      await expect(detail(page, 'inspectors')).toBeVisible();
    });
  }

  test('list and detail: the plugins by name with version, status and kind, and the open one with what it adds, its configuration form, and what uses it', async ({
    page,
    checkA11y,
  }) => {
    await open(page, 'guardrails');

    // The shell: breadcrumb, Plugins active in the section navigation, the heading and subtitle.
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Plugins');
    await expect(
      page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('link', { name: 'Plugins', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 1, name: 'Plugins' })).toBeVisible();
    await expect(page.getByText(PLUGINS_COPY.intro)).toBeVisible();

    // The list header counts the plugins beside a link to how to add one.
    const count = page.getByTestId('plugins-count');
    await expect(count).toHaveText(PLUGINS_COPY.listHeader.count(9));
    await expect(page.getByRole('link', { name: PLUGINS_COPY.listHeader.howToAdd })).toBeVisible();
    // The sample world's nine plugins, in the order the board lists them, each at 1.0.0, and not
    // Interborough's own built-in plugin.
    await expect(count).toContainText('9');
    await expect(page.locator('[data-plugin-row]')).toHaveCount(9);
    expect(
      await page
        .locator('[data-plugin-row]')
        .evaluateAll((rows) => rows.map((entry) => entry.getAttribute('data-plugin-row'))),
    ).toEqual([
      'inspectors',
      'anthropic',
      'openai',
      'gemini',
      'typesafe',
      'guardrails',
      'voyage',
      'demo',
      'ollama',
    ]);
    for (const entry of await page.locator('[data-plugin-row]').all()) {
      await expect(entry).not.toContainText('1.0.0');
      await expect(entry).not.toContainText('Package');
    }
    // A plugin that needs a key has a neutral Needs setup badge.
    await expect(row(page, 'anthropic')).toContainText('Needs setup');
    await expect(row(page, 'anthropic').locator('.cinder-badge')).toHaveAttribute(
      'data-cinder-variant',
      'neutral',
    );
    await expect(row(page, 'guardrails')).toContainText('Enabled');
    await expect(row(page, 'demo')).toContainText('Disabled');

    const opened = detail(page, 'guardrails');
    await expect(opened.getByRole('heading', { level: 3, name: 'Guardrails' })).toBeVisible();
    await expect(opened.getByRole('switch', { name: 'Enabled' })).toBeChecked();
    await expect(opened.getByText('1.0.0', { exact: true })).toBeVisible();
    await expect(opened).toContainText('@lostgradient/plugin-guardrails');
    const source = opened.locator('.cinder-description-list[data-cinder-variant="fields"]').filter({
      has: page.getByText(PLUGINS_COPY.sections.source, { exact: true }),
    });
    await expect(source.getByRole('button', { name: PLUGINS_COPY.copyLocation })).toBeVisible();
    await expect(opened).toContainText('Package plugin, loaded at startup');
    const adds = opened.getByTestId('plugin-adds');
    await expect(
      adds.locator('.cinder-description-list[data-cinder-variant="fields"] dd'),
    ).toContainText([/Code safety/i]);
    await expect(adds).not.toContainText('guardrails:code-safety');

    // The configuration is a form built from the plugin's own schema, with one explicit Save.
    const configuration = opened.getByTestId('plugin-configuration');
    await expect(configuration).toContainText(PLUGINS_COPY.configuration.description);
    await expect(configuration.locator('textarea')).toHaveCount(0);
    await expect(configuration.locator('[data-cinder-field="blockedPatterns"]')).toBeVisible();
    // The schema gives it no title, so the row is labelled in words and shows no key.
    const groundingRow = configuration.locator('[data-cinder-field="groundingThreshold"]');
    await expect(groundingRow).toContainText('Grounding threshold');
    await expect(groundingRow).not.toContainText('groundingThreshold');
    await expect(configuration.getByRole('button', { name: 'Save configuration' })).toBeVisible();
    await expect(configuration).toContainText(PLUGINS_COPY.configuration.note);
    await expect(opened.getByTestId('plugin-in-use')).toHaveText(
      PLUGINS_COPY.inUse.nothing('Guardrails'),
    );

    await checkA11y('settings plugins at 1280px');

    // The sample world holds one change that waits for a restart.
    const summary = page.getByTestId('settings-restart-summary');
    const revertButton = summary.getByRole('button', { name: 'Revert 1 change' });
    const restartButton = summary.getByRole('button', { name: 'Restart now' });
    await expect(summary).toHaveCount(1);
    await expect(summary).toContainText('1 change waits for a restart');
    await expect(summary).toContainText(
      'Running work picks up where it stopped; reviews stay waiting.',
    );
    for (const width of [1280, 375] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      if (width === 375) {
        // The compact notice keeps both actions on one row on a phone; its summary opens the detail.
        await expect(revertButton).toBeVisible();
        await expect(restartButton).toBeVisible();
        await expect(revertButton, `Revert stays secondary at ${width}px`).toContainClass(
          'button-variant-secondary',
        );
        await expect
          .soft(restartButton, `Restart now is primary at ${width}px`)
          .toContainClass('button-variant-primary');
      } else {
        await expect(revertButton).toBeVisible();
        await expect(restartButton).toBeVisible();
        await expect(revertButton, `Revert stays secondary at ${width}px`).toContainClass(
          'button-variant-secondary',
        );
        await expect
          .soft(restartButton, `Restart now is primary at ${width}px`)
          .toContainClass('button-variant-primary');
      }
    }

    // On a phone the restart banner's two buttons are compact and side by side, not bars across
    // the banner (COR-2511).
    for (const width of [375, 320] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await expect(summary).toBeVisible();
      await summary.locator('summary').press('Enter');
      await expect(revertButton).toContainClass('button-variant-secondary');
      await expect(restartButton).toContainClass('button-variant-primary');
      await expect(page.getByTestId('settings-revert')).toBeVisible();
      await expect(summary.getByRole('button', { name: 'Restart now' })).toBeVisible();
      // One evaluation reads every box, so they all come from one layout.
      const boxes = await readBoxes(page, {
        banner: summary,
        revert: page.getByTestId('settings-revert'),
        restartNow: summary.getByRole('button', { name: 'Restart now' }),
      });
      for (const key of ['revert', 'restartNow'] as const) {
        expect(
          boxes[key].width,
          `${key} is narrower than half the banner at ${width}px`,
        ).toBeLessThan(boxes.banner.width / 2);
      }
      if (width === 375) {
        console.log('COR-2887 ready Plugins notice ' + JSON.stringify({ width, ...boxes }));
        await expect(summary).toHaveCount(1);
        await expect(summary).toBeInViewport({ ratio: 1 });
        await restartButton.click();
        const confirmation = page.getByRole('dialog', { name: 'Restart Interborough now?' });
        await expect(confirmation).toBeVisible();
        await confirmation.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirmation).toHaveCount(0);
        const { revert, restartNow } = boxes;
        expect(
          revert.y < restartNow.y + restartNow.height && restartNow.y < revert.y + revert.height,
          'the two buttons share a line at 375px',
        ).toBe(true);
      }
      await summary.locator('summary').press('Enter');
    }

    // On a phone the plugin is flat on the page: no border, radius or background of its own, and
    // its text starts where the page's heading does, with nothing overflowing (COR-2512).
    const frame = page.locator('.ib-plugins__frame');
    for (const width of [375, 320] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      await expect(opened.getByRole('heading', { level: 3, name: 'Guardrails' })).toBeVisible();
      const flat = await frame.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          border: style.borderTopWidth,
          radius: style.borderTopLeftRadius,
          background: style.backgroundColor,
        };
      });
      expect(flat, `the frame is a plain wrapper at ${width}px`).toEqual({
        border: '0px',
        radius: '0px',
        background: 'rgba(0, 0, 0, 0)',
      });
      const overflow = await page.evaluate(() => {
        const scroller = document.scrollingElement;
        return scroller === null ? 0 : scroller.scrollWidth - scroller.clientWidth;
      });
      expect(overflow, `nothing overflows horizontally at ${width}px`).toBe(0);
      if (width === 320) {
        const boxes = await readBoxes(page, {
          sectionSelect: page.getByRole('combobox', { name: SETTINGS_COPY.sectionSelect }),
          pluginName: opened.getByRole('heading', { level: 3, name: 'Guardrails' }),
        });
        expect(
          Math.abs(boxes.pluginName.x - boxes.sectionSelect.x),
          'the plugin text starts at the section select’s edge at 320px',
        ).toBeLessThanOrEqual(2);
      }
    }

    // The heading and the list/detail frame share a wide reading measure (COR-2509).
    // The pending restart strip belongs to all Settings and spans the outlet above them.
    for (const width of WIDE_DESKTOP_WIDTHS) {
      await resizeAndSettle(page, { width, height: 900 });
      await expect(summary).toBeVisible();
      await expect(opened.getByRole('heading', { level: 3, name: 'Guardrails' })).toBeVisible();
      const outlet = page.locator('.weft-shell-outlet');
      const edges = await readBoxes(page, {
        banner: summary,
        outlet,
        heading: page.locator('.weft-settings__title-area'),
        frame,
      });
      if (width === 1920) {
        console.log('COR-2887 ready Plugins notice ' + JSON.stringify({ width, ...edges }));
        await expect(summary).toHaveCount(1);
        await expect(revertButton).toBeEnabled();
        await expect(restartButton).toBeEnabled();
      }
      expect(edges.banner.x).toBeCloseTo(edges.outlet.x, 0);
      expect(edges.banner.width).toBeCloseTo(
        await outlet.evaluate((element) => element.clientWidth),
        0,
      );
      expect(edges.heading.x).toBeCloseTo(edges.frame.x, 0);
      expect(edges.heading.width).toBeCloseTo(edges.frame.width, 0);
    }
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await captureAtEveryWidth(page, 'list-and-detail', ROUTE, [
      1280,
      768,
      375,
      ...WIDE_DESKTOP_WIDTHS,
    ]);

    await resizeAndSettle(page, { width: 375, height: 900 });
    const undo = page
      .locator('.cinder-toast', { hasText: 'Reverted 1 change. Nothing needs a restart.' })
      .getByRole('button', { name: 'Undo' });
    await summary.locator('summary').click();
    await expect(revertButton).toBeVisible();
    await revertButton.click();
    let primaryFailure: unknown;
    let cleanupFailure: AggregateError | undefined;
    try {
      await expect(undo).toBeVisible();
      await expect(summary).toHaveCount(0);
    } catch (error) {
      primaryFailure = error;
    } finally {
      // Restore the shared showcase setting for the other specs.
      try {
        await undo.click();
        await expect(summary).toBeVisible();
      } catch (error) {
        cleanupFailure = new AggregateError(
          primaryFailure === undefined ? [error] : [primaryFailure, error],
          'Plugins settings cleanup failed',
        );
      }
    }
    if (cleanupFailure) throw cleanupFailure;
    if (primaryFailure !== undefined) throw primaryFailure;
  });

  for (const property of ['version', 'source kind'] as const) {
    test(`list and detail: a differing ${property} appears in its row`, async ({ page }) => {
      const version = property === 'version' ? '2.0.0' : '1.0.0';
      const folder = property === 'source kind';
      const folderLocation = '/home/.interborough/plugins/guardrails';
      await page.route('**/host/plugins', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        const snapshot = (await response.json()) as PluginsSnapshot;
        const plugin = snapshot.plugins.find((entry) => entry.descriptor.name === 'guardrails');
        if (plugin === undefined) throw new Error('The showcase host did not return Guardrails.');
        plugin.descriptor.version = version;
        if (folder) {
          plugin.source = 'folder';
          plugin.location = folderLocation;
        }
        return route.fulfill({ response, json: snapshot });
      });
      await open(page, 'guardrails');

      const entry = row(page, 'guardrails');
      if (folder) {
        await expect(entry).toContainText('Folder');
        await expect(entry).not.toContainText(version);
      } else {
        await expect(entry).toContainText(version);
        await expect(entry).not.toContainText('Package');
      }

      const opened = detail(page, 'guardrails');
      await expect(opened.getByText(version, { exact: true })).toBeVisible();
      await expect(
        opened.getByText(PLUGINS_COPY.sourceKind[folder ? 'folder' : 'package']),
      ).toBeVisible();
      if (folder) await expect(opened).toContainText(folderLocation);
    });
  }

  test('with nothing named in the address the first plugin is open beside the list, and below the push breakpoint the list comes first', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);
    // Inspectors stands in for the board's Web search, the first plugin of the list.
    const opened = detail(page, 'inspectors');
    await expect(opened.getByRole('heading', { level: 3, name: 'Inspectors' })).toBeVisible();
    await expect(opened.getByRole('switch', { name: 'Enabled' })).toBeChecked();
    const location = '@lostgradient/plugin-inspectors';
    const source = opened.locator('.cinder-copyable-value').filter({ hasText: location });
    const copyTarget = source.getByRole('button', { name: PLUGINS_COPY.copyLocation });
    await expect(copyTarget).toBeVisible();
    await expect(opened).toContainText('Package plugin, loaded at startup');
    await expect(opened.getByTestId('plugin-adds')).toBeVisible();
    // What uses the plugin sits under its own section heading, in the muted helper style.
    const usage = opened.getByTestId('plugin-usage');
    await expect(usage.getByRole('heading', { name: PLUGINS_COPY.sections.usage })).toBeVisible();
    await expect(usage.getByTestId('plugin-in-use')).toHaveText(
      PLUGINS_COPY.inUse.nothing('Inspectors'),
    );
    await expect(page.getByText(PLUGINS_COPY.emptyDetail.title)).toHaveCount(0);
    await captureAtEveryWidth(page, 'first-open');

    // Measure the final character's text range and the button in the same layout.
    const copyGap = await source.evaluate((value) => {
      const textEnd = value.querySelector('.cinder-copyable-value__end');
      const control = textEnd?.querySelector('.cinder-copyable-value__control');
      const button = control?.querySelector('button');
      if (!textEnd || !control || !button) throw new Error('The copyable source is incomplete.');
      const range = document.createRange();
      range.selectNodeContents(textEnd);
      range.setEndBefore(control);
      return button.getBoundingClientRect().left - range.getBoundingClientRect().right;
    });
    expect(
      Math.abs(copyGap),
      'gap from the source text to its copy target at 1280px',
    ).toBeLessThanOrEqual(16);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await copyTarget.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(location);

    // Stacked, one pane shows at a time and the list is where it starts.
    await resizeAndSettle(page, { width: 375, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);
    await expect(row(page, 'inspectors')).toBeVisible();
    await expect(page.locator('[data-plugin-detail]')).toHaveCount(0);
  });

  test('Save configuration failed: the typed value stays, the error is named under the button, and Save is the retry', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expectEvery({
      pattern: /net::ERR_FAILED/,
      reason: 'the test holds the host down for the save, so the request has no answer',
    });
    await open(page, 'guardrails');
    const field = detail(page, 'guardrails').locator(
      '[data-cinder-field="groundingThreshold"] input',
    );
    await field.fill('0.5');
    await page.route('**/host/plugins/guardrails', (route) => route.abort('failed'));

    const save = detail(page, 'guardrails').getByRole('button', { name: 'Save configuration' });
    await save.click();

    const failure = detail(page, 'guardrails').locator('.cinder-form-actions__error');
    await expect(failure).toContainText('Couldn’t save the configuration.');
    await expect(failure).toContainText('Interborough didn’t answer.');
    await expect(field).toHaveValue('0.5');
    await expect(save).toBeEnabled();
    await expect(detail(page, 'guardrails')).toContainText(PLUGINS_COPY.configuration.note);
    // The restart count did not move: nothing was saved.
    await expect(page.getByTestId('settings-restart-summary')).toContainText(
      '1 change waits for a restart',
    );
    await captureAtEveryWidth(page, 'save-failed');
  });

  test('every kind of configuration field: text, select, switch, number, tags, duration, a group and a list of groups, as rows', async ({
    page,
    checkA11y,
  }) => {
    // The host's answer is changed to a fixture plugin whose schema holds one field of every kind
    // the rows draw, so the design review sees them all in one place. Guardrails' name stands in.
    await page.route('**/host/plugins', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const snapshot = await response.json();
      for (const plugin of snapshot.plugins as {
        descriptor: { name: string };
        configuration: unknown;
        configurationSchema: unknown;
      }[]) {
        if (plugin.descriptor.name !== 'guardrails') continue;
        plugin.configuration = {
          searchAddress: 'https://search.example',
          // No `region`: the optional choice has no default and nothing stored, so it reads Not set.
          includeSnippets: true,
          limit: 0.8,
          blockedSites: ['example.com', 'example.org'],
          cacheMs: 300000,
          account: { owner: 'Operations' },
          roots: [{ path: '/srv/data' }],
        };
        plugin.configurationSchema = {
          type: 'object',
          properties: {
            searchAddress: {
              type: 'string',
              title: 'Search address',
              description: 'The service the search goes to.',
            },
            region: { type: 'string', enum: ['us', 'eu'], description: 'Where the work runs.' },
            includeSnippets: { type: 'boolean', description: 'Show an excerpt with each result.' },
            limit: { type: 'number', description: 'How many results come back.' },
            blockedSites: {
              type: 'array',
              items: { type: 'string' },
              description: 'Sites that are never searched.',
            },
            cacheMs: { type: 'number', description: 'How long a result is kept.' },
            account: {
              type: 'object',
              description: 'Who the work is billed to.',
              properties: { owner: { type: 'string', title: 'Owner' } },
            },
            roots: {
              type: 'array',
              description: 'Folders the plugin may read.',
              items: { type: 'object', properties: { path: { type: 'string' } } },
            },
          },
          required: ['searchAddress'],
        };
      }
      return route.fulfill({ response, json: snapshot });
    });
    await open(page, 'guardrails');

    const configuration = detail(page, 'guardrails').getByTestId('plugin-configuration');
    for (const key of [
      'searchAddress',
      'region',
      'includeSnippets',
      'limit',
      'blockedSites',
      'cacheMs',
      'account',
      'roots',
    ]) {
      await expect(configuration.locator(`[data-cinder-field="${key}"]`)).toBeVisible();
    }
    await expect(configuration.locator('[data-cinder-field="region"] select')).toHaveValue('');
    await checkA11y('settings plugins, every kind of configuration field, at 1280px');

    // The list and the open plugin share the one settings column, so the open plugin's pane is too
    // narrow for a label beside its control: a row's label leads and its control stacks under it on
    // the same leading edge (a text, a select and a switch), and Save sits at the inline end of the
    // form (COR-2500).
    const controlOf = (key: string, selector: string) =>
      configuration.locator(`[data-cinder-field="${key}"]`).locator(selector).first();
    const labelOf = (key: string) =>
      configuration.locator(`[data-cinder-field="${key}"] .cinder-form-field__label`).first();
    // At 1264px a 15px scrollbar that never hides takes room too, so the rows must stack there as well.
    for (const wideWidth of [1264, 1280, ...WIDE_DESKTOP_WIDTHS] as const) {
      await resizeAndSettle(page, { width: wideWidth, height: 900 });
      // Settled: every control is visible at this width before any box is read.
      await expect(controlOf('includeSnippets', '[role="switch"]')).toBeVisible();
      await expect(controlOf('blockedSites', '.cinder-tag-input__control')).toBeVisible();
      const saveButton = configuration.getByRole('button', { name: 'Save configuration' });
      await expect(saveButton).toBeVisible();
      // One evaluation reads every box, so they all come from one layout.
      const boxes = await readBoxes(page, {
        searchAddressLabel: labelOf('searchAddress'),
        searchAddress: controlOf('searchAddress', 'input'),
        regionLabel: labelOf('region'),
        region: controlOf('region', 'select'),
        limitLabel: labelOf('limit'),
        limit: controlOf('limit', 'input'),
        owner: controlOf('account', 'input'),
        includeSnippetsLabel: labelOf('includeSnippets'),
        includeSnippets: controlOf('includeSnippets', '[role="switch"]'),
        tagsRow: configuration.locator('[data-cinder-field="blockedSites"] .cinder-setting-row'),
        tags: controlOf('blockedSites', '.cinder-tag-input__control'),
        form: configuration.locator('form'),
        save: saveButton,
      });
      for (const key of ['searchAddress', 'region', 'limit'] as const) {
        const label = boxes[`${key}Label`];
        const control = boxes[key];
        expect(
          control.y,
          `${key} control sits under its label at ${wideWidth}px`,
        ).toBeGreaterThanOrEqual(label.y + label.height - 1);
      }
      // A switch stays on its label's line at the inline end, even in a narrow pane.
      expect(boxes.includeSnippets.x).toBeGreaterThan(boxes.includeSnippetsLabel.x);
      expect(
        boxes.includeSnippets.y <
          boxes.includeSnippetsLabel.y + boxes.includeSnippetsLabel.height &&
          boxes.includeSnippetsLabel.y < boxes.includeSnippets.y + boxes.includeSnippets.height,
      ).toBe(true);
      // Text entry shares one leading edge down the rows.
      expect(Math.abs(boxes.region.x - boxes.searchAddress.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(boxes.limit.x - boxes.searchAddress.x)).toBeLessThanOrEqual(1);
      // A group of one short field draws it in the same column: the Owner control starts where the
      // text control does, not at the row's start (COR-2510).
      expect(Math.abs(boxes.owner.x - boxes.searchAddress.x)).toBeLessThanOrEqual(2);
      // The tag list sits under its row at the row's width, not squeezed into the control column.
      expect(boxes.tags.width).toBeGreaterThan(boxes.tagsRow.width * 0.6);
      expect(
        Math.abs(boxes.form.x + boxes.form.width - (boxes.save.x + boxes.save.width)),
      ).toBeLessThanOrEqual(2);
      if (wideWidth === 1920) {
        // No paragraph of the detail pane is wider than about 90 characters of its own type (the
        // widest a line can be).
        const widest = await detail(page, 'guardrails').evaluate((pane) => {
          let most = 0;
          for (const paragraph of pane.querySelectorAll('p')) {
            const probe = document.createElement('span');
            probe.style.cssText = 'position: absolute; visibility: hidden; inline-size: 1ch';
            paragraph.append(probe);
            const characterWidth = probe.getBoundingClientRect().width;
            probe.remove();
            most = Math.max(most, paragraph.getBoundingClientRect().width / characterWidth);
          }
          return most;
        });
        expect(widest, 'the longest line of text at 1920px, in characters').toBeLessThanOrEqual(90);
      }
    }

    const layout = page.locator('.ib-plugins__frame > .cinder-list-detail');
    for (const width of [1280, 375, 320, ...WIDE_DESKTOP_WIDTHS] as const) {
      await resizeAndSettle(page, { width, height: 900 });
      // ListDetail measures its root and renders `stacked` below 600px, replacing the detail pane
      // when that breakpoint flips. Wait for the new layout before scrolling the form.
      await expect(layout).toHaveAttribute(
        'data-cinder-layout',
        width <= 375 ? 'stacked' : 'split',
      );
      if (width <= 375) {
        await expect(
          configuration.getByRole('button', { name: 'Save', exact: true }),
        ).toBeVisible();
        await expect(
          configuration.getByRole('button', { name: 'Save configuration', exact: true }),
        ).toHaveCount(0);
        const boxes = await readBoxes(page, {
          searchAddressLabel: labelOf('searchAddress'),
          searchAddress: controlOf('searchAddress', 'input'),
          regionLabel: labelOf('region'),
          region: controlOf('region', 'select'),
          includeSnippetsLabel: labelOf('includeSnippets'),
          includeSnippets: controlOf('includeSnippets', '[role="switch"]'),
        });
        for (const key of ['searchAddress', 'region'] as const) {
          const label = boxes[`${key}Label`];
          const control = boxes[key];
          expect(
            control.y,
            `${key} control stacks below its label at ${width}px`,
          ).toBeGreaterThanOrEqual(label.y + label.height);
        }
        // A switch keeps the label's line, at the inline end.
        expect(
          boxes.includeSnippets.x,
          `the switch sits after its label at ${width}px`,
        ).toBeGreaterThan(boxes.includeSnippetsLabel.x);
        const overflow = await page.evaluate(() => {
          const scroller = document.scrollingElement;
          return scroller === null ? 0 : scroller.scrollWidth - scroller.clientWidth;
        });
        expect(overflow, `nothing overflows horizontally at ${width}px`).toBe(0);
      }
      await configuration.scrollIntoViewIfNeeded();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'configuration-every-kind',
        source: SOURCE,
      });
      // The rest of the form: the group's field, the list of groups and Save.
      await configuration.locator('[data-cinder-field="roots"]').scrollIntoViewIfNeeded();
      await configuration
        .getByRole('button', { name: width <= 375 ? 'Save' : 'Save configuration', exact: true })
        .scrollIntoViewIfNeeded();
      await captureForDesignReview(page, {
        route: ROUTE,
        state: 'configuration-every-kind-end',
        source: SOURCE,
      });
    }
    await resizeAndSettle(page, { width: 1280, height: 900 });
  });

  test('a disabled plugin: the switch reads Disabled, what it holds back is named, and enabling it is explained next to the switch', async ({
    page,
  }) => {
    await open(page, 'demo');
    await expect(row(page, 'demo')).toContainText('Disabled');

    const demo = detail(page, 'demo');
    await expect(demo.getByRole('switch', { name: 'Disabled' })).not.toBeChecked();
    await expect(demo.getByTestId('plugin-holding-back')).toContainText('Holding back.');
    await expect(demo.getByTestId('plugin-holding-back')).toContainText(
      'Release helper and Changelog writer are unavailable until Demo is enabled.',
    );
    await expect(demo).toContainText(PLUGINS_COPY.enableNote);
    await captureAtEveryWidth(page, 'disabled-plugin');
  });

  test('a provider plugin that needs setup: the neutral status, its missing key with the one action, and where it is saved', async ({
    page,
  }) => {
    await open(page, 'anthropic');

    const anthropic = detail(page, 'anthropic');
    await expect(anthropic).toContainText('Needs setup');
    const secret = anthropic.locator('[data-secret="anthropic-api-key"]');
    await expect(secret).toContainText('Anthropic API key');
    await expect(secret).toContainText('Missing');
    const addKey = secret.getByRole('button', { name: /Add the key/ });
    await expect(addKey).toBeVisible();
    // At 1280px the row's one action sits at its inline end.
    const { secretBox, addKeyBox } = await readBoxes(page, {
      secretBox: secret,
      addKeyBox: addKey,
    });
    expect(
      Math.abs(secretBox.x + secretBox.width - (addKeyBox.x + addKeyBox.width)),
    ).toBeLessThanOrEqual(2);
    // Where or how the key is stored never renders (owner, 2026-11-19).
    await expect(anthropic.getByTestId('plugin-secret-note')).toHaveText(
      'The models appear as soon as the key passes a test.',
    );
    await captureAtEveryWidth(page, 'needs-setup');
  });

  test('a running provider plugin with its key saved: the secret reads Set with Replace, and the note about saving a missing key is gone', async ({
    page,
  }) => {
    // The main host has Anthropic connected: its key is saved, and the sample catalog fills its models.
    await withSampleCatalog(page);
    await open(page, 'anthropic', 1280, E2E_BASE_URL);

    const anthropic = detail(page, 'anthropic');
    await expect(anthropic).not.toContainText('Needs setup');
    const secret = anthropic.locator('[data-secret="anthropic-api-key"]');
    await expect(secret).toContainText('Anthropic API key');
    await expect(secret).toContainText('Set');
    await expect(secret).not.toContainText('Missing');
    await expect(secret.getByRole('button', { name: 'Replace Anthropic API key' })).toHaveText(
      'Replace',
    );
    await expect(anthropic.getByTestId('plugin-secret-note')).toHaveCount(0);
    await captureAtEveryWidth(page, 'secret-set');
  });

  test('loading shows skeleton rows and then a status line with Cancel, and a failure says so with Try again and Open Health', async ({
    page,
    pageErrors,
  }) => {
    pageErrors.expect({
      pattern: loggedFailedResponse(500, /\/host\/plugins/),
      reason: 'the test answers the read of the plugins with an error to draw the failed state',
    });
    await page.clock.install();
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/host/plugins', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await held;
      return route.fulfill({ status: 500, json: { error: 'failed' } });
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);

    // The navigation and the heading are real while the rows are placeholders.
    await expect(page.getByRole('heading', { level: 1, name: 'Plugins' })).toBeVisible();
    await page.clock.runFor(400);
    // The placeholder is the page's own list and detail panes, announced once as loading (COR-2513).
    const loading = page.getByTestId('plugins-loading');
    await expect(loading.locator('.cinder-skeleton-row').first()).toBeVisible();
    // One live region says it, however many rows are drawn; the still-loading line is empty so far.
    await expect(loading.getByText(PLUGINS_COPY.loading.label, { exact: true })).toHaveCount(1);
    await expect(loading.getByText(PLUGINS_COPY.loading.stillLoading)).toHaveCount(0);
    // A resize across the list-and-detail layouts builds the placeholder again, so each capture
    // brings the state back first: the rows after their delay, then the still-loading line.
    await captureAtEveryWidth(page, 'loading', ROUTE, [1280, 768, 375], async (capturePage) => {
      await capturePage.clock.runFor(400);
      await expect(
        capturePage.getByTestId('plugins-loading').locator('.cinder-skeleton-row').first(),
      ).toBeVisible();
    });
    const stillLoading = async (capturePage: Page) => {
      await capturePage.clock.runFor(10_400);
      await expect(capturePage.getByText(PLUGINS_COPY.loading.stillLoading)).toBeVisible();
      await expect(
        capturePage.getByRole('button', { name: PLUGINS_COPY.loading.cancel }),
      ).toBeVisible();
    };
    await stillLoading(page);
    await captureAtEveryWidth(page, 'still-loading', ROUTE, [1280, 768, 375], stillLoading);

    release?.();
    const failed = page.getByTestId('plugins-load-failed');
    await expect(failed).toContainText('Couldn’t load plugins.');
    await expect(failed).toContainText(/\(500\)/);
    await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(failed.getByRole('link', { name: 'Open Health' })).toHaveAttribute(
      'href',
      '/health',
    );
    await captureAtEveryWidth(page, 'load-failed');
  });

  test('the loading placeholder has the loaded page’s shape: its frame, list column and detail pane sit where the loaded ones do, and the heading does not move', async ({
    page,
  }) => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/host/plugins', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await held;
      return route.fallback();
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);

    const frame = page.locator('.ib-plugins__frame');
    const placeholder = page.getByTestId('plugins-loading');
    const regions = {
      heading: page.getByRole('heading', { level: 1, name: 'Plugins' }),
      frame,
      list: frame.locator('.cinder-list-detail__list'),
      detail: frame.locator('.cinder-list-detail__detail'),
    };
    // Settled: the placeholder rows are drawn (they wait 300 ms) before any box is read.
    await expect(placeholder.locator('.cinder-skeleton-row').first()).toBeVisible();
    await expect(regions.detail).toBeVisible();
    const waiting = await readBoxes(page, regions);

    release?.();
    await expect(row(page, 'inspectors')).toBeVisible();
    await expect(detail(page, 'inspectors')).toBeVisible();
    await expect(placeholder).toHaveCount(0);
    const loaded = await readBoxes(page, regions);

    expect(Math.abs(waiting.frame.x - loaded.frame.x), 'frame left edge').toBeLessThanOrEqual(2);
    expect(
      Math.abs(waiting.frame.x + waiting.frame.width - (loaded.frame.x + loaded.frame.width)),
      'frame right edge',
    ).toBeLessThanOrEqual(2);
    expect(Math.abs(waiting.frame.y - loaded.frame.y), 'frame top edge').toBeLessThanOrEqual(2);
    // The list column keeps its width and sits beside the detail pane.
    expect(
      Math.abs(waiting.list.width - loaded.list.width),
      'list column width',
    ).toBeLessThanOrEqual(2);
    expect(waiting.detail.x, 'the detail pane is beside the list').toBeGreaterThan(
      waiting.list.x + waiting.list.width - 2,
    );
    expect(
      Math.abs(waiting.heading.y - loaded.heading.y),
      'heading does not move',
    ).toBeLessThanOrEqual(1);
  });

  test('enabling a disabled plugin asks first, in a confirm dialog that says it restarts, and Cancel changes nothing', async ({
    page,
    checkA11y,
  }) => {
    await open(page, 'demo');
    const restarts: string[] = [];
    page.on('request', (request) => {
      // Reads of the Bureau are POSTs too; only a write or a restart of the host is a change.
      if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/host/')) {
        restarts.push(request.url());
      }
    });

    await detail(page, 'demo').getByRole('switch', { name: 'Disabled' }).click();

    const question = page.getByRole('dialog', { name: PLUGINS_COPY.enable.title('Demo') });
    await expect(question).toBeVisible();
    await expect(question).toContainText('Interborough restarts to load it.');
    await expect(question).toContainText(
      'Running work picks up where it stopped; reviews stay waiting.',
    );
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(question.getByRole('button', { name: 'Enable and restart' })).toBeVisible();
    await checkA11y('settings plugins enable question');
    await captureAtEveryWidth(page, 'enable-confirm');

    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    await expect(detail(page, 'demo').getByRole('switch', { name: 'Disabled' })).not.toBeChecked();
    expect(restarts).toEqual([]);
  });

  test('disabling a plugin asks first, in a confirm dialog that lists what depends on it before restarting', async ({
    page,
    checkA11y,
  }) => {
    await open(page, 'guardrails');

    await detail(page, 'guardrails').getByRole('switch', { name: 'Enabled' }).click();

    const question = page.getByRole('dialog', { name: PLUGINS_COPY.disable.title('Guardrails') });
    await expect(question).toBeVisible();
    await expect(question).toContainText('Interborough restarts to unload it. What depends on it:');
    await expect(question).toContainText(PLUGINS_COPY.disable.reassurance);
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(question.getByRole('button', { name: 'Disable and restart' })).toBeVisible();
    await checkA11y('settings plugins disable question');
    await captureAtEveryWidth(page, 'disable-confirm');

    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    await expect(detail(page, 'guardrails').getByRole('switch', { name: 'Enabled' })).toBeChecked();
  });

  /** A run of a Demo agent as `bureau.tasks.list` shows it. */
  const runOf = (id: string, status: string, agentName: string, openWaits: unknown[] = []) => ({
    id,
    contextId: `session-${id}`,
    agentName,
    owner: 'anonymous:local',
    actor: null,
    kind: 'chat',
    origin: { kind: 'chat' },
    status,
    finishReason: null,
    statusMessage: null,
    createdAt: '2026-11-02T09:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
    cleanup: null,
    openWaits,
  });

  /** Answers the reads the disable question makes of the runs in flight, and sends every other call on. */
  async function answerRuns(
    page: Page,
    options: {
      failing?: boolean;
      /** How many runs are working, beyond the one that waits on a person. */
      working?: number;
      /** Holds the read of the runs until this settles, to capture the switch while it waits. */
      hold?: Promise<void>;
    } = {},
  ) {
    const { failing = false, working = 1, hold } = options;
    const titles: Record<string, string> = {
      'session-run-1': 'Weekly changelog',
      'session-run-2': 'Triage the inbox',
      'session-run-3': 'Draft the release notes',
      'session-run-4': 'Summarise the board',
      'session-run-5': 'Answer the customer',
      'session-run-6': 'Sort the receipts',
      'session-run-7': 'Plan the offsite',
    };
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as {
        id: unknown;
        method: string;
        params: { status?: string; contextId?: string };
      };
      if (body.method === 'bureau.tasks.list') {
        await hold;
        if (failing) return route.fulfill({ status: 500, json: { error: 'The server is down.' } });
        const byStatus: Record<string, unknown[]> = {
          working: [
            runOf('run-1', 'working', 'demo:echo'),
            // Runs 3 and on are working too, so a plugin can have more than the five that are named.
            ...Array.from({ length: working - 1 }, (_, index) =>
              runOf(`run-${String(index + 3)}`, 'working', 'demo:echo'),
            ),
          ],
          'input-required': [
            runOf('run-2', 'input-required', 'demo:request-human-input', [
              { kind: 'human-wait', reviewId: 'review-1', signalName: 'answer' },
            ]),
          ],
        };
        return route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: body.id,
            result: { tasks: byStatus[body.params.status ?? ''] ?? [], nextPageToken: null },
          },
        });
      }
      if (body.method === 'bureau.contexts.get') {
        const contextId = body.params.contextId ?? '';
        return route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              id: contextId,
              owner: 'anonymous:local',
              agentName: 'demo:echo',
              title: titles[contextId] ?? null,
              lastMessagePreview: null,
              parentContextId: null,
              forkedFromMessageId: null,
              model: null,
              effort: null,
              permissionMode: 'on-changes',
              configVersion: 0,
              messageCount: 1,
              createdAt: '2026-11-02T09:00:00.000Z',
              updatedAt: '2026-11-02T10:00:00.000Z',
              activity: 'idle',
            },
          },
        });
      }
      return route.fallback();
    });
  }

  test('disabling a plugin whose agents have runs in flight names them first, and the confirmation fails them', async ({
    page,
    checkA11y,
  }) => {
    await answerRuns(page);
    await open(page, 'demo', 1280, E2E_BASE_URL);

    await detail(page, 'demo').getByRole('switch', { name: 'Enabled' }).click();

    const question = page.getByRole('dialog', { name: PLUGINS_COPY.disable.title('Demo') });
    await expect(question).toBeVisible();
    const runs = question.locator('[data-impact="inFlightRuns"]');
    await expect(runs).toContainText('2 runs');
    await expect(runs).toContainText('Weekly changelog');
    await expect(runs).toContainText('marked failed when Interborough restarts');
    await expect(question).toContainText(PLUGINS_COPY.disable.reassuranceWithRuns);
    await checkA11y('settings plugins disable question with runs in flight');
    await captureAtEveryWidth(page, 'disable-confirm-runs-in-flight');

    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    await expect(detail(page, 'demo').getByRole('switch', { name: 'Enabled' })).toBeChecked();
  });

  test('disabling a plugin still asks when the runs cannot be read, and says any that is going will fail', async ({
    page,
    pageErrors,
    checkA11y,
  }) => {
    // The read is one request for each state a run in flight is in: submitted, working and waiting.
    pageErrors.expect({
      pattern: loggedFailedResponse(500, /\/jsonrpc/),
      reason:
        'the test answers the read of the runs in flight with an error to draw the failed read',
      count: 3,
    });
    await answerRuns(page, { failing: true });
    await open(page, 'demo', 1280, E2E_BASE_URL);

    await detail(page, 'demo').getByRole('switch', { name: 'Enabled' }).click();

    const question = page.getByRole('dialog', { name: PLUGINS_COPY.disable.title('Demo') });
    await expect(question).toBeVisible();
    await expect(question.locator('[data-impact="inFlightRuns"]')).toContainText(
      'could not be checked',
    );
    await checkA11y('settings plugins disable question when the runs could not be read');
    await expect(question).toContainText(PLUGINS_COPY.disable.reassuranceRunsUnknown);
    await expect(question).not.toContainText('works as before');
    await expect(
      question.getByRole('button', { name: PLUGINS_COPY.disable.confirm }),
    ).toContainClass('button-variant-danger');
    await captureAtEveryWidth(page, 'disable-confirm-runs-unknown');
    await question.getByRole('button', { name: 'Cancel' }).click();
  });

  test('the switch waits while the runs of a plugin’s agents are read, and the question opens once they are', async ({
    page,
    checkA11y,
  }) => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await answerRuns(page, { hold: held });
    await open(page, 'demo', 1280, E2E_BASE_URL);

    const toggle = detail(page, 'demo').getByRole('switch', { name: 'Enabled' });
    await toggle.click();

    // The read is in flight: the switch is pending (busy, a spinner in its thumb), and no question is open yet.
    await expect(toggle).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await captureAtEveryWidth(page, 'disable-switch-reading-runs');
    release();
    await expect(
      page.getByRole('dialog', { name: PLUGINS_COPY.disable.title('Demo') }),
    ).toBeVisible();
    await expect(toggle).not.toHaveAttribute('aria-busy', 'true');
    await checkA11y('settings plugins disable question after the runs were read');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  });

  test('a plugin with more runs in flight than are named lists five and counts the rest', async ({
    page,
    checkA11y,
  }) => {
    await answerRuns(page, { working: 7 });
    await open(page, 'demo', 1280, E2E_BASE_URL);

    await detail(page, 'demo').getByRole('switch', { name: 'Enabled' }).click();

    const question = page.getByRole('dialog', { name: PLUGINS_COPY.disable.title('Demo') });
    const runs = question.locator('[data-impact="inFlightRuns"]');
    await expect(runs).toContainText('8 runs');
    await expect(runs).toContainText('3 more');
    await checkA11y('settings plugins disable question with more runs than are named');
    await captureAtEveryWidth(page, 'disable-confirm-runs-and-more');
    await question.getByRole('button', { name: 'Cancel' }).click();
  });

  test('plugin problems: after a startup with problems the page lists each plugin’s problems under its name, and the banner counts them', async ({
    page,
    checkA11y,
  }) => {
    // The sample world starts clean, so the host's answer is changed to the one the board draws, a
    // startup for which only Gemini waits for its key and one plugin is skipped for an invalid
    // setting: Guardrails stands in for Web search (decisions: "Plugins: the sample world uses real
    // plugins"), and the other plugins that wait for a key are taken as set.
    await page.route('**/host/plugins', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const snapshot = await response.json();
      for (const plugin of snapshot.plugins as {
        descriptor: { name: string };
        status: string;
        problems: unknown[];
      }[]) {
        if (['anthropic', 'openai', 'typesafe'].includes(plugin.descriptor.name)) {
          plugin.status = 'running';
          plugin.problems = [];
        }
        if (plugin.descriptor.name === 'guardrails') {
          plugin.status = 'skipped';
          plugin.problems = [
            {
              code: 'configuration-invalid',
              field: 'groundingThreshold',
              message: 'Grounding threshold must be a number from 0 to 1. You entered “high”.',
            },
          ];
        }
      }
      return route.fulfill({ response, json: snapshot });
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);

    const banner = page.getByTestId('plugins-startup-banner');
    await expect(banner).toContainText('2 plugins need attention after a startup with problems');
    await expect(banner).toContainText('Agents and workflows that use them show as unavailable.');
    await expect(banner.getByRole('link', { name: 'Open Plugins' })).toBeVisible();
    const list = page.getByTestId('plugins-attention');
    const gemini = list.locator('[data-plugin-problem="secret-missing"]');
    await expect(gemini).toHaveCount(1);
    await expect(gemini).toContainText('Gemini');
    await expect(gemini).toContainText('Needs setup');
    await expect(gemini).toContainText('A secret isn’t saved yet');
    await expect(gemini).toContainText('gemini-api-key isn’t saved, so Gemini models');
    await expect(gemini.getByRole('button', { name: 'Add the key' })).toBeVisible();
    const card = list.locator('[data-plugin-problem="configuration-invalid"]');
    await expect(card).toContainText('Guardrails');
    await expect(card).toContainText('Not loaded');
    await expect(card).toContainText('A setting is invalid');
    await expect(card).toContainText('Grounding threshold must be a number from 0 to 1.');
    await expect(card.getByRole('button', { name: 'Fix the setting' })).toBeVisible();
    await checkA11y('settings plugins problems');
    await captureAtEveryWidth(page, 'problems');
  });
});

test.describe('COR-2886 phone Plugins', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });
  test('shows its first rows under the pending restart notice, and discloses its detail', async ({
    page,
  }) => {
    await page.goto(`${E2E_SHOWCASE_URL}${ROUTE}`);
    await expect(row(page, 'inspectors')).toBeVisible();
    const notice = page.getByTestId('settings-restart-summary');
    // The disclosure is the `details` inside the notice; the notice also holds the two actions.
    const disclosure = notice.locator('details');
    const summary = notice.locator('summary');
    const revert = notice.getByRole('button', { name: 'Revert 1 change' });
    const restart = notice.getByRole('button', { name: 'Restart now' });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Plugins', exact: true }),
    ).toBeVisible();
    await expect(summary).toHaveText('1 change waits for a restart');
    await expect(summary).toBeInViewport({ ratio: 1 });
    // The notice keeps its two actions on one row under a one-line summary; the detail is closed.
    await expect(disclosure).not.toHaveAttribute('open');
    await expect(revert).toBeVisible();
    await expect(restart).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main tabs', exact: true })).toBeVisible();
    const measurement = await page.evaluate(() => {
      const rectangle = (element: Element) => {
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          height: box.height,
        };
      };
      const outlet = document.querySelector('.weft-shell-outlet')!;
      const outletTop = outlet.getBoundingClientRect().top;
      const bar = rectangle(document.querySelector('nav[aria-label="Main tabs"]')!);
      const notice = rectangle(document.querySelector('[data-testid="settings-restart-summary"]')!);
      const rows = Array.from(document.querySelectorAll('[data-plugin-row]'), (row) => ({
        ...rectangle(row),
        text: (row as HTMLElement).innerText.trim(),
      }));
      const fullyVisible = rows.filter(
        (row) =>
          row.text &&
          row.height > 0 &&
          row.top >= Math.max(0, outletTop) &&
          row.bottom <= bar.top &&
          row.left >= 0 &&
          row.right <= window.innerWidth,
      ).length;
      return {
        bar,
        notice,
        rows: rows.slice(0, 5),
        fullyVisible,
        horizontalOverflow: [document.documentElement, outlet].some(
          (element) => element.scrollWidth > element.clientWidth,
        ),
        scrollY: window.scrollY,
        outletScrollTop: outlet.scrollTop,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        coarsePointer: matchMedia('(pointer: coarse)').matches,
      };
    });
    console.log('COR-2886 ready Plugins', JSON.stringify(measurement));
    expect(measurement.viewport).toEqual({ width: 320, height: 640 });
    expect(measurement.coarsePointer).toBe(true);
    expect(measurement.scrollY).toBe(0);
    expect(measurement.outletScrollTop).toBe(0);
    expect(measurement.horizontalOverflow).toBe(false);
    // The list scrolls; no fixed number of rows has to fit above the tab bar (owner, 2026-12-02).
    expect(measurement.fullyVisible).toBeGreaterThanOrEqual(2);
    for (const row of measurement.rows.slice(0, 2)) {
      expect(row.height).toBeGreaterThanOrEqual(62.89);
    }
    await captureForDesignReview(page, {
      route: ROUTE,
      state: 'first-open at 320px',
      source: SOURCE,
    });

    await summary.tap();
    await expect(disclosure).toHaveAttribute('open');
    await expect(notice.getByText(/Running work picks up where it stopped/)).toBeVisible();
    await expect(revert).toBeVisible();
    await expect(revert).toBeEnabled();
    await expect(restart).toBeVisible();
    await expect(restart).toBeEnabled();
    const body = page.locator('body');
    const readScrollLock = () => body.evaluate((element) => element.style.overflow);
    const originalOverflow = await readScrollLock();
    expect(originalOverflow).not.toBe('hidden');
    await restart.tap();
    const confirmation = page.getByRole('dialog', { name: 'Restart Interborough now?' });
    await expect(confirmation).toBeVisible();
    await expect.poll(readScrollLock).toBe('hidden');
    await confirmation.getByRole('button', { name: 'Cancel' }).tap();
    await expect(confirmation).toBeHidden();
    // The title can disappear before the native close event releases the lock and returns focus.
    await expect.poll(readScrollLock).toBe(originalOverflow);
    await expect(restart).toBeFocused();
    await summary.focus();
    await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(disclosure).not.toHaveAttribute('open');
    await expect(page).toHaveURL((url) => !url.searchParams.has('plugin'));

    await row(page, 'inspectors').tap();
    await expect(page).toHaveURL(/plugin=inspectors/);
    await expect(detail(page, 'inspectors').getByRole('switch', { name: 'Enabled' })).toBeChecked();
  });
});

test.describe('Codex Setup', () => {
  test('shows the pinned installation, then reflects the connected credential without a restart', async ({
    page,
  }) => {
    let installedVersion: string | undefined;
    let billing: 'api-key' | 'plan-token' | undefined;
    let hasApiKey = false;
    const finishInstall = Promise.withResolvers<void>();
    const setup = () => ({
      available: true,
      release: '0.174.0',
      installedVersion,
      billing,
      hasApiKey,
      ...(billing === 'plan-token' ? { email: 'alex@example.test' } : {}),
    });
    await page.route('**/jsonrpc', async (route) => {
      const body = route.request().postDataJSON() as { id: unknown; method: string } | null;
      if (body?.method !== 'bureau.agents.list') return route.fallback();
      return route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            agents: [
              {
                name: 'assistant',
                displayName: 'Assistant',
                description: null,
                definitionRevision: 1,
                kind: 'file',
                a2a: false,
                media: null,
                tools: ['codex:delegate'],
              },
            ],
          },
        },
      });
    });
    await page.route('**/host/codex', (route) => route.fulfill({ json: setup() }));
    await page.route('**/host/plugins', async (route) => {
      const response = await route.fetch();
      const snapshot = (await response.json()) as {
        plugins: { descriptor: { name: string }; status: string }[];
      };
      const status =
        installedVersion === '0.174.0' && billing !== undefined ? 'running' : 'needs-setup';
      await route.fulfill({
        response,
        json: {
          ...snapshot,
          plugins: snapshot.plugins.map((plugin) =>
            plugin.descriptor.name === 'codex' ? { ...plugin, status } : plugin,
          ),
        },
      });
    });
    await page.route('**/host/codex/install', async (route) => {
      await finishInstall.promise;
      installedVersion = '0.174.0';
      billing = 'plan-token';
      return route.fulfill({ json: setup() });
    });

    await open(page, 'codex', 1280, E2E_BASE_URL);
    const pane = detail(page, 'codex');
    await expect(pane.getByText('Needs setup', { exact: true })).toBeVisible();
    await expect(pane.getByText('Part of Interborough, loaded at startup')).toBeVisible();
    await expect(pane.getByText('Codex 0.174.0 isn’t installed on this computer.')).toBeVisible();
    await expect(row(page, 'codex')).toHaveAttribute('aria-current', 'true');
    await expect(row(page, 'codex')).toBeInViewport({ ratio: 0.99 });
    const settingsLink = pane.getByRole('link', { name: 'Open model settings' });
    const installButton = pane.getByRole('button', { name: 'Install Codex' });
    const credentialNote = pane.getByText('Sign in with ChatGPT or save an OpenAI API key.');
    const desktop = await readBoxes(page, { action: settingsLink, note: credentialNote });
    expect(desktop.action.x).toBeGreaterThan(desktop.note.x);
    expect(desktop.action.y).toBeLessThan(desktop.note.y + desktop.note.height);
    for (const width of [320, 375, 639]) {
      await resizeAndSettle(page, { width, height: 900 });
      const phone = await readBoxes(page, {
        action: settingsLink,
        install: installButton,
        note: credentialNote,
      });
      expect(phone.action.y).toBeGreaterThanOrEqual(phone.note.y + phone.note.height);
      expect(phone.action.x).toBeCloseTo(phone.note.x);
      expect(phone.action.height).toBeGreaterThanOrEqual(44);
      expect(phone.install.height).toBeGreaterThanOrEqual(44);
    }
    await expect(settingsLink).toHaveAttribute('data-cinder-hit-target', '44');
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expect(row(page, 'codex')).toBeInViewport({ ratio: 0.99 });
    await captureAtEveryWidth(page, 'codex-needs-setup');

    installedVersion = '0.173.0';
    await page.reload();
    await expect(pane.getByText('Wrong version', { exact: true })).toBeVisible();
    await captureAtEveryWidth(page, 'codex-wrong-version');
    await pane.getByRole('button', { name: 'Install Codex' }).click();
    try {
      const installing = pane.getByRole('button', { name: 'Installing…' });
      await expect(installing).toBeDisabled();
      await resizeAndSettle(page, { width: 375, height: 900 });
      await expect(installing).toBeDisabled();
      await captureAtEveryWidth(page, 'codex-installing', ROUTE, [1280, 768, 375], async () => {
        await expect(installing).toBeDisabled();
      });
    } finally {
      finishInstall.resolve();
    }
    await expect(pane.getByText('Needs setup', { exact: true })).toHaveCount(0);
    await expect(pane.getByText('Installed', { exact: true })).toBeVisible();
    await expect(pane.getByText('Set', { exact: true })).toBeVisible();
    await expect(pane.getByText(/Runs on your ChatGPT plan, alex@example.test/)).toBeVisible();
    await expect(pane.getByText('Assistant uses Codex.')).toBeVisible();
    await captureAtEveryWidth(page, 'codex-ready-with-plan');

    hasApiKey = true;
    await page.reload();
    await expect(
      pane.getByText('The saved API key is used only if you sign out.', { exact: false }),
    ).toBeVisible();
    await captureAtEveryWidth(page, 'codex-ready');

    billing = 'api-key';
    await page.reload();
    await expect(pane.getByText('Runs on your OpenAI API key.')).toBeVisible();
    await captureAtEveryWidth(page, 'codex-ready-with-key');
  });

  test('shows the deployment restriction and disables the Codex switch', async ({ page }) => {
    await page.route('**/host/codex', (route) =>
      route.fulfill({ json: { available: false, release: '0.174.0' } }),
    );
    await open(page, 'codex', 1280, E2E_BASE_URL);
    const pane = detail(page, 'codex');
    await expect(pane.getByText('Unavailable', { exact: true })).toBeVisible();
    await expect(pane.getByRole('switch')).toBeDisabled();
    await expect(pane.getByRole('heading', { name: 'Setup' })).toHaveCount(0);
    await expect(pane.getByText(/Codex runs only where Interborough runs/)).toBeVisible();
    await captureAtEveryWidth(page, 'codex-unavailable');
  });
});
