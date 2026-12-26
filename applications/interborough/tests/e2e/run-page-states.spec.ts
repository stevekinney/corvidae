/**
 * The run page (`/runs/:run`) on the sample world (`fixtures/sample-world-seed.ts`, the showcase
 * host) at the browser's sample clock, Monday, Nov 2, 10:46 AM Central time (COR-2424, design rows
 * 54a to 55m and 06d): the runs the sample world holds in each state, captured for the design review
 * on a desktop and a phone. The failed Release notes run says where it failed ("at step 2 of 4"),
 * shows its failure on the step that failed and the version it ran as older than the current one;
 * the refund run waits on the person; a goal's canceled attempt has no Run again, because the goal
 * owns rerunning; and a finished chat run holds Run again, since no provider is connected, with a link
 * to connect one beneath it.
 *
 * The runs the design names by identifier (`run-8f3c2a` and the others) are the sample world's own
 * runs, whose identifiers the Bureau assigns; they are read from the host
 * (`readSampleWorldRecords`). A state the sample world does not hold, a live run and a run waiting
 * on a signal, is covered where the page is built from a table (`run-detail-engine.test.ts`).
 */
import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import type { Locator, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { logLine } from '~/src/routes/workflows/runs/run-log-cases.test-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { asStep, tellFailedRun, type FileStep, type ToldRun } from './failed-run-support.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { openHowItRan, openTab } from './workflow-support.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'run-page-states.spec.ts';

/**
 * A design-review capture holds every width below. The nightly suite holds the run page at 1280
 * pixels, and keeps one phone width only where a test asserts what only a phone has (touch, the
 * stacked Run Again setup, the phone failure disclosure): layout at every width is
 * `responsive.spec.ts`'s job, and here the other widths only feed the capture.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;
const NIGHTLY_WIDTH = 1280;
const NIGHTLY_PHONE_WIDTH = 320;

/** Every width of `widths` while a design review captures, and otherwise only `nightly`. */
function widthsFor<Width extends number>(
  widths: readonly Width[],
  nightly: readonly Width[],
): readonly Width[] {
  return CAPTURING ? widths : nightly;
}

const WIDTHS = widthsFor([1280, 375], [NIGHTLY_WIDTH]);
const RUN_AGAIN_DESKTOP_WIDTHS = widthsFor([1280, 1920], [NIGHTLY_WIDTH]);
const RUN_AGAIN_PHONE_WIDTHS = widthsFor([320, 375], [NIGHTLY_PHONE_WIDTH]);
const PHONE_FAILURE_DISCLOSURE_WIDTHS = widthsFor([320, 375], [NIGHTLY_PHONE_WIDTH]);
const STEP_INSPECTOR_WIDTHS = widthsFor(
  [1280, 1920, 768, 375, 320],
  [NIGHTLY_WIDTH, NIGHTLY_PHONE_WIDTH],
);
const RETRIED_STEPS_WIDTHS = widthsFor([1280, 768, 375], [NIGHTLY_WIDTH]);
const SINCE_HELP =
  'Only include changes merged after this date. Leave empty to start from the last release.';
/** The engine's message and stack sit under the failure card, never inside it. */
const errorDetails = (page: Page): Locator =>
  page
    .locator('[data-section="what-happened"]')
    .locator('summary')
    .filter({ hasText: /^\s*Error details\s*$/ });

/** Opens `path` at `width` and waits until the run's header says its status. */
async function openRun(page: Page, path: string, width: number): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  await expect(page.locator('[data-run-header] [data-status-word]')).toBeVisible();
}

/** Start the frame at the named section, for content as tall as the screen. */
async function revealAtTop(target: Locator): Promise<void> {
  await target.evaluate((element) => {
    element.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await expect(target).toBeInViewport();
}

/** Keep the named content in the frame after each capture viewport change. */
async function reveal(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport();
}

test('/runs/:run desktop content width keeps the failed alert and Details together', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, 1920);
  const layout = page.locator('.ib-run__layout');
  await expect(page.locator('.ib-run[data-failed-run] > .ib-run__layout')).toHaveCount(1);
  const alert = page.getByTestId('run-step-failure');
  const rail = page.getByRole('complementary', { name: 'Details' });
  await expect(alert.locator('[data-explanation="summary"]')).toBeVisible();
  const { layoutBox, alertBox, railBox, headerBox } = await readBoxes(page, {
    layoutBox: layout,
    alertBox: alert,
    railBox: rail,
    headerBox: page.locator('[data-run-header]'),
  });
  expect(layoutBox.width).toBeLessThanOrEqual(1152);
  expect(alertBox.x + alertBox.width).toBeLessThanOrEqual(railBox.x);
  expect(railBox.width).toBeCloseTo(320, 0);
  expect(railBox.x + railBox.width).toBeLessThanOrEqual(layoutBox.x + layoutBox.width + 1);
  expect(Math.abs(headerBox.width - layoutBox.width)).toBeLessThanOrEqual(1);
  expect(headerBox.x + headerBox.width).toBeLessThanOrEqual(layoutBox.x + layoutBox.width + 1);
  // The rail is too narrow for the schedule and its cadence on one line: the cadence wraps to the
  // line's own edge, never indented by the space that sets it apart.
  const origin = rail.locator('[data-origin="schedule"]');
  const { kindBox, cadenceBox } = await readBoxes(page, {
    kindBox: origin.locator('.ib-run-origin__kind'),
    cadenceBox: origin.locator('.ib-run-origin__fact'),
  });
  expect(cadenceBox.y).toBeGreaterThanOrEqual(kindBox.y + kindBox.height - 1);
  expect(Math.abs(cadenceBox.x - kindBox.x)).toBeLessThanOrEqual(1);
  const disclosure = errorDetails(page);
  await disclosure.click();
  await expect(page.locator('[data-explanation="stack"]')).toBeVisible();
});

test('/runs/:run desktop content width preserves completed runs', async ({ page }) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await openRun(page, `/runs/${encodeURIComponent(world.runs.done)}`, 1920);
  const layout = page.locator('.ib-run:not([data-failed-run]) > .ib-run__layout');
  const main = layout.locator('.ib-run__main');
  const rail = page.getByRole('complementary', { name: 'Details' });
  await expect(layout).toHaveCount(1);
  const { layoutBox, mainBox, railBox } = await readBoxes(page, {
    layoutBox: layout,
    mainBox: main,
    railBox: rail,
  });
  expect(layoutBox.width).toBeLessThanOrEqual(1152);
  expect(mainBox.x + mainBox.width).toBeLessThanOrEqual(railBox.x);
  expect(railBox.width).toBeCloseTo(320, 0);
});

test('COR-2880 /runs/:run and /workflows/:workflow/runs/:run contain their phone actions', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const run = encodeURIComponent(world.runs.failed);
  const workflow = encodeURIComponent(world.workflows.releaseNotes);
  for (const path of [`/runs/${run}`, `/workflows/${workflow}/runs/${run}`]) {
    await openRun(page, path, 375);
    await expect(page.locator('.ib-run__layout')).toBeVisible();
    const header = page.locator('[data-run-header]');
    await expect(header.getByRole('link', { name: 'Run again' })).toBeVisible();
    const geometry = await header.evaluate((element) => {
      const outlet = element.closest('.weft-shell-outlet')!;
      const { left, right } = outlet.getBoundingClientRect();
      const actions = Array.from(element.querySelectorAll('a, button'))
        .filter((action) => action.getClientRects().length > 0)
        .map((action) => {
          const box = action.getBoundingClientRect();
          return { left: box.left, right: box.right };
        });
      return {
        outlet: { left, right, width: outlet.clientWidth, scrollWidth: outlet.scrollWidth },
        page: {
          width: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        },
        actions,
      };
    });
    process.stdout.write(`COR-2880 ${path} at 375px ${JSON.stringify(geometry)}\n`);
    expect(geometry.page.scrollWidth).toBeLessThanOrEqual(geometry.page.width);
    expect(geometry.outlet.scrollWidth).toBeLessThanOrEqual(geometry.outlet.width);
    for (const action of geometry.actions) {
      expect(action.left).toBeGreaterThanOrEqual(geometry.outlet.left - 1);
      expect(action.right).toBeLessThanOrEqual(geometry.outlet.right + 1);
    }
  }
});

for (const width of WIDTHS) {
  test(`/runs/:run COR-2762 Run again destination at ${String(width)} pixels`, async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
    const again = page.locator('[data-run-header]').getByRole('link', { name: 'Run again' });
    await expect(again).toHaveAttribute('href', /\/workflows\/.*\/run/);
    await again.click();
    await expect(page).toHaveURL(/\/workflows\/.*\/run/);
    await expect(page.getByRole('heading', { level: 1, name: 'Run Release notes' })).toBeVisible();
    await expect(page.getByLabel(/^Branch/)).toBeVisible();
    await expect(page.getByLabel(/^Since/)).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 run again destination',
      source: SOURCE,
      ready: async () => {
        await expect(
          page.getByRole('heading', { level: 1, name: 'Run Release notes' }),
        ).toBeVisible();
        await expect(page.getByLabel(/^Branch/)).toBeVisible();
        await expect(page.getByLabel(/^Since/)).toBeVisible();
        await reveal(page.getByLabel(/^Branch/));
      },
    });
  });

  test(`/runs/:run COR-2762 failed run open controls at ${String(width)} pixels`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
    const alert = page.getByTestId('run-step-failure');
    const header = page.locator('[data-run-header]');
    await expect(alert.locator('[data-explanation="summary"]')).toBeVisible();
    // One mark, in the heading: no icon column narrows the answer.
    await expect(alert.locator('.cinder-alert__icon')).toHaveCount(0);
    await expect(alert.locator('.ib-run-failure__heading svg')).toHaveCount(1);
    await expect(header.getByRole('button', { name: 'Retry from this step' })).toHaveCount(1);
    await expect(header.getByRole('link', { name: 'Run again' })).toHaveCount(1);
    await expect(header.locator('[data-run-beside]')).toContainText('Retry from this step runs on');
    await expect(header.locator('[data-run-beside]')).toContainText('Run again runs on');
    await expect(alert.getByRole('button', { name: /Retry from step/ })).toHaveCount(0);
    await expect(alert.getByRole('link', { name: 'Run again' })).toHaveCount(0);
    const details = errorDetails(page);
    await details.focus();
    await details.press('Enter');
    await expect(details.locator('..')).toHaveJSProperty('open', true);
    await expect(page.locator('[data-explanation="stack"]')).toBeVisible();
    await expect(page.locator('[data-explanation="stack"]')).not.toContainText('/Users/');
    await expect(page.locator('[data-explanation="stack"]')).not.toContainText('file:///');
    expect(await alert.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 open error details',
      source: SOURCE,
      ready: async () => {
        await expect(details.locator('..')).toHaveJSProperty('open', true);
        await reveal(page.locator('[data-explanation="stack"]'));
      },
    });
    await details.click();
    await expect(page.locator('[data-explanation="stack"]')).not.toBeVisible();

    const payload = page.locator('[data-section="input-output"]');
    await expect(payload).toContainText('No output. The run failed');
    await expect(payload).toContainText('Branch');
    const fields = payload.getByRole('radio', { name: 'Fields' }).first();
    await expect(fields).toHaveAttribute('aria-checked', 'true');
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 input output fields',
      source: SOURCE,
      ready: async () => {
        await expect(fields).toHaveAttribute('aria-checked', 'true');
        await reveal(fields);
        await expect(payload).toContainText(/branch/i);
      },
    });
    await fields.focus();
    await fields.press('ArrowRight');
    await expect(payload.getByRole('radio', { name: 'JSON' }).first()).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 input output JSON',
      source: SOURCE,
      ready: async () => {
        const json = payload.getByRole('radio', { name: 'JSON' }).first();
        await expect(json).toHaveAttribute('aria-checked', 'true');
        const input = payload.getByRole('treeitem', { name: /^input: object,/ });
        await expect(input).toBeVisible();
        if ((await input.getAttribute('aria-expanded')) !== 'true') {
          await input.getByRole('button', { name: /^input: object,/ }).click();
        }
        await expect(input).toHaveAttribute('aria-expanded', 'true');
        await reveal(input.getByRole('treeitem', { name: /^branch:/i }));
      },
    });

    const rail = page.getByRole('complementary', { name: 'Details' });
    const addTag = rail.getByRole('button', { name: 'Add a tag' });
    await addTag.click();
    const tagInput = rail.getByRole('textbox', { name: 'Tags' });
    await tagInput.focus();
    await expect(tagInput).toBeFocused();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 add tag focused',
      source: SOURCE,
      ready: async () => {
        await reveal(tagInput);
        await tagInput.focus();
        await expect(tagInput).toBeFocused();
      },
    });
    await tagInput.press('Escape');
    await expect(addTag).toBeFocused();

    const how = await openHowItRan(page);
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 how it ran',
      source: SOURCE,
      ready: async () => {
        await expect(
          how
            .locator('summary')
            .filter({ hasText: /^\s*How it ran/ })
            .first()
            .locator('..'),
        ).toHaveJSProperty('open', true);
        await reveal(how.locator('[data-step-row]').first());
      },
    });
    await how.locator('[data-step-row]').first().click();
    await expect(how.locator('article[data-step]')).toBeVisible();
    const openedStep = how.locator('article[data-step]');
    await expect(openedStep.getByRole('region', { name: 'Result', exact: true })).toBeVisible();
    await expect(openedStep.getByRole('region', { name: 'Prompt', exact: true })).toBeVisible();
    await expect(openedStep).not.toContainText(world.runs.failed);
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 selected step',
      source: SOURCE,
      ready: () => reveal(how.locator('article[data-step]')),
    });
    await rail
      .locator('[data-section="logs"]')
      .locator('summary')
      .filter({ hasText: /^\s*Logs/ })
      .click();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 logs open',
      source: SOURCE,
      ready: async () => {
        const logs = rail.locator('[data-section="logs"]');
        await expect(
          logs
            .locator('summary')
            .filter({ hasText: /^\s*Logs/ })
            .locator('..'),
        ).toHaveJSProperty('open', true);
        await reveal(logs);
      },
    });
    const more = header.getByRole('button', { name: 'More actions' });
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Copy run ID' })).toBeVisible();
    // The menu paints before its button reports it, and `ready` below presses a button that reads closed.
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'COR-2762 more actions open',
      source: SOURCE,
      ready: async () => {
        if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
        await reveal(page.getByRole('menu'));
      },
    });
  });
}

test.describe('/workflows/:workflow/run — Run Again keeps Start run by the final field', () => {
  for (const width of RUN_AGAIN_DESKTOP_WIDTHS) {
    test(`at ${String(width)} pixels`, async ({ page }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
      await page.getByRole('link', { name: 'Run again' }).click();
      const setup = page.locator('[data-page="run-setup"]');
      const start = setup.getByRole('button', { name: 'Start run' });
      await expect(start).toBeEnabled();

      await expect(
        setup.getByRole('group', { name: WORKFLOW_COPY.runSetup.whenLabel }),
      ).toBeVisible();
      const { startBox, fieldsBox } = await readBoxes(page, {
        startBox: start,
        fieldsBox: setup.getByTestId('run-setup-fields'),
      });
      const space = await setup.evaluate((element) => {
        const ruler = document.createElement('span');
        ruler.style.position = 'absolute';
        ruler.style.inlineSize = 'var(--cinder-space-6)';
        element.append(ruler);
        const pixels = ruler.getBoundingClientRect().width;
        ruler.remove();
        return pixels;
      });
      const gap = startBox.y - (fieldsBox.y + fieldsBox.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(space * 4);
      expect(startBox.x + startBox.width).toBeCloseTo(fieldsBox.x + fieldsBox.width, 0);

      if (width === 1280) {
        await captureForDesignReview(page, {
          route: '/workflows/:workflow/run',
          state: 'COR-2812 Run Again setup action',
          source: SOURCE,
          ready: async () => {
            await expect(start).toBeEnabled();
            await reveal(start);
          },
        });
      }
    });
  }

  for (const width of RUN_AGAIN_PHONE_WIDTHS) {
    test(`keeps Since help above a reachable Start run at ${String(width)} pixels`, async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
      await page.getByRole('link', { name: 'Run again' }).click();
      const setup = page.locator('[data-page="run-setup"]');
      const since = setup.getByLabel(/^Since/);
      const help = setup.getByText(SINCE_HELP, { exact: true });
      const start = setup.getByRole('button', { name: 'Start run' });
      await expect(since).toHaveValue('');
      await expect(setup.getByRole('radio', { name: 'Now' })).toBeChecked();
      await expect(setup.getByRole('radio', { name: 'On a schedule' })).toBeVisible();
      await since.press('Enter');
      await expect(page).toHaveURL(/\/workflows\/.*\/run/);
      await expect(start).toBeEnabled();
      await expect(help).toBeVisible();
      await help.scrollIntoViewIfNeeded();
      await expect(help).toBeInViewport();
      await start.scrollIntoViewIfNeeded();
      await expect(start).toBeInViewport();
      const positions = await setup.evaluate((element, helpText) => {
        const help = [...element.querySelectorAll<HTMLElement>('*')].find(
          (candidate) => candidate.textContent?.trim() === helpText,
        );
        const start = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent?.trim() === 'Start run',
        );
        if (help === undefined || start === undefined)
          throw new Error('The Run Again setup did not render its Since help and Start run.');
        return {
          helpBottom: help.getBoundingClientRect().bottom,
          startTop: start.getBoundingClientRect().top,
        };
      }, SINCE_HELP);
      expect(positions.helpBottom).toBeLessThanOrEqual(positions.startTop);
    });
  }
});

for (const width of PHONE_FAILURE_DISCLOSURE_WIDTHS) {
  test(`/runs/:run phone failure disclosure keeps frame names and line numbers intact at ${width}px`, async ({
    page,
  }) => {
    type FailureDataRead = {
      readonly method?: string;
      readonly params?: { readonly runId?: string; readonly workflowId?: string };
    };
    const failureDataReads: string[] = [];
    page.on('request', (request) => {
      if (!request.url().endsWith('/jsonrpc')) return;
      const call = request.postDataJSON() as FailureDataRead | null;
      const failureId = world.runs.failed;
      const selectedRun =
        call?.params?.runId === failureId || call?.params?.workflowId === failureId;
      if (!selectedRun || call.method === undefined) return;
      failureDataReads.push(`${call.method}(${call.params?.runId ?? call.params?.workflowId})`);
    });
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
    const alert = page.getByTestId('run-step-failure');
    const details = errorDetails(page);
    await expect(alert.locator('[data-explanation="summary"]')).toBeVisible();
    await expect
      .poll(() => failureDataReads)
      .toEqual(
        expect.arrayContaining([
          `bureau.tasks.explain(${world.runs.failed})`,
          `weft.workflows.get(${world.runs.failed})`,
        ]),
      );
    const readsBeforeDisclosure = [...failureDataReads];

    await details.focus();
    await details.press('Enter');
    await expect(details).toBeFocused();
    await expect(details.locator('..')).toHaveJSProperty('open', true);

    const stack = page.locator('[data-explanation="stack"]');
    await expect(stack).toBeVisible();
    // The details are flat on the page, not a box of their own.
    await expect(stack).toHaveCSS('border-top-width', '0px');
    const stackText = await stack.textContent();
    expect(stackText).toContain('GitHub didn’t answer');
    await expect(alert).not.toContainText('workflow-agent-step.ts');
    expect(stackText).not.toContain('/Users/');
    expect(stackText).not.toContain('file:///');
    const location = stack.getByTestId('stack-location').filter({
      hasText: 'workflow-agent-step.ts:56:23',
    });
    await expect(location).toHaveText('workflow-agent-step.ts:56:23');
    const geometry = await location.evaluate((element) => {
      const stack = element.closest('[data-explanation="stack"]');
      if (stack === null) throw new Error('Missing the error details.');
      const locationRect = element.getBoundingClientRect();
      const stackRect = stack.getBoundingClientRect();
      return {
        lineTops: [...new Set([...element.getClientRects()].map((rect) => rect.top))],
        pageOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        stackOverflows: stack.scrollWidth > stack.clientWidth,
        locationIsInitiallyVisible:
          locationRect.left >= stackRect.left && locationRect.right <= stackRect.right,
      };
    });
    expect(geometry.lineTops).toHaveLength(1);
    expect(geometry.pageOverflows).toBe(false);
    // Nothing is cut off at the block's edge: a run with no space in it wraps inside itself.
    expect(geometry.stackOverflows).toBe(false);
    expect(geometry.locationIsInitiallyVisible).toBe(true);
    expect(
      failureDataReads,
      'opening error details must not read the selected failed run again',
    ).toEqual(readsBeforeDisclosure);

    // Captured before the keyboard scroll below: the block is shot at its own start, never at the
    // offset a smooth keyboard scroll has reached when the reset to zero lands (COR-2952).
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'phone failure disclosure keeps frame names and line numbers intact',
      source: SOURCE,
      ready: async () => {
        await expect(details.locator('..')).toHaveJSProperty('open', true);
        await reveal(stack);
      },
    });

    await details.press('Enter');
    await expect(details).toBeFocused();
    await expect(details.locator('..')).toHaveJSProperty('open', false);
  });
}

const FAILED_STEP_VIEWS = [
  ['Input', 'Fields'],
  ['Input', 'JSON'],
  ['Error', 'Fields'],
  ['Error', 'JSON'],
] as const;

/** The sample world's failed Release notes run, and its workflow. */
const failedRunOf = (world: Awaited<ReturnType<typeof readSampleWorldRecords>>) => ({
  run: world.runs.failed,
  workflow: world.workflows.releaseNotes,
});

/** `entries` with the failed step tried `tries` times, a minute's pause after each but the last. */
function triedAgain(
  entries: readonly WorkflowTimelineEntry[],
  tries: number,
): WorkflowTimelineEntry[] {
  const at = entries.findIndex((entry) => entry.status === 'failed');
  const failed = entries[at];
  if (failed?.stepIndex === undefined) throw new Error('The seeded run has no failed step.');
  const { step, stepIndex, timestamp } = failed;
  const again = Array.from({ length: tries }, (_, number): WorkflowTimelineEntry[] => {
    const offset = number * 2;
    const starts = timestamp + number * 90_000;
    const attempt = {
      ...failed,
      step: step + offset,
      stepIndex: stepIndex + offset,
      timestamp: starts,
      duration: 30_000,
    };
    if (number === tries - 1) return [attempt];
    return [
      attempt,
      {
        step: step + offset + 1,
        stepIndex: stepIndex + offset + 1,
        operationType: 'sleep',
        operationLabel: 'sleep',
        inputSummary: '60000',
        timestamp: starts + 30_000,
        duration: 60_000,
        status: 'completed',
      },
    ];
  });
  return [...entries.slice(0, at), ...again.flat()];
}

/** `entries` with the failed step's third try working, after waits of 10 and 40 seconds, and the step after it failing. */
function workedAtLast(
  entries: readonly WorkflowTimelineEntry[],
  steps: readonly FileStep[],
): WorkflowTimelineEntry[] {
  const failed = entries.find((entry) => entry.status === 'failed');
  const [done] = entries;
  if (failed?.stepIndex === undefined || failed.documentStep === undefined || done === undefined)
    throw new Error('The seeded run has no failed step.');
  const { step, stepIndex, timestamp, documentStep } = failed;
  const at = (offset: number, seconds: number, duration: number) => ({
    step: step + offset,
    stepIndex: stepIndex + offset,
    timestamp: timestamp + seconds * 1000,
    duration: duration * 1000,
  });
  const pause = {
    operationType: 'sleep',
    operationLabel: 'sleep',
    inputSummary: '10000',
    status: 'completed',
  } as const;
  return [
    ...entries.slice(0, entries.indexOf(failed)),
    { ...failed, ...at(0, 0, 30) },
    { ...pause, ...at(1, 30, 10) },
    { ...failed, ...at(2, 40, 30) },
    { ...pause, ...at(3, 70, 40) },
    { ...asStep(done, documentStep, steps), ...at(4, 110, 30) },
    { ...asStep(failed, documentStep + 1, steps), ...at(5, 140, 20) },
  ];
}

/** What the long run reads the changes to, one step each. */
const CHANGED_PARTS = [
  'the checkout page',
  'the cart',
  'the product pages',
  'the search results',
  'the order emails',
  'the refund form',
  'the account page',
  'the sign-in page',
  'the shipping rates',
  'the tax tables',
  'the invoices',
  'the reports',
  'the stock counts',
  'the supplier feeds',
  'the coupons',
  'the gift cards',
  'the reviews',
  'the help pages',
  'the phone app',
  'the public API',
  'the import tools',
  'the staging setup',
];

/**
 * A run of twenty-two steps that failed at the twentieth: too many for the list to show at once. A
 * run stops where it fails, so its last two steps never ran.
 */
function atStepTwenty(
  entries: readonly WorkflowTimelineEntry[],
  seeded: readonly FileStep[],
): ToldRun {
  const failed = entries.find((entry) => entry.status === 'failed');
  const [done] = entries;
  if (failed === undefined || done === undefined) throw new Error('The seeded run has no steps.');
  const steps = CHANGED_PARTS.map((part) => ({
    title: `Read the changes to ${part}`,
    kind: 'activity',
    handler: 'agent',
    input: { agent: 'assistant', message: `List what changed in ${part}.` },
  }));
  return {
    steps,
    entries: Array.from({ length: 20 }, (_, at): WorkflowTimelineEntry => ({
      ...asStep(at === 19 ? failed : done, at, seeded, steps),
      step: at + 1,
      stepIndex: at,
      timestamp: done.timestamp + at * 60_000,
      duration: 30_000,
    })),
  };
}

/** Every part of the page blames the same step, after the same tries: the header, the banner and the list. */
async function expectOneFailure(
  page: Page,
  { at, of, title, tries }: { at: number; of: number; title: string; tries: number },
): Promise<void> {
  await expect(page.locator('[data-run-header]')).toContainText(
    new RegExp(`Failed\\s+at step ${String(at)} of ${String(of)}`),
  );
  const banner = page.getByTestId('run-step-failure');
  await expect(banner).toContainText(
    `Step ${String(at)}, ${title}, failed${tries === 1 ? '' : ` after ${String(tries)} tries`}`,
  );
  await expect(banner.locator('[data-explanation="summary"]')).toHaveText(
    `The step “${title}” failed because GitHub returned HTTP 503.`,
  );
  await expect(banner.locator('[data-explanation="root"] dl')).toContainText(
    new RegExp(`Tries\\s*${String(tries)}(?!\\d)`),
  );
}

/** The open step is whole in its list, and no part of a row's words is cut off at the list's top. */
async function expectWholeRows(page: Page, steps: Locator, open: Locator): Promise<void> {
  const list = steps.locator('.cinder-list-detail__rows');
  await expect(async () => {
    const boxes = await readBoxes(page, { list, open });
    expect(boxes.open.y).toBeGreaterThanOrEqual(boxes.list.y);
    expect(boxes.open.y + boxes.open.height).toBeLessThanOrEqual(
      boxes.list.y + boxes.list.height + 1,
    );
    const cut = await list.evaluate((element) => {
      const { top } = element.getBoundingClientRect();
      return [...element.querySelectorAll('.ib-step-row__name, .ib-step-row__time')].filter(
        (words) => {
          const box = words.getBoundingClientRect();
          return box.top < top && box.bottom > top;
        },
      ).length;
    });
    expect(cut).toBe(0);
  }).toPass();
}

async function tapDisclosureEdge(page: Page, disclosure: Locator): Promise<void> {
  // In the middle of the screen, so the edge below the button's words is on screen too.
  await disclosure.evaluate((button) => {
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
  });
  const point = await disclosure.evaluate((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2 + 21;
    return { x, y, owned: button.contains(document.elementFromPoint(x, y)) };
  });
  expect(point.owned).toBe(true);
  await page.touchscreen.tap(point.x, point.y);
}

for (const width of STEP_INSPECTOR_WIDTHS) {
  const phone = width < 400;
  test.describe(`/runs/:run step inspector at ${width}px`, () => {
    test.use({ hasTouch: phone });
    test(`a failed step leads with its error, and keeps its raw payloads readable at ${width}px`, async ({
      page,
      request,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      const runId = encodeURIComponent(world.runs.failed);
      const workflowPath = `/v1/workflows/${runId}`;
      const timeline = await request.get(`${E2E_SHOWCASE_URL}${workflowPath}/timeline`);
      expect(timeline.ok()).toBe(true);
      const entries = (await timeline.json()) as WorkflowTimelineEntry[];
      const failed = entries.find((entry) => entry.status === 'failed');
      if (failed?.stepIndex === undefined) throw new Error('The failed step has no log index');
      const stepIndex = failed.stepIndex;
      const message = 'Finished reading the merged pull requests';
      type WorkflowCall = {
        readonly id?: string | number;
        readonly method?: string;
        readonly params?: { readonly workflowId?: string };
      };
      const calls: string[] = [];
      await page.route('**/jsonrpc', async (route) => {
        const call = route.request().postDataJSON() as WorkflowCall | null;
        if (call?.params?.workflowId !== world.runs.failed || call.method === undefined) {
          await route.fallback();
          return;
        }
        calls.push(call.method);
        if (call.method !== 'weft.workflows.logs.list') {
          await route.fallback();
          return;
        }
        await route.fulfill({
          json: {
            jsonrpc: '2.0',
            id: call.id,
            // Logged half a second into the step, so its clock agrees with the run's.
            result: {
              lines: [{ ...logLine(0, stepIndex, message), timestamp: failed.timestamp + 500 }],
              dropped: 0,
            },
          },
        });
      });

      await openRun(page, `/runs/${runId}`, width);
      await resizeAndSettle(page, {
        width,
        height: width < 400 ? (width === 320 ? 640 : 812) : 900,
      });
      const how = await openHowItRan(page);
      const steps = how.getByTestId('run-steps');
      await steps.locator(`[data-step-row="${failed.step}"]`).click();
      const detail = steps.locator(`article[data-step="${failed.step}"]`);
      const why = detail.getByRole('region', { name: 'Error', exact: true });
      const prompt = detail.getByRole('region', { name: 'Prompt', exact: true });
      const raw = detail.locator('summary').filter({ hasText: /^\s*Raw payloads\s*$/ });
      // One switch for both raw payloads.
      const rawView = (view: 'Fields' | 'JSON') =>
        detail
          .getByRole('radiogroup', { name: 'Show raw payloads as' })
          .getByRole('radio', { name: view, exact: true });
      const input = detail.getByRole('group', { name: 'Input', exact: true });
      const error = detail.getByRole('group', { name: 'Error', exact: true });
      const log = detail.getByRole('list', { name: 'Log lines' });
      const logs = detail.locator('summary').filter({ hasText: /^\s*Logs\s*$/ });
      await expect(log).toContainText(message);
      const loadedReads = calls.length;
      expect(calls).toContain('weft.workflows.timeline.get');
      expect(calls).toContain('weft.workflows.logs.list');

      // Why it failed comes first, in words, and what was asked comes under it on the same edge.
      await expect(why.locator('p')).toHaveText('GitHub didn’t answer (HTTP 503)');
      const told = await readBoxes(page, { why, prompt });
      expect(Math.abs(told.why.x - told.prompt.x)).toBeLessThanOrEqual(1);
      expect(told.prompt.y).toBeGreaterThanOrEqual(told.why.y + told.why.height);
      await expect(input).toHaveCount(0);
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'selected failed step',
        source: SOURCE,
        ready: () => reveal(detail),
      });

      await raw.click();
      await expect(input).toBeVisible();
      const boxes = await readBoxes(page, { prompt, input, error });
      for (const payload of [boxes.input, boxes.error]) {
        expect(Math.abs(payload.x - boxes.prompt.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(payload.width - boxes.prompt.width)).toBeLessThanOrEqual(1);
      }

      if (phone) {
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
        await rawView('Fields').click();
        const showAll = error.getByRole('button', { name: 'Show all', exact: true });
        await tapDisclosureEdge(page, showAll);
        const showLess = error.getByRole('button', { name: 'Show less', exact: true });
        await expect(showLess).toHaveAttribute('aria-expanded', 'true');
        await showLess.tap();
        await expect(showAll).toHaveAttribute('aria-expanded', 'false');
      }

      for (const [label, view] of FAILED_STEP_VIEWS) {
        const payload = detail.getByRole('group', { name: label, exact: true });
        const option = rawView(view);
        await option.click();
        await expect(option).toBeChecked();
        if (label === 'Input' && view === 'JSON') {
          await payload.getByRole('button', { name: /^input: object/ }).click();
          const trigger = payload.getByRole('button', { name: /^trigger: object/ });
          if (phone) await tapDisclosureEdge(page, trigger);
          else await trigger.click();
        }
        await expect(payload).toContainText(
          label === 'Input' ? 'assistant' : 'GitHub didn’t answer',
        );
        if (label === 'Input' && view === 'JSON') {
          await expect(payload).toContainText('[REDACTED]');
        }
        if (label === 'Error' && view === 'JSON') {
          await expect(payload.locator('.cinder-json-viewer__value')).toHaveText(
            failed.outputSummary ?? '',
            { useInnerText: true },
          );
          const sideways = await payload
            .getByRole('tree')
            .evaluate((element) => element.scrollWidth - element.clientWidth);
          expect(sideways).toBeLessThanOrEqual(0);
        }
        if (label === 'Input' && view === 'Fields' && width >= 1280) {
          const value = payload.getByText('assistant', { exact: true });
          await expect(value).toBeVisible();
          const lineCount = await value.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getClientRects().length;
          });
          expect(lineCount).toBe(1);
        }

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (width === 1280 || width === 768 || width === 375) {
          await captureForDesignReview(page, {
            route: '/runs/:run',
            state: `selected failed step ${label} ${view}`,
            source: SOURCE,
            ready: async () => {
              await expect(option).toBeChecked();
              await option.scrollIntoViewIfNeeded();
            },
          });
        }
      }

      await logs.click();
      await expect(logs.locator('..')).toHaveJSProperty('open', false);
      await expect(log).toBeHidden();
      await logs.click();
      await expect(logs.locator('..')).toHaveJSProperty('open', true);
      await expect(log).toContainText(message);
      await rawView('Fields').click();
      await expect(rawView('Fields')).toBeChecked();
      expect(calls.slice(loadedReads)).toEqual([]);
    });
  });
}

test('/runs/:run a long list opens on whole rows with the failure in view, and stays where a person scrolls it', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await tellFailedRun(page, failedRunOf(world), atStepTwenty);
  await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, 1280);
  await expectOneFailure(page, {
    at: 20,
    of: 22,
    title: 'Read the changes to the public API',
    tries: 1,
  });
  const how = await openHowItRan(page);
  const steps = how.getByTestId('run-steps');
  await expect(steps.locator('[data-step-row]')).toHaveCount(20);
  await expect(steps.locator('article[data-step="20"]')).toBeVisible();
  const failed = steps.locator('[data-step-row="20"]');
  await expectWholeRows(page, steps, failed);
  await captureForDesignReview(page, {
    route: '/runs/:run',
    state: 'twenty steps',
    source: SOURCE,
    ready: () => revealAtTop(how),
  });
  // A window that grows moves nothing out of place while nobody has touched the list.
  await resizeAndSettle(page, { width: 1920, height: 1080 });
  await expectWholeRows(page, steps, failed);
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await expectWholeRows(page, steps, failed);

  const list = steps.locator('.cinder-list-detail__rows');
  const scrolled = () => list.evaluate((element) => element.scrollTop);
  await list.evaluate((element) => element.scrollTo({ top: 40, behavior: 'instant' }));
  await resizeAndSettle(page, { width: 1920, height: 1080 });
  expect(await scrolled()).toBe(40);
});

for (const width of RETRIED_STEPS_WIDTHS) {
  test(`/runs/:run a step tried eleven times is told once, over its latest tries, at ${String(width)}px`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    // The seeded run failed at its second step once. Here that step was tried eleven times.
    await tellFailedRun(page, failedRunOf(world), (entries) => ({
      entries: triedAgain(entries, 11),
    }));
    await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
    await expectOneFailure(page, { at: 2, of: 4, title: 'Collect merged changes', tries: 11 });
    const how = await openHowItRan(page);
    const steps = how.getByTestId('run-steps');
    const rows = steps.locator('[data-step-row]');
    // Its first step and the last three tries. The heading over the tries says the rest.
    await expect(rows).toHaveCount(4);
    await expect(
      steps.getByRole('heading', { level: 3, name: '2 steps ran in 12 tries' }),
    ).toBeVisible();
    const tries = steps.locator('[data-step-tries]');
    await expect(tries).toContainText('Collect merged changes');
    await expect(tries).toContainText('11 tries, 1m apart');
    await expect(tries).toContainText('GitHub');
    await expect(steps.getByText('before trying again')).toHaveCount(0);
    // The bar over the tries is on the scale of every other step's, so the tracks start and end together.
    const { step, tried } = await readBoxes(page, {
      step: rows.first().locator('[data-waterfall]'),
      tried: tries.locator('[data-waterfall]'),
    });
    expect(Math.abs(step.x - tried.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(step.width - tried.width)).toBeLessThanOrEqual(1);
    if (width >= 768) {
      await expect(steps.locator('article[data-step]')).toBeVisible();
      // How long the try took is never left on a line without when it started.
      const lines = await steps
        .locator('.ib-step-detail__times > span')
        .evaluateAll((times) => times.map((time) => time.getBoundingClientRect().top));
      expect(lines).toHaveLength(2);
      expect(Math.abs(lines[0]! - lines[1]!)).toBeLessThanOrEqual(1);
    }
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'long list of tries',
      source: SOURCE,
      ready: () => revealAtTop(how),
    });
    await steps.getByRole('button', { name: 'Show 8 earlier tries' }).press('Enter');
    await expect(rows).toHaveCount(12);
    await expect(steps.getByRole('button', { name: 'Hide earlier tries' })).toBeFocused();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'earlier tries shown',
      source: SOURCE,
      ready: () => revealAtTop(how),
    });
    await steps.getByRole('button', { name: 'Hide earlier tries' }).click();
    await expect(rows).toHaveCount(4);
    await rows.first().click();
    const opened = steps.locator('article[data-step]');
    await expect(opened).toBeVisible();
    // On a phone the way back is the only control between the section and the step's name.
    if (width < 400) {
      await expect(how.getByRole('combobox', { name: 'Tab', exact: true })).toHaveCount(0);
      await expect(steps.getByRole('button', { name: 'All steps' })).toBeVisible();
    }
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'finished step open',
      source: SOURCE,
      ready: () => reveal(opened.getByRole('heading', { level: 3 })),
    });
    if (width < 400) {
      await steps.getByRole('button', { name: 'All steps' }).click();
      await expect(how.getByRole('combobox', { name: 'Tab', exact: true })).toBeVisible();
    }
  });
}

for (const width of RETRIED_STEPS_WIDTHS) {
  test(`/runs/:run a step that worked at its third try says which tries failed, at ${String(width)}px`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await tellFailedRun(page, failedRunOf(world), (entries, steps) => ({
      entries: workedAtLast(entries, steps),
    }));
    await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);
    await expectOneFailure(page, { at: 3, of: 4, title: 'Draft the notes', tries: 1 });
    const how = await openHowItRan(page);
    const steps = how.getByTestId('run-steps');
    const tries = steps.locator('[data-step-tries]');
    await expect(tries).toContainText('3 tries, 10s to 40s apart');
    await expect(tries).toContainText('Failed before: GitHub');
    // Said on the row and to a screen reader, which hears the outcome first.
    await expect(steps.locator('.ib-step-row__try')).toHaveText(['Failed', 'Failed']);
    await expect(steps.getByRole('button', { name: /Failed.*Try 1/ })).toBeVisible();
    await expect(steps.getByRole('button', { name: /Failed.*Try 2/ })).toBeVisible();
    await captureForDesignReview(page, {
      route: '/runs/:run',
      state: 'retried step that worked',
      source: SOURCE,
      ready: () => revealAtTop(how),
    });
  });
}

for (const width of WIDTHS) {
  // The route leads the title, so a design review's route filter (`--grep '/runs/:run'`) runs these.
  test.describe(`/runs/:run at ${String(width)} pixels`, () => {
    test('a failed instance says where it failed, shows the failure on its step, and the older version it ran (54y, 14t, 55b, 55d)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);

      const header = page.locator('[data-run-header]');
      await expect(header).toContainText(/Failed\s+at step 2 of 4/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Release notes');
      // The failure is told once, on the step, and no banner repeats it.
      // The step is named by its title on the version the run ran (14t), never by its message.
      await expect(page.getByTestId('run-step-failure')).toContainText(
        'Step 2, Collect merged changes, failed',
      );
      // Why it failed is the Bureau's explanation (COR-2533): its sentence leads, and what to do
      // next follows. The page words neither.
      await expect(
        page.getByTestId('run-step-failure').locator('[data-explanation="summary"]'),
      ).toHaveText('The step “Collect merged changes” failed because GitHub returned HTTP 503.');
      await expect(page.getByTestId('run-step-failure')).toContainText('What to do next');
      // The words on which version each button runs on start on the title's edge, under it.
      const beside = page.locator('[data-run-beside]');
      await expect(beside).toBeVisible();
      const { title, caption } = await readBoxes(page, {
        title: page.getByRole('heading', { level: 1 }),
        caption: beside,
      });
      expect(Math.abs(caption.x - title.x)).toBeLessThanOrEqual(1);
      expect(caption.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
      await expect(page.locator('.weft-overview-tab__failure')).toHaveCount(1);
      await expect(page.locator('[data-version-state="older"]')).toBeVisible();
      // Input and Output have one header: the same height, the same rule under it, and their words
      // the same way down it, whether or not there is an output.
      const headers = page.locator(
        '[data-section="input-output"] .cinder-payload-inspector__header',
      );
      await expect(headers).toHaveCount(2);
      const [input, output] = await headers.evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          const label = element.querySelector('.cinder-payload-inspector__label')!;
          return {
            height: box.height,
            words: label.getBoundingClientRect().top - box.top,
            rule: getComputedStyle(element).borderBlockEnd,
          };
        }),
      );
      expect(output!.rule).toBe(input!.rule);
      expect(Math.abs(output!.height - input!.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(output!.words - input!.words)).toBeLessThanOrEqual(1);
      if (width >= 768) {
        const cards = page.locator('[data-section="input-output"] .cinder-payload-inspector');
        const [inputCard, outputCard] = await cards.evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().height),
        );
        expect(Math.abs(outputCard! - inputCard!)).toBeLessThanOrEqual(1);
      }
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'failed instance',
        source: SOURCE,
        ready: async () => {
          await expect(page.locator('.ib-run__layout')).toHaveCount(1);
          await expect(page.locator('.ib-run[data-failed-run] > .ib-run__layout')).toHaveCount(1);
        },
      });
    });

    test('a run waiting on the person leads with what the person can do (06d)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.waiting)}`, width);

      await expect(page.locator('[data-run-header]')).toContainText('Waiting on you');
      await expect(page.locator('[data-section]').first()).toHaveAttribute(
        'data-section',
        'waiting',
      );
      const approval = page.locator('[data-approval-decision]');
      await expect(approval).toContainText('Issue refund');
      await expect(approval).toContainText('issue-refund');
      await expect(approval).toContainText('Dangerous');
      const risk = approval.getByText('Dangerous', { exact: true });
      await expect(risk).toBeVisible();
      const questionSize = await approval
        .locator('.ib-decision__question')
        .evaluate((element) => getComputedStyle(element).fontSize);
      await expect(risk).toHaveCSS('font-size', questionSize);
      await expect(approval).not.toContainText("Can't be undone");
      await expect(approval.getByRole('button', { name: 'Approve' })).toBeVisible();
      await expect(approval.getByRole('button', { name: 'Deny' })).toBeVisible();
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'waiting on you',
        source: SOURCE,
      });
    });

    test('a finished chat run offers Open chat and Run again, and the Run inspector says nothing is left to do (54e, 54i)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.done)}`, width);

      await expect(page.locator('[data-run-header]')).toContainText('Done');
      await expect(page.getByRole('link', { name: 'Open chat' })).toBeVisible();
      // The sample world has no provider connected and Tool runner needs a model, so Run again is
      // held, with the link to Settings › Models beneath it that says why (54f).
      const again = page.getByRole('button', { name: 'Run again' });
      await expect(again).toHaveAttribute('aria-disabled', 'true');
      const connect = page.getByRole('link', { name: 'Connect a provider' });
      await expect(connect).toHaveAttribute('href', '/settings/models');
      await expect(again).toHaveAttribute(
        'aria-describedby',
        (await connect.getAttribute('id')) ?? '',
      );
      // The page as it opens: How it ran closed (54a, 54e), the rail's facts (54j).
      await expect(
        page
          .locator('summary')
          .filter({ hasText: /^\s*How it ran/ })
          .locator('..'),
      ).toHaveJSProperty('open', false);
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'finished chat run',
        source: SOURCE,
      });
      const howItRan = await openHowItRan(page);
      // The Run inspector card is on How it ran's Inspector tab (row 54i), which a phone chooses
      // from the select the tab bar folds into.
      await openTab(howItRan, 'Inspector');
      await expect(page.locator('[data-section="run-inspector"]')).toContainText(
        'Finished; nothing left to do',
      );
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'finished chat run inspector',
        source: SOURCE,
      });
      // A Bureau run's Raw payloads (28e): its input and output cards, internals in JSON only.
      await openTab(howItRan, 'Raw payloads');
      await expect(page.locator('[data-section="raw-payloads"]')).toBeVisible();
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'raw payloads',
        source: SOURCE,
      });
    });

    test('a schedule’s run says its schedule and when it runs, offers Open schedule and Run again, and has no Tags row (55i, 55j, 55m)', async ({
      page,
      request,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      const listed = await request.post(`${E2E_SHOWCASE_URL}/bureau/jsonrpc`, {
        data: {
          jsonrpc: '2.0',
          id: 'tasks',
          method: 'bureau.tasks.list',
          params: { origin: 'schedule', limit: 100 },
        },
      });
      const { result } = (await listed.json()) as {
        result: { tasks: Array<{ id: string; origin?: { scheduleId?: string } }> };
      };
      const fire = result.tasks.find(
        (task) => task.origin?.scheduleId === world.schedules.dailySummary,
      );
      expect(fire, 'the sample world holds a Daily summary run').toBeDefined();
      await openRun(page, `/runs/${encodeURIComponent(fire!.id)}`, width);

      await expect(page.getByRole('link', { name: 'Open schedule' })).toBeVisible();
      await expect(page.locator('[data-run-header]')).toContainText('took 14s');
      const lineage = page.getByTestId('run-lineage');
      await expect(lineage).toContainText('Daily summary');
      await expect(lineage).toContainText('every day at');
      const inputOutput = page.locator('[data-section="input-output"]');
      await expect(inputOutput).toContainText('Summarize yesterday’s chats and open reviews.');
      await expect(inputOutput).toContainText(
        'Yesterday there were no chats and no open reviews. Nothing is waiting on you.',
      );
      const rail = page.getByRole('complementary', { name: 'Details' });
      await expect(rail.getByText('Tags', { exact: true })).toHaveCount(0);
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'schedule run',
        source: SOURCE,
      });
    });

    test('a goal’s canceled attempt has Open goal and no Run again, since the goal owns rerunning (55f)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openRun(page, `/runs/${encodeURIComponent(world.runs.canceled)}`, width);

      await expect(page.getByRole('link', { name: 'Open goal' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'What happened', exact: true })).toBeVisible();
      await expect(
        page.getByText('This run was canceled before it finished, so there’s no reply to show.'),
      ).toBeVisible();
      await expect(page.locator('[data-section="input-output"]')).toHaveCount(0);
      // The header has Open goal and the menu only (55f); the attempt's session, which no Chats
      // list holds, is opened from the Details rail's Session row.
      const header = page.locator('[data-run-header]');
      await expect(header.getByRole('link', { name: 'Open the session' })).toHaveCount(0);
      const rail = page.getByRole('complementary', { name: 'Details' });
      await expect(rail.getByRole('link', { name: 'Open the session' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Run again' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0);
      await captureForDesignReview(page, {
        route: '/runs/:run',
        state: 'canceled goal attempt',
        source: SOURCE,
      });
    });
  });
}
