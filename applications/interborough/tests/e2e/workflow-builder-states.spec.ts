/**
 * Screenshot-ready workflow-builder states which the sample-world routes do not hold. These stay
 * separate from the workflow-page states because their captures own PageWorkflowBuilder only.
 * Browser execution belongs to CI and the design-review coordinator.
 */
import type { Locator, Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { SHOWCASE_ORDER_REFUND_FILE } from '~/fixtures/showcase-content.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import {
  captureForDesignReview,
  captureForDesignReviewWithPhone,
  nextFrame,
} from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { jsonEditor, jsonEditorSource, replaceJsonEditorText } from './json-editor-support.ts';
import { openJsonTab, openTab, readWorkflow, removeWorkflow } from './workflow-support.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'workflow-builder-states.spec.ts';
const BUILDER = WORKFLOW_COPY.builder;
const WIDTH = 1280;

/**
 * The cases that feed the design review's captures run only while it captures. What they assert of
 * the builder's words and structure is read in-process, over the real pages, by
 * `workflow-creator.test.ts`, `workflow-editor.test.ts` and `run-setup.test.ts`. Every night the
 * cases stay that only a browser can run: the schema views that write a file to the host, the
 * hit areas a mouse press lands on, and the delayed read that a clock holds.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;

const morningBriefing = {
  name: 'morning-briefing',
  title: 'Morning briefing',
  description: 'Summarizes yesterday for the team.',
  trigger: {
    kind: 'schedule',
    spec: '0 9 * * 1-5',
    timezone: 'America/Chicago',
    overlap: 'skip',
    catchUp: false,
  },
  steps: [
    {
      kind: 'activity',
      handler: 'agent',
      input: { agent: 'assistant', message: 'Summarize what happened yesterday.' },
    },
    { kind: 'await-signal', signal: 'approve-briefing', review: true },
    {
      kind: 'activity',
      handler: 'agent',
      input: { agent: 'assistant', message: 'Post it.' },
    },
    { kind: 'sleep', duration: '15m' },
  ],
};

const morningBriefingText = `${JSON.stringify(morningBriefing, null, 2)}\n`;
const invalidMorningBriefing = morningBriefingText.replace(
  '    "timezone": "America/Chicago",',
  '    "timezone": "America/Chicago"',
);
// The unsupported kind is on line 21, as in the board’s semantic refusal.
const unknownStepText = `{
  "name": "morning-briefing",
  "title": "Morning briefing",
  "description": "Summarizes yesterday for the team.",
  "trigger": {
    "kind": "schedule",
    "spec": "0 9 * * 1-5",
    "timezone": "America/Chicago",
    "overlap": "skip",
    "catchUp": false
  },
  "steps": [
    {
      "kind": "activity", "handler": "agent", "input": {
        "agent": "assistant", "message": "Summarize what happened yesterday." }
    },
    {
      "kind": "await-signal", "signal": "approve-briefing", "review": true
    },
    {
      "kind": "fan-out",
      "over": "teams"
    }
  ]
}
`;

function tabs(root: Locator): Locator {
  return root.getByRole('tablist', { name: BUILDER.tabsLabel });
}

async function openBuilder(page: Page, path: string): Promise<Locator> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: WIDTH, height: 900 });
  await page.goto(path);
  const root = page.locator('[data-page="workflow-creator"], [data-page="workflow-editor"]');
  await expect(root.getByTestId('workflow-builder')).toBeVisible();
  return root;
}

/**
 * What one frame shows of every JSON editor and of the page, as one comparable string: the scroll
 * offsets, and where each line-number gutter row sits relative to its editor. CodeMirror lays the
 * gutter out from estimated line heights and corrects it in a measure cycle of its own after the
 * text wraps, so a capture can number a wrapped continuation row while the scroll offsets hold
 * still. Reading the gutter rows' positions makes that correction count as movement. It does not
 * require the gutter to sit level with the text: some editors legitimately offset it, and a
 * condition that never holds there would hang the capture.
 */
async function readEditorFrame(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        requestAnimationFrame(() => {
          const scrollers = [...document.querySelectorAll('.cm-scroller')].map(
            (element) => `${element.scrollLeft},${element.scrollTop}`,
          );
          const gutters = [...document.querySelectorAll('.cm-editor')].map((editor) => {
            const top = editor.getBoundingClientRect().top;
            return [...editor.querySelectorAll('.cm-lineNumbers .cm-gutterElement')]
              .map((element) => {
                const box = element.getBoundingClientRect();
                return `${element.textContent ?? ''}@${Math.round(box.top - top)}:${Math.round(box.height)}`;
              })
              .join(',');
          });
          resolve([`${window.scrollX},${window.scrollY}`, ...scrollers, ...gutters].join('|'));
        });
      }),
  );
}

/**
 * Waits until the JSON editors have stopped moving: the scroll offsets and the gutter rows read the
 * same on consecutive frames. The editor scrolls the error line into view after its diagnostics
 * land, and a capture that shoots first records a top line that is one or two lines off, or a
 * gutter that numbers the wrapped rows wrongly (COR-3155).
 */
async function settleEditorScroll(page: Page): Promise<void> {
  const stableFrames = 5;
  let previous = await readEditorFrame(page);
  let unchanged = 0;
  await waitUntil(
    async () => {
      const current = await readEditorFrame(page);
      unchanged = current === previous ? unchanged + 1 : 0;
      previous = current;
      return unchanged >= stableFrames;
    },
    { message: "the JSON editor's scroll offset and gutter to settle" },
  );
}

async function capture(
  page: Page,
  route: string,
  state: string,
  tab?: string,
  widths: 'all' | 'desktop' = 'all',
): Promise<void> {
  if (designReviewCaptureDirectory() === undefined) return;
  const captureState = {
    route,
    state,
    source: SOURCE,
    ready: settleEditorScroll,
    ...(tab === undefined ? {} : { tab }),
  };
  if (widths === 'all') await captureForDesignReviewWithPhone(page, captureState);
  else await captureForDesignReview(page, captureState);
  const desktop = page.viewportSize();
  if (desktop === null) throw new Error('A Builder capture requires a fixed viewport.');
  await resizeAndSettle(page, { width: 768, height: 900 });
  await nextFrame(page);
  try {
    await captureForDesignReview(page, captureState);
  } finally {
    await resizeAndSettle(page, desktop);
    await nextFrame(page);
  }
}

async function refuseValidation(page: Page): Promise<void> {
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      id?: unknown;
    };
    if (body.method !== 'bureau.workflows.validate') return route.fallback();
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          status: 'invalid',
          code: 'invalid-document',
          issues: [{ path: 'steps[2].kind', message: 'no step kind "fan-out" is registered' }],
        },
      },
    });
  });
}

async function answerUnwritable(page: Page, method: string, file: string): Promise<void> {
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      id?: unknown;
    };
    if (body.method !== method) return route.fallback();
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id,
        error: {
          code: -32022,
          message: `${file} couldn’t be written: permission denied.`,
          data: {
            reason: 'workflow-file-write-denied',
            weftCode: 'Unprocessable',
            httpStatus: 422,
          },
        },
      },
    });
  });
}

test.describe('workflow builder design states for /workflows/new and /workflows/:workflow/edit', () => {
  if (CAPTURING) {
    test('run setup uses form sections for Input and When on /workflows/:workflow/run (S52)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width: WIDTH, height: 900 });
      await page.goto(`/workflows/${encodeURIComponent(world.workflows.releaseNotes)}/run`);
      const sections = page.locator('.cinder-form-section');
      await expect(
        sections.getByRole('heading', { name: WORKFLOW_COPY.runSetup.inputHeading }),
      ).toBeVisible();
      await expect(
        sections.getByRole('heading', { name: WORKFLOW_COPY.runSetup.whenHeading }),
      ).toBeVisible();
      await capture(page, '/workflows/:workflow/run', 'input and when sections');
    });

    test('an unreadable workflow opens on JSON with Builder unavailable (63g, 66f)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      const route = `/workflows/${encodeURIComponent(world.workflows.orderRefund)}/edit?tab=json`;
      const root = await openBuilder(page, route);
      const editor = await jsonEditor(root, WORKFLOW_COPY.editor.textLabel);

      // The showcase seed's missing comma is intentionally on line 11; do not duplicate it here.
      await expect(page).toHaveURL(
        new RegExp(`/workflows/${world.workflows.orderRefund}/edit\\?tab=json$`),
      );
      await expect.poll(() => jsonEditorSource(editor)).toBe(SHOWCASE_ORDER_REFUND_FILE.text);
      await expect(root.getByRole('button', { name: 'Format', exact: true })).toBeDisabled();
      await expect(root.getByRole('button', { name: 'Invalid JSON' })).toBeVisible();
      await expect(root).toContainText(
        'Missing comma at the end of this line. The parser stopped at line 12.',
      );
      await expect(root.getByTestId('workflow-builder-summary')).toHaveText(
        BUILDER.json.fixLine(11),
      );
      await expect(tabs(root).getByRole('tab', { name: BUILDER.builderTab })).toBeDisabled();
      await root.getByRole('button', { name: WORKFLOW_COPY.editor.saveAction }).click();
      await expect(editor).toBeFocused();
      await capture(page, '/workflows/:workflow/edit', 'a file that cannot load', 'json');
    });

    test('new JSON carries every schedule and step field (65d)', async ({ page }) => {
      const root = await openBuilder(page, '/workflows/new');
      await openJsonTab(tabs(root));
      await replaceJsonEditorText(
        await jsonEditor(root, WORKFLOW_COPY.creator.textLabel),
        morningBriefingText,
      );
      await expect(root.locator('.cinder-json-editor__status')).toContainText('Valid JSON');
      await capture(page, '/workflows/new', 'a schedule, every field', 'json');
      await openTab(tabs(root), BUILDER.builderTab);
      await expect(root.getByTestId('schedule-when')).toBeVisible();
      await expect(
        root.getByRole('textbox', { name: `${BUILDER.titleLabel} Optional` }),
      ).toHaveValue('Morning briefing');
      await capture(page, '/workflows/new', 'on a schedule, the When block');
    });

    test('invalid JSON marks the missing comma and disables Builder (65f)', async ({ page }) => {
      const root = await openBuilder(page, '/workflows/new');
      await openJsonTab(tabs(root));
      await replaceJsonEditorText(
        await jsonEditor(root, WORKFLOW_COPY.creator.textLabel),
        invalidMorningBriefing,
      );
      await expect(root.getByRole('button', { name: 'Invalid JSON' })).toBeVisible();
      await expect(root).toContainText('Missing comma at the end of this line.');
      await expect(tabs(root).getByRole('tab', { name: BUILDER.builderTab })).toBeDisabled();
      await expect(root.getByRole('button', { name: 'Format', exact: true })).toBeDisabled();
      await expect(root.getByTestId('workflow-builder-summary')).toHaveText(
        BUILDER.json.fixLine(8),
      );
      await root.locator('.cinder-json-editor__line--problem').first().scrollIntoViewIfNeeded();
      await capture(page, '/workflows/new', 'invalid JSON', 'json');
    });

    test('valid JSON the Bureau refuses marks its document line (65z)', async ({ page }) => {
      await refuseValidation(page);
      const root = await openBuilder(page, '/workflows/new');
      await openJsonTab(tabs(root));
      const editor = await jsonEditor(root, WORKFLOW_COPY.creator.textLabel);
      await replaceJsonEditorText(editor, unknownStepText);
      await root.getByRole('button', { name: WORKFLOW_COPY.creator.saveAction }).click();
      await expect(tabs(root).getByRole('tab', { name: BUILDER.builderTab })).toBeDisabled();
      await expect(root.getByTestId('workflow-builder-summary')).toHaveText(
        BUILDER.json.fixLine(21),
      );
      await expect(editor).toBeFocused();
      await capture(page, '/workflows/new', 'valid JSON, not a valid workflow', 'json');
    });

    test('an unsupported step remains readable and is described (66a, 66b)', async ({ page }) => {
      const root = await openBuilder(page, '/workflows/new');
      await openJsonTab(tabs(root));
      await replaceJsonEditorText(
        await jsonEditor(root, WORKFLOW_COPY.creator.textLabel),
        unknownStepText,
      );
      await openTab(tabs(root), BUILDER.builderTab);
      await expect(root.getByTestId('workflow-step-other')).toContainText(BUILDER.otherStepLine);
      await expect(root.getByTestId('workflow-builder-summary')).toContainText(
        BUILDER.readBack.other,
      );
      await capture(page, '/workflows/new', 'a step the builder does not model');
    });
  }

  test('new workflow keeps independent schema views and saves both schemas (64p)', async ({
    page,
  }) => {
    const id = 'e2e-builder-schema-views';
    const inputSchema = {
      type: 'object',
      properties: { branch: { type: 'string', description: 'The branch to release from.' } },
      additionalProperties: false,
    };
    const outputSchema = {
      type: 'object',
      properties: { notes: { type: 'string', description: 'The approved release notes.' } },
    };
    const revisedInputSchema = { ...inputSchema, required: ['branch'] };
    const revisedOutputSchema = {
      ...outputSchema,
      properties: { notes: { ...outputSchema.properties.notes, minLength: 1 } },
    };

    const root = await openBuilder(page, '/workflows/new');
    await openJsonTab(tabs(root));
    await replaceJsonEditorText(
      await jsonEditor(root, WORKFLOW_COPY.creator.textLabel),
      JSON.stringify({
        ...morningBriefing,
        name: id,
        trigger: { ...morningBriefing.trigger, input: { branch: 'main' } },
        inputSchema,
        outputSchema,
      }),
    );
    await openTab(tabs(root), BUILDER.builderTab);

    const input = root.getByRole('region', { name: 'Input', exact: true });
    const output = root.getByRole('region', { name: 'Output', exact: true });
    await expect(input.getByRole('tab', { name: 'Form' })).toHaveAttribute('aria-selected', 'true');
    await expect(output.getByRole('tab', { name: 'Form' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(input.getByRole('table')).toBeVisible();
    await expect(output.getByRole('table')).toBeVisible();
    await expect(
      root.getByText(
        'What a run asks for when it starts. The Start run page draws its form from this.',
      ),
    ).toBeVisible();
    await expect(root.getByText('What a finished run hands back.')).toBeVisible();
    await capture(page, '/workflows/new', 'both new workflow schema fields', 'builder');

    await input.getByRole('tab', { name: 'JSON schema' }).click();
    await expect(output.getByRole('table')).toBeVisible();
    await input.getByRole('button', { name: 'Edit JSON' }).click();
    await input.getByRole('textbox', { name: 'JSON' }).fill(JSON.stringify(revisedInputSchema));
    await input.getByRole('tab', { name: 'Form' }).click();
    await expect(
      input.getByText('The JSON view has uncommitted changes.', { exact: false }),
    ).toBeVisible();
    await expect(output.getByRole('table')).toBeVisible();
    await input.getByRole('tab', { name: 'JSON schema' }).click();
    await input.getByRole('button', { name: 'Apply', exact: true }).click();
    await capture(
      page,
      '/workflows/new',
      'input schema JSON and output form',
      'builder',
      'desktop',
    );

    await output.getByRole('tab', { name: 'JSON schema' }).click();
    await output.getByRole('button', { name: 'Edit JSON' }).click();
    await output.getByRole('textbox', { name: 'JSON' }).fill(JSON.stringify(revisedOutputSchema));
    await output.getByRole('button', { name: 'Apply', exact: true }).click();
    await input.getByRole('tab', { name: 'Form' }).click();
    await expect(input.getByRole('table')).toBeVisible();
    await expect(output.getByRole('tab', { name: 'JSON schema' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await capture(
      page,
      '/workflows/new',
      'input form and output schema JSON',
      'builder',
      'desktop',
    );

    try {
      await root.getByRole('button', { name: 'Create workflow', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/workflows/${id}$`));
      const persisted = await readWorkflow(page.request, id);
      expect(JSON.parse(persisted.text ?? '')).toMatchObject({
        inputSchema: revisedInputSchema,
        outputSchema: revisedOutputSchema,
      });
    } finally {
      await removeWorkflow(page.request, id);
    }
  });

  if (CAPTURING) {
    test('create that the host cannot write stays at the action (65n)', async ({ page }) => {
      await answerUnwritable(
        page,
        'bureau.workflows.create',
        '~/.interborough/workflows/morning-briefing.json',
      );
      const root = await openBuilder(page, '/workflows/new');
      await openJsonTab(tabs(root));
      await replaceJsonEditorText(
        await jsonEditor(root, WORKFLOW_COPY.creator.textLabel),
        morningBriefingText,
      );
      await root.getByRole('button', { name: WORKFLOW_COPY.creator.saveAction }).click();
      await expect(root).toContainText(WORKFLOW_COPY.creator.nothingSaved);
      await capture(page, '/workflows/new', 'create failed');
    });
  }

  test('edit shows its JSON schedule and schema fields (65j, 65q, 65s)', async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    const route = `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}/edit`;
    const root = await openBuilder(page, `${route}?tab=json`);
    await openJsonTab(tabs(root));
    await capture(page, '/workflows/:workflow/edit', 'a file-defined schedule', 'json');
    await openTab(tabs(root), BUILDER.builderTab);
    await expect(root.getByTestId('schedule-when')).toBeVisible();
    await expect(root.locator('#workflow-builder-inputSchema')).toHaveAttribute(
      'data-cinder-variant',
      'fields',
    );
    await capture(page, '/workflows/:workflow/edit', 'schedule and schemas');
    const field = root.getByRole('button', { name: /^(Expand|Collapse) branch property$/ });
    await field.scrollIntoViewIfNeeded();
    const bounds = await field.boundingBox();
    if (bounds === null) throw new Error('The branch field disclosure must be visible.');
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y - 1);
    await expect(field).toHaveAttribute('aria-expanded', 'true');
    await field.click();
    const branchCheckbox = page.getByRole('checkbox', { name: 'branch', exact: true });
    const hitArea = root.locator('.cinder-checkbox-row').filter({ has: branchCheckbox });
    await hitArea.click({ position: { x: 1, y: 1 } });
    await expect(branchCheckbox).not.toBeChecked();
    await hitArea.click({ position: { x: 1, y: 1 } });
    await expect(branchCheckbox).toBeChecked();
  });

  test('edit reports a write failure and confirms dirty discard (65w, 66h)', async ({ page }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await answerUnwritable(page, 'bureau.workflows.update', 'release-notes.json');
    const route = `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}/edit`;
    const root = await openBuilder(page, route);
    await root
      .getByRole('textbox', { name: `${BUILDER.titleLabel} Optional` })
      .fill('Release notes, weekly');
    await root.getByRole('button', { name: WORKFLOW_COPY.editor.saveAction }).click();
    await expect(root).toContainText(WORKFLOW_COPY.creator.nothingSaved);
    // The error appears before the save's own state is back: wait for the whole form to be at rest.
    await expect(root.getByRole('button', { name: WORKFLOW_COPY.editor.saveAction })).toBeEnabled();
    await expect(root).toContainText('Save as version');
    await capture(page, '/workflows/:workflow/edit', 'save failed');
    await root.getByRole('button', { name: WORKFLOW_COPY.editor.cancelAction }).click();
    await expect(page.getByRole('dialog', { name: BUILDER.discard.title })).toBeVisible();
    await capture(page, '/workflows/:workflow/edit', 'cancel with unsaved changes');
  });
});

/** The rows whose line number is not level with its line, read from one layout in the page. */
async function misalignedGutterRows(editor: Locator): Promise<string[]> {
  return editor.evaluate((element) => {
    const lines = [...element.querySelectorAll('.cm-content > .cm-line')];
    const numbers = [...element.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(
      (number) => getComputedStyle(number).visibility !== 'hidden',
    );
    if (lines.length === 0 || numbers.length !== lines.length) return ['count'];
    return lines.flatMap((line, index) => {
      const gap = Math.abs(
        line.getBoundingClientRect().top - numbers[index]!.getBoundingClientRect().top,
      );
      return gap > 1 ? [`${index + 1}:${Math.round(gap)}`] : [];
    });
  });
}

test('edit numbers the JSON tab by line, not by wrapped row, on a phone (COR-3155)', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto(`/workflows/${encodeURIComponent(world.workflows.releaseNotes)}/edit`);
  const root = page.locator('[data-page="workflow-editor"]');
  await expect(root.getByTestId('workflow-builder')).toBeVisible();
  await openJsonTab(tabs(root));
  const editor = root.locator('.cm-editor').first();
  await expect(editor.locator('.cm-content.cm-lineWrapping')).toBeVisible();
  // Every line number sits level with the top of its own line, wrapped or not. A gutter built from
  // heights estimated for unwrapped text numbers a continuation row instead.
  await expect.poll(() => misalignedGutterRows(editor)).toEqual([]);
});

test('edit loading keeps the workflow editor available with a delayed file read (65u)', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const workflow = world.workflows.releaseNotes;
  const waiting = Promise.withResolvers<void>();
  await resizeAndSettle(page, { width: WIDTH, height: 900 });
  await page.goto('/workflows');
  await page
    .getByRole('link', { name: /Release notes/ })
    .first()
    .click();
  const detail = page.locator('main.weft-shell-outlet');
  await expect(detail.getByRole('heading', { name: 'Release notes', level: 1 })).toBeVisible();
  await page.route('**/jsonrpc', async (request) => {
    const body = JSON.parse(request.request().postData() ?? '{}') as { method?: string };
    if (body.method === 'bureau.workflows.get') await waiting.promise;
    await request.fallback();
  });
  await page.clock.install({ time: Date.parse(SAMPLE_NOW) - 1_000 });
  await page.clock.pauseAt(Date.parse(SAMPLE_NOW));
  try {
    await detail
      .getByRole('link', { name: WORKFLOW_COPY.editAction, exact: true })
      .evaluate((element) => {
        if (!(element instanceof HTMLAnchorElement)) {
          throw new Error('The workflow detail Edit action must be a link.');
        }
        element.click();
      });
    await expect(page).toHaveURL(new RegExp(`/workflows/${workflow}/edit$`));
    const editor = page.locator('[data-page="workflow-editor"]');
    await expect(
      editor.getByRole('heading', { level: 1, name: 'Edit Release notes' }),
    ).toBeVisible();
    await expect(tabs(editor).getByRole('tab', { name: BUILDER.builderTab })).toBeVisible();
    await expect(tabs(editor).getByRole('tab', { name: BUILDER.jsonTab })).toBeVisible();
    await expect(editor.getByTestId('workflow-file-path')).toHaveCount(0);
    await expect(
      editor.getByRole('button', { name: WORKFLOW_COPY.editor.saveAction }),
    ).toBeDisabled();
    await expect(editor.locator('.cinder-skeleton-field-control').first()).toHaveCount(0);
    await page.clock.runFor(300);
    await expect(editor.locator('.cinder-skeleton-field-control').first()).toBeVisible();
    await page.clock.runFor(10_000);
    const status = editor.getByRole('status').filter({ hasText: 'Still loading Release notes…' });
    await expect(status).toContainText('Still loading Release notes…');
    await expect(status.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await page.clock.resume();
    await capture(page, '/workflows/:workflow/edit', 'still loading', 'builder');
    await status.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(new RegExp(`/workflows/${workflow}$`));
  } finally {
    waiting.resolve();
  }
});
