/**
 * What the Workflows specs share: calls to the Bureau's workflow operations through Playwright's
 * request context, the directory the host reports, and cleanup. A workflow is a JSON file in the
 * host's temporary home, so a spec that creates one removes it, and a later spec's list never sees
 * it. The files the specs read without changing are seeded by `e2e-server.ts`.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { join } from 'node:path';

import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { bureau } from './agent-support.ts';

/** The files `e2e-server.ts` seeds into the host's workflow directory before it starts. */
export const SEEDED_WORKFLOWS = {
  /** A file that loads, written by the seeded `assistant`, started by a schedule. */
  digest: 'e2e-digest',
  /** A file that loads, started by the signal `e2e-begin`, whose one step waits for `e2e-approve`. */
  approval: 'e2e-approval',
  /** A file the Bureau cannot use, so it is listed with its error. */
  broken: 'e2e-broken',
} as const;

export const APPROVAL_START_SIGNAL = 'e2e-begin';
export const APPROVAL_SIGNAL = 'e2e-approve';

/** What a spec writes through the Bureau to create a workflow, unless it says otherwise. */
export const BASE_WORKFLOW = {
  agent: 'demo:assistant',
  trigger: { kind: 'schedule', spec: '24h' },
  steps: [
    {
      kind: 'activity',
      handler: 'agent',
      input: { agent: 'demo:assistant', message: 'Say hello.' },
    },
  ],
} as const;

export type WorkflowDetailResult = {
  id: string;
  state: 'ready' | 'invalid';
  hash: string | null;
  paused: boolean;
  agent: string | null;
  text: string | null;
  problem: { code: string; message: string } | null;
};

export async function readWorkflow(
  request: APIRequestContext,
  id: string,
): Promise<WorkflowDetailResult> {
  const answer = await bureau(request, 'bureau.workflows.get', { id });
  expect(answer.fault, `reading ${id}`).toBeUndefined();
  return answer.result as WorkflowDetailResult;
}

/** The wire fault code reading a workflow answers with, or `undefined` when it reads. */
export async function workflowFaultCode(
  request: APIRequestContext,
  id: string,
): Promise<string | undefined> {
  const answer = await bureau(request, 'bureau.workflows.get', { id });
  return answer.fault?.code;
}

/** Creates a workflow file through the Bureau, and answers its identifier and hash. */
export async function createWorkflowFile(
  request: APIRequestContext,
  id: string,
  definition: Record<string, unknown> = {},
): Promise<{ id: string; hash: string }> {
  const answer = await bureau(request, 'bureau.workflows.create', {
    id,
    definition: { ...BASE_WORKFLOW, ...definition },
  });
  expect(answer.fault, `creating ${id}`).toBeUndefined();
  return answer.result as { id: string; hash: string };
}

/** The directory the host keeps workflow files in, which is inside the temporary home. */
export async function workflowDirectory(request: APIRequestContext): Promise<string> {
  const response = await request.get('/host/paths');
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { workflowDirectory: string }).workflowDirectory;
}

export async function workflowFilePath(request: APIRequestContext, id: string): Promise<string> {
  return join(await workflowDirectory(request), `${id}.json`);
}

/** Deletes a workflow if it still exists. A spec that already removed or broke the file is fine. */
export async function removeWorkflow(request: APIRequestContext, id: string): Promise<void> {
  const read = await bureau(request, 'bureau.workflows.get', { id });
  const detail = read.result as WorkflowDetailResult | undefined;
  if (detail?.hash === undefined || detail.hash === null) return;
  await bureau(request, 'bureau.workflows.delete', { id, expectedHash: detail.hash });
}

export type RunSummary = { id: string; workflow: string; status: string };

/** The instances of one workflow, newest first, as `bureau.workflows.runs.list` shows them. */
export async function listWorkflowRuns(
  request: APIRequestContext,
  workflow: string,
): Promise<RunSummary[]> {
  const answer = await bureau(request, 'bureau.workflows.runs.list', { workflow, limit: 100 });
  expect(answer.fault, `listing the runs of ${workflow}`).toBeUndefined();
  return (answer.result as { runs: RunSummary[] }).runs;
}

/** The status of one instance of a workflow file. */
export async function workflowRunStatus(
  request: APIRequestContext,
  runId: string,
): Promise<string> {
  const answer = await bureau(request, 'bureau.workflows.runs.get', { runId });
  expect(answer.fault, `reading run ${runId}`).toBeUndefined();
  return (answer.result as { status: string }).status;
}

/**
 * Cinder's `Tabs` turns a horizontal tab bar into one select named Tab only when the bar does not
 * fit its container (`collapseOnOverflow`), so whether a tab is chosen from the select's options,
 * with the selected tab as the select's value, is read from the page and not from the viewport.
 */

/** The accessible name Cinder gives the select a collapsed tab bar becomes (`collapseLabel`). */
const COLLAPSED_TABS_LABEL = 'Tab';

async function tabsAreCollapsed(root: Locator): Promise<boolean> {
  return (await collapsedTabs(root).count()) > 0;
}

/** The control that shows which tab is open: the select when the bar is collapsed. */
function collapsedTabs(root: Locator, label = COLLAPSED_TABS_LABEL): Locator {
  return root.getByRole('combobox', { name: label });
}

/**
 * Opens a run page's How it ran, which the page gives closed for a run that is over, at every
 * width (row 54a), and open for one still going; returns the disclosure.
 */
export async function openHowItRan(page: Page): Promise<Locator> {
  const section = page.locator('[data-section="how-it-ran"]');
  const trigger = section
    .locator('summary')
    .filter({ hasText: /^\s*How it ran/ })
    .first();
  await expect(trigger).toBeVisible();
  if (!(await trigger.locator('..').evaluate((node) => node.hasAttribute('open'))))
    await trigger.click();
  await expect(trigger.locator('..')).toHaveJSProperty('open', true);
  return section;
}

/** Opens the update disclosure without depending on its position during timeline layout changes. */
export async function openSendUpdate(root: Locator): Promise<Locator> {
  const trigger = root.locator('summary').filter({ hasText: 'Send an update' });
  await expect(trigger).toBeEnabled();
  await expect(trigger.locator('..')).toHaveJSProperty('open', false);
  await trigger.focus();
  await trigger.press('Enter');
  await expect(trigger.locator('..')).toHaveJSProperty('open', true);
  return trigger;
}

/** Opens the tab `name` of the tab bar in `root`, from the select at the phone width. */
export async function openTab(root: Locator, name: string): Promise<void> {
  if (!(await tabsAreCollapsed(root))) {
    await root.getByRole('tab', { name }).click();
    return;
  }
  await collapsedTabs(root).click();
  await root.page().getByRole('option', { name, exact: true }).click();
}

/** Expects the tab `name` of the bar in `root` to be the one that is open. */
export async function expectTabOpen(
  root: Locator,
  name: string,
  collapseLabel = COLLAPSED_TABS_LABEL,
): Promise<void> {
  // `collapseOnOverflow` changes after the bar has measured its container. Read both valid ARIA
  // representations together rather than freezing the pre-measurement shape at a phone width.
  await expect
    .poll(async () => {
      const collapsed = collapsedTabs(root, collapseLabel);
      if ((await collapsed.count()) > 0) {
        const selected = await collapsed.textContent();
        return selected?.includes(name);
      }
      return (await root.getByRole('tab', { name, selected: true }).count()) > 0;
    })
    .toBe(true);
}

/**
 * Expects the tabs of the bar in `root`, in order: the tab buttons, or at the phone width the
 * select's options. A tab that carries a count after its label ("Runs 2") is expected with a
 * pattern, such as `/^Runs( \d+)?$/`.
 */
export async function expectTabNames(
  root: Locator,
  names: readonly (string | RegExp)[],
): Promise<void> {
  // A pattern is matched against the raw text, which keeps the whitespace around a tab's trailing
  // slot, so an anchored pattern is widened to allow it; a string is already compared normalized.
  const expected = names.map((name) =>
    typeof name === 'string'
      ? name
      : new RegExp(`^\\s*${name.source.replace(/^\^/, '').replace(/\$$/, '')}\\s*$`, name.flags),
  );
  if (!(await tabsAreCollapsed(root))) {
    await expect(root.getByRole('tab')).toHaveText(expected);
    return;
  }
  const select = collapsedTabs(root);
  await select.click();
  await expect(root.page().getByRole('option')).toHaveText(expected);
  await select.press('Escape');
}

/** Opens the JSON tab of the workflow builder on `root`, whose editor holds the file's text. */
export async function openJsonTab(root: Locator): Promise<void> {
  await openTab(root, WORKFLOW_COPY.builder.jsonTab);
}
