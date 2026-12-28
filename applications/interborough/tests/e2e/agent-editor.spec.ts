/**
 * The agent editor's model field against the real host: models grouped by provider, a provider the
 * host can call and has no key for listed as a disabled option that points to Settings › Models,
 * and the abilities of the chosen model. The host's home connects one provider (`anthropic`), so
 * the others are not connected. The editor's other fields are in `24-define-agents.spec.ts`; Try it and Duplicate are at the end of this file.
 */
import {
  request as playwrightRequest,
  type APIRequestContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';
import { existsSync } from 'node:fs';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import { NAVIGATION_COPY } from '~/src/application/copy/shell.ts';
import { agentDuplicatePath } from '~/src/lib/agent-paths.ts';
import { AGENT_EDITOR_TOOL_PICKER_COPY } from '~/src/routes/agent-editor/agent-editor-tool-picker-copy.ts';
import { providerDisplayName } from '~/src/routes/settings/models/format-model.ts';
import { ACCESS_LOOKUP_MARKER } from './access-provider.ts';
import {
  addTools,
  agentDirectory,
  bureau,
  createAgentFile,
  faultCodeOf,
  newAgentModelField,
  openEveryPickerGroup,
  openToolPicker,
  readAgent,
  readCatalog,
  removeAgent,
} from './agent-support.ts';
import { RELEASE_NOTES_DESCRIPTION, RELEASE_NOTES_SKILLS } from './capabilities-states-stubs.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BARRIER_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { taskOfSession } from './task-support.ts';

const copy = AGENT_EDITOR_COPY.model;
const WIDTHS = [375, 1280] as const;
const PICKER_VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 375, height: 900 },
  { width: 1280, height: 900 },
  { width: 1920, height: 1080 },
] as const;
const LONG_SAVED_SOURCE_TOOL = 'e2e-petstore__list-everything-the-petstore-knows-about';
/** A real `bureau.skills.list` response shape with distinct scoped skill sources. */
const RELEASE_NOTES_SKILL = RELEASE_NOTES_SKILLS.skills[0];
if (RELEASE_NOTES_SKILL === undefined) throw new Error('expected the release-notes fixture skill');

const PICKER_SKILL_ROWS = [
  {
    key: 'personal/release-notes',
    title: 'Release notes',
    identifier: 'release-notes',
    description: RELEASE_NOTES_DESCRIPTION,
  },
  {
    key: 'workspace/writing-style',
    title: 'Writing style',
    identifier: 'writing-style',
    description: 'Applies the team writing style.',
  },
] as const;

const PICKER_SKILLS = {
  revision: 1,
  trustLocked: null,
  sources: [{ id: 'personal' }, { id: 'workspace' }],
  skills: [
    {
      ...RELEASE_NOTES_SKILL,
      source: { id: 'personal', kind: 'user', location: '/skills/personal', plugin: null },
    },
    {
      name: 'writing-style',
      description: 'Applies the team writing style.',
      source: { id: 'workspace', kind: 'project', location: '/skills/workspace', plugin: null },
      trust: 'trusted',
      trustReason: 'Listed in the configuration.',
      available: true,
      unavailableReason: null,
      allowedTools: [],
      tools: [],
    },
  ],
} as const;
const MARKDOWN_INSTRUCTIONS_EXAMPLE = `## Role
Use \`lookup-order\` to find customer purchases, explain status clearly, and never promise a refund before approval.

## Rules
Check the order first, state missing information plainly, protect private details, ask before risky actions, and offer a concise next step.`;

/** Proves an element's pixels are inside the browser's visible frame for a capture. */
async function expectInViewport(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const inViewport = await locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight;
  });
  expect(inViewport).toBe(true);
}

/** Answers one Bureau read in this capture fixture without changing the editor's catalog. */
async function answerOperation(
  page: Page,
  method: string,
  result: Record<string, unknown>,
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: unknown } | null;
    if (body?.method !== method) return route.fallback();
    await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result } });
  });
}

test('/agents/:agent/edit keeps the named heading while its definition loads (43h)', async ({
  page,
  request,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  const agentId = `e2e-editor-loading-${crypto.randomUUID()}`;
  const release = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  let created = false;
  await page.route('**/jsonrpc', async (route: Route) => {
    const call = route.request().postDataJSON() as { method?: string } | null;
    if (call?.method !== 'bureau.agents.catalog') return route.fallback();
    // The frame probe seeds only the saved name. Holding the editor's catalog read keeps its
    // named loading shell visible without racing unrelated definition reads.
    waiting.resolve();
    await release.promise;
    return route.fallback();
  });
  try {
    await createAgentFile(request, agentId, { name: 'Tool runner' });
    created = true;
    const navigation = page.goto(`/agents/${agentId}/edit`);
    void navigation.catch((error: unknown) => waiting.reject(error));
    await waiting.promise;
    await expect(
      page.getByRole('heading', { level: 1, name: AGENT_EDITOR_COPY.editHeading('Tool runner') }),
    ).toBeVisible();
    await expect(page.getByTestId('agent-loading')).toBeVisible();
    await expect(
      page.locator('[data-testid="agent-loading"] .cinder-skeleton-field-control'),
    ).toHaveCount(4);
    await captureForDesignReview(page, {
      route: '/agents/:agent/edit',
      state: 'loading agent',
      source: 'agent-editor.spec.ts',
    });
    release.resolve();
    await navigation;
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
  } finally {
    release.resolve();
    await page.unroute('**/jsonrpc');
    if (created) await removeAgent(request, agentId);
  }
});

for (const width of WIDTHS) {
  test(`/agents/new keeps Model visible while its catalog loads at ${width} pixels (42u)`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    const release = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    await page.route('**/jsonrpc', async (route: Route) => {
      const call = route.request().postDataJSON() as { method?: string } | null;
      if (call?.method !== 'bureau.agents.catalog') return route.fallback();
      waiting.resolve();
      await release.promise;
      return route.fallback();
    });
    try {
      const navigation = page.goto('/agents/new');
      void navigation.catch((error: unknown) => waiting.reject(error));
      await waiting.promise;
      const model = page.getByRole('combobox', { name: AGENT_EDITOR_COPY.modelLabel });
      await expect(model).toBeVisible();
      await expect(model).toHaveAttribute('aria-busy', 'true');
      await expect(model).toContainText('Loading models');
      await expect(page.getByRole('form')).toHaveCount(0);
      await expect(newAgentModelField(page)).toHaveCount(0);
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: `42u loading models at ${width}px`,
        source: 'agent-editor.spec.ts',
      });

      release.resolve();
      await navigation;
      await newAgentModelField(page).click();
      await expect(page.getByRole('option', { name: /Claude Sonnet 5/ })).toBeVisible();
    } finally {
      release.resolve();
      await page.unroute('**/jsonrpc');
    }
  });
}

for (const viewport of PICKER_VIEWPORTS) {
  test(`/agents/new captures the open tool and skill picker at ${viewport.width} pixels`, async ({
    page,
    request,
  }) => {
    await answerOperation(page, 'bureau.skills.list', PICKER_SKILLS);
    await resizeAndSettle(page, viewport);
    await page.goto('/agents/new');
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    const catalog = await readCatalog(request);
    await openToolPicker(page);
    const picker = page.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title });
    await expect(
      picker.getByRole('searchbox', { name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel }),
    ).toBeVisible();
    await expect(picker).toContainText(`0 of ${catalog.tools.length} tools chosen`);
    await expect(picker).toContainText('Built in');
    await expect(picker).toContainText('Skills');
    await expect(picker).toContainText('release-notes');
    await expect(
      picker.getByRole('searchbox', { name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel }),
    ).toHaveAttribute('placeholder', AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel);
    for (const skill of PICKER_SKILL_ROWS) {
      const row = picker.locator(`[data-skill="${skill.key}"]`);
      await expect(row.locator('.weft-tool-picker__skill-name')).toHaveText(`${skill.title} Skill`);
      await expect(row.locator('code')).toHaveText(skill.identifier);
      await expect(row.locator('.weft-tool-picker__skill-description')).toHaveText(
        skill.description,
      );
      await expect(row.locator('.weft-tool-picker__skill-asks')).toHaveText(
        `— ${AGENT_PAGE_COPY.access.skillAsks}`,
      );
    }
    await expect(picker.locator('[data-group="skills"]').getByRole('checkbox')).toHaveCount(0);
    if (viewport.width === 375 || viewport.width === 1280) {
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: 'tool and skill picker open',
        source: 'agent-editor.spec.ts',
        ready: async (current) =>
          expect(
            current.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title }),
          ).toBeVisible(),
      });
    }
  });
}

for (const viewport of PICKER_VIEWPORTS) {
  test(`/agents/new captures the pending and visible skill picker states at ${viewport.width} pixels`, async ({
    page,
  }) => {
    const release = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<void>();
    await page.route('**/jsonrpc', async (route: Route) => {
      const request = route.request().postDataJSON() as { method?: string; id?: unknown } | null;
      if (request?.method !== 'bureau.skills.list') return route.fallback();
      requested.resolve();
      await release.promise;
      await route.fulfill({ json: { jsonrpc: '2.0', id: request.id, result: PICKER_SKILLS } });
    });
    try {
      await resizeAndSettle(page, viewport);
      await page.goto('/agents/new');
      await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute(
        'data-state',
        'ready',
      );
      await openToolPicker(page);
      const picker = page.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title });
      const search = picker.getByRole('searchbox', {
        name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel,
      });
      await requested.promise;
      await expect(search).toBeVisible();
      // The search stays live while the read is pending and removes the 36 built-in rows so the
      // three delayed placeholders, rather than offscreen rows, are what the review captures.
      await search.fill('release-notes');
      const placeholders = picker.locator('.cinder-skeleton-list .cinder-skeleton-row');
      await expect(placeholders).toHaveCount(3);
      await expectInViewport(placeholders.first());
      await expectInViewport(placeholders.last());
      if (viewport.width === 375 || viewport.width === 1280) {
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: 'tool and skill picker loading',
          source: 'agent-editor.spec.ts',
          ready: async (current) => {
            const currentPicker = current.getByRole('dialog', {
              name: AGENT_EDITOR_TOOL_PICKER_COPY.title,
            });
            const currentSearch = currentPicker.getByRole('searchbox', {
              name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel,
            });
            const currentPlaceholders = currentPicker.locator(
              '.cinder-skeleton-list .cinder-skeleton-row',
            );
            await expect(currentSearch).toHaveValue('release-notes');
            await expect(currentPlaceholders).toHaveCount(3);
            await expectInViewport(currentPlaceholders.first());
            await expectInViewport(currentPlaceholders.last());
          },
        });
      }

      release.resolve();
      await expect(picker.locator('[data-skill="personal/release-notes"]')).toBeVisible();
      await search.fill('');
      // With this many tools only the first group is open; a person opens the saved source's.
      await openEveryPickerGroup(picker);

      const savedTools = picker.locator('fieldset[data-group="saved:e2e-petstore"]');
      await savedTools.scrollIntoViewIfNeeded();
      await expectInViewport(savedTools.locator('.weft-tool-picker__legend'));
      const longTool = savedTools.locator(`[data-tool="${LONG_SAVED_SOURCE_TOOL}"]`);
      // The checkbox is named by the tool's heading; the identifier shows once beside it in monospace.
      const checkbox = longTool.getByRole('checkbox');
      const label = longTool.locator('.cinder-form-field__label');
      await expect(label).not.toHaveText(LONG_SAVED_SOURCE_TOOL);
      const labelText = await label.textContent();
      await expect(checkbox).toHaveAccessibleName(labelText?.trim() ?? '');
      await expect(longTool.getByTestId('agent-picker-name')).toHaveText(LONG_SAVED_SOURCE_TOOL);
      await expect(checkbox).not.toBeChecked();
      await label.click();
      await expect(checkbox).toBeChecked();
      await checkbox.click();
      await expect(checkbox).not.toBeChecked();
      const { checkboxBox, labelBox } = await readBoxes(page, {
        checkboxBox: checkbox,
        labelBox: label,
      });
      const labelLineHeight = await label.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).lineHeight),
      );
      expect(
        Math.abs(checkboxBox.y + checkboxBox.height / 2 - (labelBox.y + labelLineHeight / 2)),
      ).toBeLessThanOrEqual(1);
      if (viewport.width === 375 || viewport.width === 1280) {
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: 'tool picker saved source',
          source: 'agent-editor.spec.ts',
          ready: async (current) => {
            const currentSavedTools = current
              .getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title })
              .locator('fieldset[data-group^="saved:"]')
              .first();
            await currentSavedTools.scrollIntoViewIfNeeded();
            await expectInViewport(currentSavedTools.locator('.weft-tool-picker__legend'));
          },
        });
      }

      const skills = picker.locator('[data-group="skills"]');
      await skills.scrollIntoViewIfNeeded();
      await expect(skills).toContainText('Release notes');
      await expect(skills).toContainText('release-notes');
      await expect(skills).toContainText('Writes release notes from merged changes.');
      await expect(skills).toContainText(AGENT_PAGE_COPY.access.skillAsks);
      await expectInViewport(skills.locator('[data-skill="personal/release-notes"]'));
      await expectInViewport(skills.locator('[data-skill="workspace/writing-style"]'));
      await expect(skills.getByRole('checkbox')).toHaveCount(0);
      if (viewport.width === 375 || viewport.width === 1280) {
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: 'tool and skill picker skills visible',
          source: 'agent-editor.spec.ts',
          ready: async (current) => {
            const visibleSkills = current.locator('[data-group="skills"]');
            await visibleSkills.scrollIntoViewIfNeeded();
            await expectInViewport(visibleSkills.locator('[data-skill="personal/release-notes"]'));
            await expectInViewport(visibleSkills.locator('[data-skill="workspace/writing-style"]'));
            await expect(visibleSkills.getByRole('checkbox')).toHaveCount(0);
          },
        });
      }
    } finally {
      release.resolve();
      await page.unroute('**/jsonrpc');
    }
  });
}

for (const width of WIDTHS) {
  test(`/agents/:agent/edit writes Markdown Instructions source with visible tokens at ${width} pixels`, async ({
    page,
    request,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    const agentId = `e2e-markdown-source-${crypto.randomUUID()}`;
    const initial = '## Role\nUse `lookup-order` before replying.';
    const updated = '## Role\nUse `issue-refund` only after approval.';
    let created = false;
    try {
      await createAgentFile(request, agentId, { name: 'Markdown source', instructions: initial });
      created = true;
      await page.goto(`/agents/${agentId}/edit`);
      await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute(
        'data-state',
        'ready',
      );

      const instructions = page.getByRole('textbox', { name: AGENT_EDITOR_COPY.instructionsLabel });
      await expect(instructions).toHaveValue(initial);
      const heading = page.locator('[data-markdown-source-token="heading"]');
      const code = page.locator('[data-markdown-source-token="code"]');
      const backdrop = page.locator('.markdown-editor-source-highlight');
      await expect(heading).toHaveText('Role');
      await expect(code).toHaveText('lookup-order');
      const [headingColor, codeColor] = await Promise.all([
        heading.evaluate((element) => getComputedStyle(element).color),
        code.evaluate((element) => getComputedStyle(element).color),
      ]);
      expect(headingColor).not.toBe(codeColor);
      const { backdrop: backdropBox, instructions: instructionsBox } = await readBoxes(page, {
        backdrop,
        instructions,
      });
      expect(backdropBox.x).toBeCloseTo(instructionsBox.x, 1);
      expect(backdropBox.y).toBeCloseTo(instructionsBox.y, 1);
      expect(backdropBox.width).toBeCloseTo(instructionsBox.width, 1);
      expect(backdropBox.height).toBeCloseTo(instructionsBox.height, 1);
      const paint = await instructions.evaluate((textarea) => {
        const surface = textarea.closest('.markdown-editor-surface');
        if (surface === null) throw new Error('Source highlight surface is absent.');
        const highlight = surface.querySelector<HTMLElement>('.markdown-editor-source-highlight');
        if (highlight === null) throw new Error('Source highlight backdrop is absent.');
        const textareaStyle = getComputedStyle(textarea);
        const surfaceStyle = getComputedStyle(surface);
        const highlightStyle = getComputedStyle(highlight);
        const number = (value: string): number => Number.parseFloat(value) || 0;
        return {
          background: textareaStyle.backgroundColor,
          surfaceDisplay: surfaceStyle.display,
          surfacePosition: surfaceStyle.position,
          textareaZIndex: textareaStyle.zIndex,
          highlightZIndex: highlightStyle.zIndex,
          textareaContentWidth:
            textarea.clientWidth -
            number(textareaStyle.paddingLeft) -
            number(textareaStyle.paddingRight),
          highlightContentWidth:
            highlight.clientWidth -
            number(highlightStyle.paddingLeft) -
            number(highlightStyle.paddingRight),
        };
      });
      expect(paint.background).toBe('rgba(0, 0, 0, 0)');
      expect(paint.surfaceDisplay).toBe('flex');
      expect(paint.surfacePosition).toBe('relative');
      expect(paint.textareaZIndex).toBe('1');
      expect(paint.highlightZIndex).toBe('0');
      expect(paint.highlightContentWidth).toBeCloseTo(paint.textareaContentWidth, 1);
      await captureForDesignReview(page, {
        route: '/agents/:agent/edit',
        state: 'Markdown Instructions source tokens',
        source: 'agent-editor.spec.ts',
      });

      await instructions.fill(
        Array.from(
          { length: 24 },
          (_line, index) =>
            `Use \`lookup-order-${index}-${'detail '.repeat(16)}\` before replying.`,
        ).join('\n'),
      );
      const sourceScroll = await instructions.evaluate((textarea) => {
        const highlight = textarea
          .closest('.markdown-editor-surface')
          ?.querySelector<HTMLElement>('.markdown-editor-source-highlight');
        if (highlight === null || highlight === undefined)
          throw new Error('Source highlight surface is absent.');
        textarea.scrollTop = textarea.scrollHeight;
        textarea.dispatchEvent(new Event('scroll', { bubbles: true }));
        const textareaStyle = getComputedStyle(textarea);
        const highlightStyle = getComputedStyle(highlight);
        const number = (value: string): number => Number.parseFloat(value) || 0;
        return {
          highlightContentWidth:
            highlight.clientWidth -
            number(highlightStyle.paddingLeft) -
            number(highlightStyle.paddingRight),
          highlightScrollTop: highlight.scrollTop,
          textareaContentWidth:
            textarea.clientWidth -
            number(textareaStyle.paddingLeft) -
            number(textareaStyle.paddingRight),
          textareaScrollTop: textarea.scrollTop,
        };
      });
      expect(sourceScroll.textareaScrollTop).toBeGreaterThan(0);
      expect(sourceScroll.highlightScrollTop).toBe(sourceScroll.textareaScrollTop);
      expect(sourceScroll.highlightContentWidth).toBeCloseTo(sourceScroll.textareaContentWidth, 1);

      await instructions.fill(updated);
      await expect(code).toHaveText('issue-refund');
      await page.getByRole('button', { name: AGENT_EDITOR_COPY.saveAction }).click();
      await expect(page).toHaveURL(new RegExp(`/agents/${agentId}$`));
      const saved = await readAgent(request, agentId);
      expect(saved.definition?.instructions).toBe(updated);
    } finally {
      if (created) await removeAgent(request, agentId);
    }
  });
}

for (const width of WIDTHS) {
  test(`/agents/new shows the 41-word Markdown Instructions source at ${width} pixels`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/agents/new');
    const instructions = page.getByRole('textbox', { name: AGENT_EDITOR_COPY.instructionsLabel });
    await instructions.fill(MARKDOWN_INSTRUCTIONS_EXAMPLE);
    const section = instructions.locator(
      'xpath=ancestor::section[contains(@class, "cinder-form-section")]',
    );
    const title = section.locator('.cinder-form-section__title');
    const meta = section.locator('.cinder-form-section__meta');
    await instructions.scrollIntoViewIfNeeded();
    await expect(meta).toHaveText('Markdown, 41 words');
    await expect(page.locator('[data-markdown-source-token="heading"]')).toHaveText([
      'Role',
      'Rules',
    ]);
    await expect(page.locator('[data-markdown-source-token="code"]')).toHaveText('lookup-order');
    await expect(meta).toBeInViewport();
    await expect(instructions).toBeInViewport();
    const {
      meta: metaBox,
      section: sectionBox,
      title: titleBox,
    } = await readBoxes(page, {
      meta,
      section,
      title,
    });
    expect(metaBox.x + metaBox.width).toBeCloseTo(sectionBox.x + sectionBox.width, 1);
    expect(metaBox.y + metaBox.height).toBeLessThanOrEqual(titleBox.y + titleBox.height + 1);
    await captureForDesignReview(page, {
      route: '/agents/new',
      state: '41-word Markdown Instructions source',
      source: 'agent-editor.spec.ts',
    });
  });
}

for (const width of WIDTHS) {
  test.describe(`the model field at ${width} pixels`, () => {
    test.beforeEach(async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
    });

    test('groups models by provider and disables a provider that is not connected', async ({
      page,
      request,
      checkA11y,
    }) => {
      const response = await request.get('/host/providers');
      expect(response.ok()).toBe(true);
      const host = (await response.json()) as { providers: { name: string; hasKey: boolean }[] };
      const unconnected = host.providers.filter((provider) => !provider.hasKey);
      // The home connects `anthropic` alone, so this spec has a provider to look at.
      expect(unconnected.length).toBeGreaterThan(0);

      await page.goto('/agents/new');
      const model = newAgentModelField(page);
      await expect(model).toBeVisible();
      // A fresh agent requires an explicit choice; opening the blank field lists every option.
      await model.click();
      await expect(model).not.toContainText('Claude Sonnet 5');
      // The keys go to the search field of the open list, which a picker has.
      const search = page.getByRole('combobox', { name: copy.searchPlaceholder });

      await expect(page.locator('.cinder-_option-group__label').first()).toHaveText('Anthropic');
      for (const provider of unconnected) {
        const option = page.getByRole('option', {
          name: copy.notConnected(providerDisplayName(provider.name)),
        });
        await expect(option).toHaveAttribute('aria-disabled', 'true');
      }
      // The listbox the field controls is the scroller: it holds more than it shows.
      const listbox = page.getByRole('listbox');
      const scrolls = await listbox.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      );
      expect(scrolls).toBe(true);
      // The list is open with disabled rows in it; a scrolling list must be reachable by keyboard.
      await checkA11y('the model list open with providers that are not connected');

      // The arrow keys stop on a provider that is not connected, so the list scrolls to it by
      // keyboard and its reason can be read; they do not skip it.
      const first = unconnected[0];
      if (first === undefined) throw new Error('Expected a provider that is not connected.');
      const disabledOption = page.getByRole('option', {
        name: copy.notConnected(providerDisplayName(first.name)),
      });
      const disabledId = await disabledOption.getAttribute('id');
      // The model list's options only: the default effort select below holds options of its own.
      const optionIds = await page
        .getByRole('listbox')
        .getByRole('option')
        .evaluateAll((rows) => rows.map((row) => row.id));
      const steps = optionIds.indexOf(disabledId ?? '');
      expect(steps).toBeGreaterThan(0);
      await search.press('Home');
      for (let step = 0; step < steps; step += 1) await search.press('ArrowDown');
      await expect(search).toHaveAttribute('aria-activedescendant', disabledId ?? '');
      await expect(disabledOption).toBeInViewport();
      // Enter on it chooses nothing and leaves the list open.
      await search.press('Enter');
      await expect(model).toHaveAttribute('aria-expanded', 'true');
      await expect(model).not.toContainText('Claude Sonnet 5');

      // Pressing a provider that is not connected chooses nothing.
      await disabledOption.click({ force: true });
      await page.keyboard.press('Escape');
      await expect(model).not.toContainText('Claude Sonnet 5');

      // The line under the field links to the page that connects a provider.
      const hint = page.getByTestId('agent-model-unconnected');
      await expect(hint).toContainText(
        copy.unconnectedLead(unconnected.map(label)).split(' in')[0]!,
      );
      await hint.getByRole('link', { name: copy.settingsLink }).click();
      await expect(page).toHaveURL(/\/settings\/models$/);
    });

    test('keeps the model list inside a short screen', async ({ page }) => {
      await resizeAndSettle(page, { width, height: 240 });
      await page.goto('/agents/new');
      await newAgentModelField(page).click();
      const box = await page.getByRole('listbox').boundingBox();
      expect(box).not.toBeNull();
      // The docked sheet hangs from the bottom edge, so a panel taller than the screen would push
      // its first rows above it, out of reach. (The anchored panel places itself by the field.)
      if (width < 768) expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect(box?.height ?? Infinity).toBeLessThanOrEqual(240);
    });

    test('/agents/new new-agent model display names filter and show the chosen model abilities', async ({
      page,
    }) => {
      await page.goto('/agents/new');
      const abilities = page.getByTestId('agent-model-abilities');
      await expect(abilities).toBeHidden();

      const model = newAgentModelField(page);
      await model.click();
      await page.getByRole('combobox', { name: copy.searchPlaceholder }).fill('claude haiku 4.5');
      const option = page.getByRole('option', { name: /^Claude Haiku 4\.5/ });
      await expect(option).toBeVisible();
      await expect(page.getByRole('option', { name: /^Claude Sonnet 5(?:,|$)/ })).toHaveCount(0);
      if (width === 375) {
        const navigation = page.getByRole('navigation', { name: NAVIGATION_COPY.tabBar });
        const listbox = page.getByRole('listbox');
        await expect(navigation).toBeVisible();
        await navigation.getByRole('button', { name: NAVIGATION_COPY.moreTab }).click({
          trial: true,
        });
        const { dock, panel } = await readBoxes(page, { dock: navigation, panel: listbox });
        expect(panel.y + panel.height).toBeLessThanOrEqual(dock.y);
      }
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: '/agents/new model display names, filtered picker',
        source: 'agent-editor.spec.ts',
      });
      await option.click();
      await expect(model).toContainText('Claude Haiku 4.5');
      await expect(abilities).toBeVisible();
      await expect(abilities).toContainText('200K context');
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: '/agents/new model display name selected',
        source: 'agent-editor.spec.ts',
      });
    });

    test('/agents/new requires a model and shows the catalog-declared class once chosen', async ({
      page,
    }) => {
      await page.goto('/agents/new');
      const model = newAgentModelField(page);
      await expect(model).not.toContainText('Claude Sonnet 5');
      await page.getByRole('button', { name: AGENT_EDITOR_COPY.createAction }).click();
      await expect(page.getByText(AGENT_EDITOR_COPY.newAgent.modelRequired)).toBeVisible();
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: '/agents/new 42m explicit model selection required',
        source: 'agent-editor.spec.ts',
      });
      // The words in each box sit on its middle: the model's placeholder in its own field, and
      // "Change ID" beside the Name field rather than up at its label.
      const offCentre = await page.evaluate(() => {
        const middle = (selector: string) => {
          const box = document.querySelector(selector)!.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        const words = document.createRange();
        words.selectNodeContents(
          document.querySelector('#agent-model .cinder-combobox__trigger-value')!,
        );
        const line = words.getBoundingClientRect();
        const change = '[data-testid="agent-identifier"] button';
        const name = document.querySelector('#agent-name')!.getBoundingClientRect();
        words.selectNodeContents(document.querySelector(change)!);
        return {
          placeholder: Math.abs(line.top + line.height / 2 - middle('#agent-model')),
          // In one column the button is under the field instead, its words on the field's edge.
          changeIdentifier:
            document.querySelector(change)!.getBoundingClientRect().left >= name.right
              ? Math.abs(middle(change) - middle('#agent-name'))
              : Math.abs(words.getBoundingClientRect().left - name.left),
        };
      });
      expect(offCentre.placeholder).toBeLessThanOrEqual(1);
      expect(offCentre.changeIdentifier).toBeLessThanOrEqual(2);
      await model.click();
      await page.getByRole('option', { name: /^Claude Sonnet 5(?:,|$)/ }).click();
      const abilities = page.getByTestId('agent-model-abilities');
      await expect(model).toContainText('Claude Sonnet 5, Anthropic');
      await expect(abilities).toHaveText('Balanced, tools, images, 1M context');
      await expect(page.getByTestId('agent-model-not-listed').getByRole('link')).toHaveAttribute(
        'href',
        '/settings/models',
      );
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: '/agents/new 41h model class and compact abilities',
        source: 'agent-editor.spec.ts',
      });
    });

    test('offers the chosen model’s efforts, and clears one the next model cannot do', async ({
      page,
      checkA11y,
    }) => {
      const effort = page.getByLabel(AGENT_EDITOR_COPY.effort.label);
      await page.goto('/agents/new');
      const model = newAgentModelField(page);
      await expect(model).toBeVisible();
      await expect(effort).toBeVisible();
      const { picker, select } = await readBoxes(page, { picker: model, select: effort });
      if (width >= 768) {
        expect(select.x).toBeGreaterThanOrEqual(picker.x + picker.width);
        expect(Math.abs(picker.y - select.y)).toBeLessThanOrEqual(1);
      } else {
        expect(Math.abs(picker.x - select.x)).toBeLessThanOrEqual(1);
        expect(select.y).toBeGreaterThanOrEqual(picker.y + picker.height);
      }
      await model.click();
      await page.getByRole('option', { name: /^Claude Sonnet 5(?:,|$)/ }).click();
      await expect(effort.locator('option')).toHaveText([
        'None',
        'Low',
        'Medium',
        'High',
        'Extra high',
        'Maximum',
      ]);
      await effort.selectOption('max');
      await checkA11y('the default effort chosen');

      await model.click();
      await page.getByRole('option', { name: /^Claude Haiku 4\.5/ }).click();
      await expect(model).toContainText('Claude Haiku 4.5');
      await expect(effort).toHaveValue('');
      await expect(effort).toBeDisabled();
      await expect(page.getByText(AGENT_EDITOR_COPY.effort.notSupportedByModel)).toBeVisible();
      await expect(page.getByTestId('agent-effort-notice')).toContainText(
        AGENT_EDITOR_COPY.effort.cleared('Maximum', 'anthropic/claude-haiku-4-5'),
      );
      await checkA11y('the default effort cleared by a model that cannot do it');
    });
  });
}

function label(provider: { name: string }): string {
  return providerDisplayName(provider.name);
}

/*
 * Try it and Duplicate (COR-1965), against the real host.
 *
 * Try it chats with the form as it stands, saved or not, through `bureau.agents.try` (COR-1911). It
 * writes no agent file and no memory, leaves the chat out of the chat list, and ends the chat (the
 * Bureau deletes its context, and the agent with it) on Reset and when the page is left. At the
 * suite's desktop width it is a panel always open beside the form (row 41n). Duplicate fills the form for a new agent from a built-in agent, to be named and created as a
 * file the person can edit; a name that is taken is refused. The host's provider stub answers, so
 * the tried agent really replies.
 */

const words = AGENT_EDITOR_COPY;
const STUB_REPLY = 'This reply comes from the end-to-end provider stub.';

/** Identifiers this file's specs create, removed after each spec. */
const created = new Set<string>();

test.afterEach(async ({ request }) => {
  for (const id of created) await removeAgent(request, id);
  created.clear();
});

/** The trial chats that existed before the running spec, which may outlive it. */
let trialsBefore = new Set<string>();

test.beforeEach(async ({ request }) => {
  const rows = await chatRows(request, 'try');
  trialsBefore = new Set(rows.map((row) => row.id));
});

test('/agents/:agent/edit stages and saves a saved agent ID change with its authorized impact preview at supported widths', async ({
  page,
  request,
}) => {
  for (const viewport of [
    { width: 375, height: 812 },
    { width: 1280, height: 900 },
  ]) {
    const sourceId = `e2e-saved-id-source-${crypto.randomUUID()}`;
    const targetId = `e2e-saved-id-target-${crypto.randomUUID()}`;
    created.add(sourceId);
    await createAgentFile(request, sourceId, { name: 'Saved ID rename witness' });
    await resizeAndSettle(page, viewport);
    await page.goto(`/agents/${sourceId}/edit`);
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');

    await page.getByRole('button', { name: words.edit.changeIdAction }).click();
    const dialog = page.getByRole('dialog', {
      name: words.edit.changeIdTitle('Saved ID rename witness'),
    });
    await dialog.getByRole('textbox', { name: words.edit.newIdLabel }).fill(targetId);
    await expect(dialog.getByTestId('agent-rename-impact')).toHaveText(
      words.edit.renameImpact.noRewrites,
    );
    await expect(dialog.getByRole('button', { name: words.edit.changeIdAction })).toBeEnabled();
    await captureForDesignReview(page, {
      route: '/agents/:agent/edit',
      state: `saved ID change confirmation (${viewport.width}px)`,
      source: 'agent-editor.spec.ts',
      ready: async (current) =>
        expect(
          current.getByRole('dialog', {
            name: words.edit.changeIdTitle('Saved ID rename witness'),
          }),
        ).toBeVisible(),
    });

    await dialog.getByRole('button', { name: words.edit.changeIdAction }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/agents/${sourceId}/edit$`));
    await expect(page.getByTestId('agent-pending-identifier')).toContainText(targetId);
    const sourceAfterChange = await readAgent(request, sourceId);
    expect(sourceAfterChange.id).toBe(sourceId);

    await page.getByRole('button', { name: words.saveAction }).click();
    await expect(page).toHaveURL(new RegExp(`/agents/${targetId}$`));
    created.delete(sourceId);
    created.add(targetId);
    expect(await faultCodeOf(request, sourceId)).toBe('NotFound');
    const renamedAgent = await readAgent(request, targetId);
    expect(renamedAgent.id).toBe(targetId);
  }
});

// A trial chat ends on Reset and when the page is left. A spec that starts one and leaves it
// running fails here, and its chat is deleted so the next spec starts clean. The page is still
// open at this point: the runner's own teardown closes the browser context without letting the
// `pagehide` delete reach the host, so a spec must end its trial itself.
test.afterEach(async ({ request }) => {
  const rows = await chatRows(request, 'try');
  const left = rows.filter((row) => !trialsBefore.has(row.id));
  for (const row of left) await bureau(request, 'bureau.contexts.delete', { contextId: row.id });
  expect(
    left.map((row) => row.id),
    'every trial chat a spec starts has ended',
  ).toEqual([]);
});

type ChatRow = { id: string; origin: string; agentName: string };

/** The chats the Bureau lists: every one the chat list shows, or only those of an `origin`. */
async function chatRows(request: APIRequestContext, origin?: string): Promise<ChatRow[]> {
  const answer = await bureau(
    request,
    'bureau.contexts.list',
    origin === undefined ? {} : { origin },
  );
  expect(answer.fault).toBeUndefined();
  return (answer.result as { contexts: ChatRow[] }).contexts;
}

/** The wire fault code reading a chat answers with, or `undefined` while it reads. */
async function chatFault(request: APIRequestContext, contextId: string) {
  const answer = await bureau(request, 'bureau.contexts.get', { contextId });
  return answer.fault?.code;
}

/** The ids of the agents the Bureau lists, files and code. */
async function agentIds(request: APIRequestContext): Promise<string[]> {
  const answer = await bureau(request, 'bureau.agents.definitions.list', { limit: 100 });
  expect(answer.fault).toBeUndefined();
  return (answer.result as { agents: { id: string }[] }).agents.map((agent) => agent.id);
}

/** The Try it panel beside the form. */
function drawer(page: Page) {
  return page.getByTestId('agent-try-panel');
}

/** Starts a chat with `message` from the Try it panel on the open editor. */
async function startTrial(page: Page, message: string): Promise<string> {
  await drawer(page).getByRole('textbox', { name: 'Message' }).fill(message);
  await drawer(page).getByRole('button', { name: /^Send/ }).click();
  await expect(drawer(page).getByRole('region', { name: words.try.chatLabel })).toBeVisible();
  const contextId = await page.getByTestId('agent-try').getAttribute('data-context-id');
  expect(contextId).toBeTruthy();
  return contextId ?? '';
}

/** The closed tablet capture starts only after the editor header is ready to use. */
async function closedTryItReady(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'New agent', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: words.try.action })).toBeVisible();
}

/** Selects the normal host's declared Balanced model for a new-agent trial. */
async function chooseTrialModel(page: Page): Promise<void> {
  await newAgentModelField(page).click();
  await page.getByRole('option', { name: /^Claude Sonnet 5(?:,|$)/ }).click();
}

/**
 * Opens a saved agent whose tool always asks first, starts a trial that calls it, and waits until
 * the trial is parked on the approval. Answers the trial's context.
 */
async function parkTrial(page: Page, request: APIRequestContext, id: string): Promise<string> {
  created.add(id);
  await createAgentFile(request, id, {
    name: 'Try parked approval',
    tools: ['demo:lookup-order'],
    approvals: { 'demo:lookup-order': 'always' },
  });
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`/agents/${id}/edit`);
  await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
  const contextId = await startTrial(page, `${ACCESS_LOOKUP_MARKER} Find order-1001`);
  await expect(drawer(page).getByRole('button', { name: /^Approve\b/ })).toBeVisible();
  expect(await chatFault(request, contextId)).toBeUndefined();
  return contextId;
}

test.describe('Try it ends a chat parked on an approval', () => {
  test('when the editor is left in the app', async ({ page, request }) => {
    const contextId = await parkTrial(page, request, 'try-parked-leave');
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Agents', exact: true })
      .click();
    await expect(page).toHaveURL(/\/agents$/);
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
  });

  test('when Stop was clicked and the editor is then left', async ({ page, request }) => {
    const contextId = await parkTrial(page, request, 'try-parked-stop-leave');
    const stop = drawer(page).getByRole('button', { name: 'Stop generating' });
    await stop.click();
    await expect(stop).toBeHidden();
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Agents', exact: true })
      .click();
    await expect(page).toHaveURL(/\/agents$/);
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
  });

  test('when the page is reloaded', async ({ page, request }) => {
    const contextId = await parkTrial(page, request, 'try-parked-reload');
    await page.reload();
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
  });

  test('when the page is closed', async ({ page, request }) => {
    const contextId = await parkTrial(page, request, 'try-parked-close');
    await page.close();
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
  });
});

test.describe('Try it', () => {
  test('/agents/:agent/edit shows Stop while a Try it approval is parked (43g)', async ({
    page,
    request,
  }) => {
    const id = 'try-stop-approval';
    created.add(id);
    await createAgentFile(request, id, {
      name: 'Try Stop approval',
      tools: ['demo:lookup-order'],
      approvals: { 'demo:lookup-order': 'always' },
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`/agents/${id}/edit`);
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');

    const contextId = await startTrial(page, `${ACCESS_LOOKUP_MARKER} Find order-1001`);

    const panel = drawer(page);
    await expect(panel.getByRole('button', { name: /^Approve\b/ })).toBeVisible();
    const stop = panel.getByRole('button', { name: 'Stop generating' });
    await expect(stop).toBeVisible();
    await captureForDesignReview(page, {
      route: '/agents/:agent/edit',
      state: 'parked Try it approval',
      source: 'agent-editor.spec.ts',
    });

    const canceled = Promise.withResolvers<{ readonly status: number; readonly runId: string }>();
    page.on('response', (response) => {
      const match = /\/runs\/([^/]+)\/cancel$/.exec(new URL(response.url()).pathname);
      if (match?.[1] !== undefined) {
        canceled.resolve({ status: response.status(), runId: decodeURIComponent(match[1]) });
      }
    });
    await stop.click();

    const cancel = await canceled.promise;
    expect(cancel.status).toBe(200);
    await expect
      .poll(async () => {
        const task = await taskOfSession(request, contextId);
        expect(task.id).toBe(cancel.runId);
        return task.status;
      })
      .toBe('canceled');
    await expect(panel.getByRole('button', { name: /^Approve\b/ })).toBeHidden();
    await expect(stop).toBeHidden();

    // A stopped trial is still a chat until it ends: Reset deletes it.
    await panel.getByRole('button', { name: words.try.startOver }).click();
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
  });

  test('chats with the unsaved draft, writes no file or memory, and ends the chat on Reset', async ({
    page,
    request,
    checkA11y,
  }) => {
    const before = await agentIds(request);
    const chatsBefore = await chatRows(request);
    const triedBefore = await chatRows(request, 'try');
    await page.goto('/agents/new');
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    // Nothing here is saved: a name and instructions typed into a new agent.
    await page.getByRole('textbox', { name: /^Name/ }).fill('Trial agent');
    await page.getByRole('textbox', { name: /^Instructions/ }).fill('Answer in one word.');
    await chooseTrialModel(page);

    const contextId = await startTrial(page, 'Hello draft');

    // The tried agent replies, and a follow-up reaches it too.
    const region = drawer(page).getByRole('region', { name: words.try.chatLabel });
    await expect(region.getByText(STUB_REPLY)).toBeVisible();
    await checkA11y('the trial chat in the Try it panel');
    await region.getByRole('textbox').fill('And again');
    await region.getByRole('textbox').press('Enter');
    await expect(region.getByText(STUB_REPLY)).toHaveCount(2);

    // It is a throwaway chat under a name that is in no catalog.
    const context = await bureau(request, 'bureau.contexts.get', { contextId });
    expect(context.result).toMatchObject({ origin: 'try' });
    const agentName = (context.result as { agentName: string }).agentName;
    expect(agentName.startsWith('try:')).toBe(true);
    const tried = await chatRows(request, 'try');
    const known = new Set(triedBefore.map((row) => row.id));
    expect(tried.map((row) => row.id).filter((id) => !known.has(id))).toEqual([contextId]);
    // The chat list does not show it, and nothing was saved: no file, no agent, no memory.
    const chatsNow = await chatRows(request);
    expect(chatsNow.map((row) => row.id)).toEqual(chatsBefore.map((row) => row.id));
    expect(await agentIds(request)).toEqual(before);
    expect(await faultCodeOf(request, 'trial-agent')).toBe('NotFound');
    const directory = await agentDirectory(request);
    expect(existsSync(`${directory}/trial-agent.md`)).toBe(false);
    const memories = await bureau(request, 'bureau.memory.list', { agentId: agentName });
    expect(
      memories.fault !== undefined ||
        (memories.result as { memories: unknown[] }).memories.length === 0,
    ).toBe(true);

    // Reset ends the chat: its context is deleted, the panel is back at its composer, and the page
    // is as it was.
    await drawer(page).getByRole('button', { name: words.try.startOver }).click();
    await expect(drawer(page).getByRole('region', { name: words.try.chatLabel })).toBeHidden();
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
    expect(await chatRows(request, 'try')).toEqual(triedBefore);
    expect(new URL(page.url()).pathname).toBe('/agents/new');
  });

  // With reduced motion the dialog is gone too soon to show this.
  test('leaving by Settings through the dialog puts no focus on that page, with motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/agents/new');
    await page.locator('#agent-name').fill('Left behind');
    await page
      .getByTestId('agent-model-unconnected')
      .getByRole('link', { name: copy.settingsLink })
      .focus();
    await page.keyboard.press('Enter');
    const leave = page.getByRole('dialog', { name: words.newAgent.leave.title });
    await leave.getByRole('button', { name: words.newAgent.leave.discard }).focus();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/settings\/models$/);
    await expect(leave).toHaveCount(0);
    await page.evaluate(async () => {
      for (let count = 0; count < 4; count += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    });
    await expect(page.locator('body')).toBeFocused();
  });

  test('ends the chat when the page is left', async ({ page, request }) => {
    const triedBefore = await chatRows(request, 'try');
    await page.goto('/agents');
    await page.getByRole('link', { name: words.newAction }).first().click();
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    await chooseTrialModel(page);
    const contextId = await startTrial(page, 'Hello');
    expect(await chatFault(request, contextId)).toBeUndefined();

    // The breadcrumb's Agents link leaves the editor, which unmounts with its chat.
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Agents', exact: true })
      .click();
    const leave = page.getByRole('dialog', { name: words.newAgent.leave.title });
    await expect(leave).toContainText(words.newAgent.leave.description(['Model']));
    await leave.getByRole('button', { name: words.newAgent.leave.discard }).click();
    await expect(page).toHaveURL(/\/agents$/);
    await expect.poll(() => chatFault(request, contextId)).toBe('NotFound');
    expect(await chatRows(request, 'try')).toEqual(triedBefore);
  });

  test('says why a definition with a tool a trial may not have cannot be tried, and starts no chat', async ({
    page,
    request,
  }) => {
    // A trial may not schedule work, write memory or delegate: it is refused by the tool's name.
    const refused = 'bureau:workflows-create';
    const catalog = await readCatalog(request);
    test.skip(
      !catalog.tools.some((tool) => tool.name === refused),
      `this host does not offer ${refused}`,
    );
    const triedBefore = await chatRows(request, 'try');
    await page.goto('/agents/new');
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    await chooseTrialModel(page);
    await addTools(page, [refused]);

    await drawer(page).getByRole('textbox', { name: 'Message' }).fill('Hello');
    await drawer(page).getByRole('button', { name: /^Send/ }).click();
    await expect(page.getByTestId('agent-try-failure')).toContainText(refused);
    expect(await chatRows(request, 'try')).toEqual(triedBefore);
  });

  test('/agents/new: the form keeps half the room beside Try it at 200% text', async ({ page }) => {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto('/agents/new');
    await expect(drawer(page)).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const { form, panel } = await readBoxes(page, {
      form: page.locator('.weft-agent-editor__form'),
      panel: drawer(page),
    });
    expect(form.width).toBeGreaterThanOrEqual(panel.width);
  });

  test('/agents/new: at 800px opens Try it as a small right sheet', async ({ page }) => {
    await resizeAndSettle(page, { width: 800, height: 900 });
    await page.goto('/agents/new');
    await closedTryItReady(page);
    await captureForDesignReview(page, {
      route: '/agents/new',
      state: '800px Try it trigger, connected closed',
      source: 'agent-editor.spec.ts',
      ready: closedTryItReady,
    });
    await page.getByRole('button', { name: words.try.action }).click();

    const sheet = page.getByRole('dialog', { name: words.try.title });
    const panel = sheet.locator('.cinder-drawer__panel');
    await expect(panel).toHaveAttribute('data-cinder-placement', 'right');
    await expect(panel).toHaveAttribute('data-cinder-size', 'sm');
    await expect(panel).toHaveCSS('width', '360px');
    await captureForDesignReview(page, {
      route: '/agents/new',
      state: '800px Try it right sheet',
      source: 'agent-editor.spec.ts',
    });
  });

  test('/agents/new: at 375px opens Try it as a bottom sheet', async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto('/agents/new');
    await closedTryItReady(page);
    await page.getByRole('button', { name: words.try.action }).click();

    await expect(
      page.getByRole('dialog', { name: words.try.title }).locator('.cinder-drawer__panel'),
    ).toHaveAttribute('data-cinder-placement', 'bottom');
    await captureForDesignReview(page, {
      route: '/agents/new',
      state: '375px Try it bottom sheet',
      source: 'agent-editor.spec.ts',
    });
  });
});

test.describe('Duplicate', () => {
  test('copies a built-in agent into an editable file agent, and refuses a name that is taken', async ({
    page,
    request,
  }) => {
    created.add('single-model-copy');
    await page.goto('/agents/single-model');
    await page.getByRole('link', { name: AGENT_PAGE_COPY.duplicate }).click();

    // The form for a new agent, filled from the built-in agent, with nothing written yet.
    await expect(page).toHaveURL(/\/agents\/new\?from=single-model$/);
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    await expect(page.getByTestId('agent-copied-from')).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^Name/ })).toHaveValue(
      words.copyName('single-model'),
    );
    await expect(page.getByRole('textbox', { name: /^Identifier/ })).toHaveValue(
      'single-model-copy',
    );
    expect(await faultCodeOf(request, 'single-model-copy')).toBe('NotFound');

    await page.getByRole('button', { name: words.createAction }).click();
    await expect(page).toHaveURL(/\/agents\/single-model-copy$/);

    // A file agent now, with what the built-in agent stated about itself.
    const detail = await readAgent(request, 'single-model-copy');
    expect(detail).toMatchObject({ source: 'file', state: 'ready' });
    expect(detail.definition).toMatchObject({
      name: words.copyName('single-model'),
      a2a: false,
    });
    // And an editable one: its page offers Edit, and the editor opens on it.
    await page.getByRole('link', { name: words.editAction }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: words.editHeading('single-model copy') }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: words.saveAction })).toBeVisible();

    // The same copy again is refused: the identifier is taken, and nothing else is written.
    await page.goto('/agents/new?from=single-model');
    await expect(page.locator('[data-view="agent-editor"]')).toHaveAttribute('data-state', 'ready');
    await page.getByRole('button', { name: words.createAction }).click();
    await expect(page.getByText(words.identifierTaken('single-model-copy'))).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/agents/new');
  });

  test('keeps a file agent’s approvals and budgets in the copy', async ({ page, request }) => {
    created.add('approvals-source');
    created.add('approvals-source-copy');
    const made = await bureau(request, 'bureau.agents.definitions.create', {
      id: 'approvals-source',
      definition: {
        name: 'Approvals source',
        description: 'Has approvals and budgets',
        model: 'anthropic/claude-sonnet-5',
        tools: ['demo:lookup-order'],
        card: [],
        limits: { steps: 12, cost: { run: 2 } },
        approvals: { 'demo:lookup-order': 'always' },
        instructions: 'Ask first.',
      },
    });
    expect(made.fault).toBeUndefined();

    // A file agent's page offers Edit, not Duplicate (COR-2020: Duplicate is for an agent that
    // cannot be edited here), so its copy is made from Duplicate's own address.
    await page.goto('/agents/approvals-source');
    await expect(
      page.getByTestId('agent-header').getByRole('link', { name: AGENT_EDITOR_COPY.editAction }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: AGENT_PAGE_COPY.duplicate })).toHaveCount(0);
    await page.goto(agentDuplicatePath('approvals-source'));
    await expect(page.getByRole('textbox', { name: /^Identifier/ })).toHaveValue(
      'approvals-source-copy',
    );
    await page.getByRole('button', { name: words.createAction }).click();
    await expect(page).toHaveURL(/\/agents\/approvals-source-copy$/);

    const detail = await bureau(request, 'bureau.agents.definitions.get', {
      id: 'approvals-source-copy',
    });
    expect(detail.result).toMatchObject({
      definition: {
        limits: { steps: 12, cost: { run: 2 } },
        approvals: { 'demo:lookup-order': 'always' },
        instructions: 'Ask first.',
      },
    });
  });
});

test('/agents/:agent/edit adds a reference document without dropping unsaved edits (41j, 41t)', async ({
  page,
  request,
}) => {
  const id = `e2e-reference-${crypto.randomUUID()}`;
  const filename = 'Shipping zones.txt';
  const route = `/agents/${id}`;
  await createAgentFile(request, id, { name: 'Shipping helper' });
  try {
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(`${route}/edit#agent-reference-documents`);
    const references = page.locator('#agent-reference-documents');
    const draft = page.getByRole('textbox', { name: 'Description', exact: true });
    await draft.fill('Keep this unsaved description.');
    await references.scrollIntoViewIfNeeded();
    const browse = references.locator('button.cinder-file-upload__browse');
    await expect(browse).toBeVisible();
    await expect(browse).toHaveText('Add a document');
    await expect(references.getByText(/or drop files here/)).toBeVisible();
    await captureForDesignReview(page, {
      route: '/agents/:agent/edit',
      state: '41j add a reference document',
      source: 'agent-editor.spec.ts',
    });

    await references.getByLabel('Add a document').setInputFiles({
      name: filename,
      mimeType: 'text/plain',
      buffer: Buffer.from('Shipping zones\nQuébec: two business days.\n'),
    });
    const saved = references.getByTestId('agent-references');
    await expect(saved.getByText(filename, { exact: false })).toBeVisible();
    await expect(references.getByText(filename, { exact: false })).toHaveCount(1);
    await captureForDesignReview(page, {
      route: '/agents/:agent/edit',
      state: '41t saved text reference document',
      source: 'agent-editor.spec.ts',
    });
    await expect(draft).toHaveValue('Keep this unsaved description.');

    const instructions = await page.context().newPage();
    try {
      await instructions.goto(`${route}/instructions`);
      await expect(
        instructions.getByTestId('agent-references').getByText(filename, { exact: false }),
      ).toBeVisible();
    } finally {
      await instructions.close();
    }
  } finally {
    await removeAgent(request, id);
  }
});

test.describe('Codex agent editor', () => {
  for (const width of [375, 1280]) {
    test(`/agents/new shows Codex model and folder fields at ${width} pixels`, async ({ page }) => {
      await page.route('**/host/codex/models', (route) =>
        route.fulfill({
          json: {
            enabled: true,
            billing: 'plan-token',
            models: [{ id: 'codex/gpt-5', displayName: 'GPT-5' }],
          },
        }),
      );
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto('/agents/new');
      await page.getByRole('radio', { name: 'Codex', exact: true }).click();
      await expect(page.getByLabel('Working folder')).toBeVisible();
      await expect(page.getByText('The models Codex can run, on your ChatGPT plan.')).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Asks before' })).toBeVisible();
      await expect(page.getByLabel('Default effort')).toHaveCount(0);
      await expect(
        page.getByText('Codex brings its own tools, so there are none to choose here.'),
      ).toBeVisible();
      await captureForDesignReview(page, {
        route: '/agents/new',
        state: 'codex-agent-editor',
        source: 'agent-editor.spec.ts',
      });
    });

    // The review of this state asks for a phone 390 pixels wide.
    const copyWidth = width === 375 ? 390 : width;
    test(`/agents/new copies a Codex agent while Codex lists no models at ${copyWidth} pixels`, async ({
      page,
      request,
    }) => {
      const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
      expect(prepared.ok()).toBe(true);
      const { origin, workspace } = (await prepared.json()) as {
        origin: string;
        workspace: string;
      };
      const hostApi = await playwrightRequest.newContext({ baseURL: origin });
      const id = `codex-copied-${width}`;
      try {
        await createAgentFile(hostApi, id, {
          name: 'Notes helper',
          model: 'codex/gpt-5',
          tools: [],
          codex: { workingDirectory: workspace },
        });
        await page.route('**/host/codex/models', (route) =>
          route.fulfill({ json: { enabled: true, models: [] } }),
        );
        await resizeAndSettle(page, { width: copyWidth, height: 900 });
        await page.goto(`${origin}${agentDuplicatePath(id)}`);
        const model = page.getByRole('combobox', { name: 'Model', exact: true });
        await expect(model).toHaveValue('codex/gpt-5');
        await expect(model).toBeEnabled();
        await expect(page.getByText('Codex needs setup')).toHaveCount(0);
        await expect(
          page.getByRole('button', { name: AGENT_EDITOR_COPY.createAction }),
        ).toBeEnabled();
        await captureForDesignReview(page, {
          route: '/agents/new',
          state: 'codex-copy-without-models',
          source: 'agent-editor.spec.ts',
        });
      } finally {
        await removeAgent(hostApi, id);
        await hostApi.dispose();
      }
    });

    test(`saves a Codex agent and opens its chat from Available at ${width} pixels`, async ({
      page,
      request,
    }) => {
      const prepared = await request.get(`${E2E_BARRIER_URL}/codex-chat/origin`);
      expect(prepared.ok()).toBe(true);
      const { origin, workspace } = (await prepared.json()) as {
        origin: string;
        workspace: string;
      };
      const hostApi = await playwrightRequest.newContext({ baseURL: origin });

      try {
        const readyPlugins = await hostApi.get('/host/plugins');
        expect(readyPlugins.ok()).toBe(true);
        const needsSetup = await request.get('/host/plugins');
        expect(needsSetup.ok()).toBe(true);
        const standing = async (response: typeof readyPlugins) => {
          const result = (await response.json()) as {
            plugins: { descriptor: { name: string }; status: string }[];
          };
          return result.plugins.find((plugin) => plugin.descriptor.name === 'codex')?.status;
        };
        expect(await standing(readyPlugins)).toBe('running');
        expect(await standing(needsSetup)).toBe('needs-setup');

        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(`${origin}/agents/new`);
        await page.getByRole('radio', { name: 'Codex', exact: true }).click();
        const title = `New Codex agent ${width}`;
        await page.getByRole('textbox', { name: /^Name/ }).fill(title);
        await page.getByRole('textbox', { name: /^Instructions/ }).fill('Help with the notes.');
        await page.getByLabel('Working folder').fill(workspace);
        const models = page.getByRole('combobox', { name: 'Model', exact: true });
        await models.selectOption('codex/gpt-5');
        await page.getByRole('button', { name: AGENT_EDITOR_COPY.createAction }).click();
        await expect(page).toHaveURL(/\/agents\/(?!new$)[^/?]+$/);
        const id = decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1) ?? '');
        try {
          await page.goto(`${origin}/agents`);
          const row = page.getByTestId('agents-available').locator(`[data-agent="${id}"]`);
          await expect(row.getByText(title, { exact: true })).toBeVisible();
          if (width === 375) {
            // A phone's row leaves what runs the agent to the agent's page.
            await row.click();
            await page
              .getByTestId('agent-header')
              .getByRole('link', { name: 'New chat', exact: true })
              .click();
          } else {
            await expect(row.getByText('Codex', { exact: true })).toBeVisible();
            await row.getByTestId('agent-new-chat').click();
          }
          await expect(page).toHaveURL(
            (url) => url.pathname === '/chats/new' && url.searchParams.get('agent') === id,
          );
        } finally {
          await removeAgent(hostApi, id);
        }
      } finally {
        await hostApi.dispose();
      }
    });
  }
});
