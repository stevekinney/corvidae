/**
 * A change that is still on its way when the person leaves its page (COR-3748): a tool turned off on
 * an agent's Access tab, and the Undo of a hook's switch, of a revert in Settings and of a skipped
 * run. Each is held between the browser and the host (`held-call.ts`), the page is left by a link
 * that loads a new document, a reload or a closed tab, and the host is then read for the change. A
 * change the Access tab can't send yet, or one too large to outlive the page, makes the tab ask
 * first.
 */
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

import { AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import { HOOKS_COPY } from '~/src/routes/hooks/hook-copy.ts';
import { createAgentFile, readAgent, removeAgent } from './agent-support.ts';
import { E2E_BASE_URL, E2E_BUREAU_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import {
  holdCallsTo,
  leaveBy,
  startLeavingBy,
  WAYS_TO_LEAVE,
  type HeldCall,
  type WayToLeave,
} from './held-call.ts';
import { bureauCall } from './task-support.ts';

const TOOL = 'demo:lookup-order';
const OTHER_TOOL = 'demo:issue-refund';
const CODE_AGENT = 'demo:echo';
const UPDATE_AGENT = 'bureau.agents.definitions.update';
const UPDATE_OVERRIDES = 'bureau.agents.overrides.update';
const access = AGENT_PAGE_COPY.access;

const allowBox = (page: Page, tool = TOOL) =>
  page.locator(`[data-tool="${tool}"] input[type="checkbox"]`);

/**
 * Leaves `page` by `way` with a call held on its way, opens another page, by which time the browser
 * has dropped whatever it was going to drop, and passes the call on.
 */
async function leaveWithHeld(
  context: BrowserContext,
  page: Page,
  way: WayToLeave,
  held: HeldCall,
  origin: string = E2E_BASE_URL,
): Promise<void> {
  await held.arrived;
  await leaveBy(page, way);
  const returned = await context.newPage();
  await returned.goto(`${origin}/agents`);
  await expect(returned.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await held.release()).toBe('passed on');
}

/** Starts leaving `page` by `way`, expects the browser to ask first, and stays. */
async function expectToBeAsked(page: Page, way: WayToLeave): Promise<void> {
  // The first of the two to happen says whether the page asked: the question, or the page going.
  const asked = new Promise<string>((resolve) => {
    page.once('dialog', (dialog) => {
      void dialog.dismiss().then(() => resolve(dialog.type()));
    });
    page.once('domcontentloaded', () => resolve('left'));
    page.once('close', () => resolve('left'));
  });
  await startLeavingBy(page, way);
  expect(await asked).toBe('beforeunload');
}

test.describe('a tool turned off on the Access tab', () => {
  const agents = new Set<string>();

  test.afterEach(async ({ request }) => {
    for (const id of agents) await removeAgent(request, id);
    agents.clear();
  });

  async function agentFile(
    request: APIRequestContext,
    name: string,
    definition: Record<string, unknown>,
  ): Promise<string> {
    const id = `e2e-leave-${name.replaceAll(' ', '-')}`;
    agents.add(id);
    await createAgentFile(request, id, definition);
    return id;
  }

  /** The tools the agent's file lists now. */
  async function toolsOf(request: APIRequestContext, id: string): Promise<string[] | undefined> {
    const detail = await readAgent(request, id);
    return detail.definition?.tools;
  }

  for (const way of WAYS_TO_LEAVE) {
    test(`is off when the page is left by ${way} before the answer`, async ({
      context,
      page,
      request,
    }) => {
      const id = await agentFile(request, `off ${way}`, { tools: [TOOL] });
      const held = await holdCallsTo(context, UPDATE_AGENT);
      await page.goto(`/agents/${id}/access`);
      held.hold();
      await allowBox(page).uncheck();

      await leaveWithHeld(context, page, way, held);

      await expect.poll(() => toolsOf(request, id)).toEqual([]);
      expect(held.bodies).toHaveLength(1);
      await held.close();
    });

    test(`asks before the page is left by ${way} while it waits behind the change that allowed the tool`, async ({
      context,
      page,
      request,
    }) => {
      const id = await agentFile(request, `waits ${way}`, { tools: [] });
      const held = await holdCallsTo(context, UPDATE_AGENT);
      await page.goto(`/agents/${id}/access`);
      held.hold();
      await allowBox(page).check();
      await held.arrived;
      await allowBox(page).uncheck();

      await expectToBeAsked(page, way);

      // The person stayed: both changes are saved, in order, each over the version before it.
      await held.release();
      await expect(page.locator(`[data-tool="${TOOL}"]`)).not.toHaveAttribute('data-saving');
      expect(await toolsOf(request, id)).toEqual([]);
      const hashes = held.bodies.map(
        (body) => (JSON.parse(body) as { params: { expectedHash: string } }).params.expectedHash,
      );
      expect(hashes).toHaveLength(2);
      expect(new Set(hashes).size).toBe(2);
      // Nothing waits any longer, so nothing is asked. By a link, because Firefox ignores a page's
      // own reload after one was declined.
      await leaveBy(page, 'a link');
      await held.close();
    });
  }

  for (const way of WAYS_TO_LEAVE) {
    test(`is off for an agent defined in code when the page is left by ${way} before the answer`, async ({
      context,
      page,
      request,
    }) => {
      type Overrides = { hash: string; overrides: { tools: string[] | null } };
      const read = async () =>
        (await bureauCall(request, 'bureau.agents.overrides.get', { id: CODE_AGENT })) as Overrides;
      const write = async (overrides: Record<string, unknown>) => {
        const { hash } = await read();
        await bureauCall(request, UPDATE_OVERRIDES, {
          id: CODE_AGENT,
          expectedHash: hash,
          overrides,
        });
      };
      await write({ tools: [TOOL] });
      try {
        const held = await holdCallsTo(context, UPDATE_OVERRIDES);
        await page.goto(`/agents/${encodeURIComponent(CODE_AGENT)}/access`);
        await expect(allowBox(page)).toBeChecked();
        held.hold();
        await allowBox(page).uncheck();

        await leaveWithHeld(context, page, way, held);

        await expect
          .poll(async () => {
            const { overrides } = await read();
            return overrides.tools;
          })
          .toEqual([]);
        expect(held.bodies).toHaveLength(1);
        await held.close();
      } finally {
        await write({});
      }
    });
  }

  test('asks before the page is left while a save too large to outlive it is unanswered', async ({
    context,
    page,
    request,
  }) => {
    const id = await agentFile(request, 'large', {
      tools: [TOOL],
      instructions: 'You are a careful end-to-end agent. '.repeat(2000),
    });
    const held = await holdCallsTo(context, UPDATE_AGENT);
    await page.goto(`/agents/${id}/access`);
    held.hold();
    await allowBox(page).uncheck();
    await held.arrived;

    await expectToBeAsked(page, 'a reload');

    await held.release();
    await expect(page.locator(`[data-tool="${TOOL}"]`)).not.toHaveAttribute('data-saving');
    expect(await toolsOf(request, id)).toEqual([]);
    await leaveBy(page, 'a link');
    await held.close();
  });
});

for (const way of WAYS_TO_LEAVE) {
  test(`the Undo of a hook's switch arrives when the page is left by ${way} before the answer`, async ({
    context,
    page,
    request,
  }) => {
    const hook = (await bureauCall(request, 'bureau.hooks.create', {
      name: `e2e-leave hook ${way}`,
      events: ['schedule.missed'],
      action: { type: 'notify', title: 'A fire was missed' },
    })) as { id: string };
    try {
      const held = await holdCallsTo(context, 'bureau.hooks.update');
      await page.goto(`/hooks/${hook.id}`);
      const toggle = page.getByRole('main').getByRole('switch').first();
      await expect(toggle).toBeChecked();
      await toggle.click();
      const undo = page
        .locator('.cinder-toast', { hasText: HOOKS_COPY.editor.toggled.off('').trim() })
        .getByRole('button', { name: 'Undo' });
      await expect(undo).toBeVisible();
      held.hold();
      await undo.click();

      await leaveWithHeld(context, page, way, held);

      await expect
        .poll(async () => {
          const saved = (await bureauCall(request, 'bureau.hooks.get', { hookId: hook.id })) as {
            enabled: boolean;
          };
          return saved.enabled;
        })
        .toBe(true);
      // The switch and its Undo, each over the revision before it.
      const revisions = held.bodies.map(
        (body) =>
          (JSON.parse(body) as { params: { expectedRevision: number } }).params.expectedRevision,
      );
      expect(revisions).toHaveLength(2);
      expect(new Set(revisions).size).toBe(2);
      await held.close();
    } finally {
      await bureauCall(request, 'bureau.hooks.delete', { hookId: hook.id });
    }
  });

  test(`the Undo of a revert in Settings arrives when the page is left by ${way} before the answer`, async ({
    context,
    page,
    request,
  }) => {
    const KEY = 'engine.workflowClaimRenewInterval';
    type Settings = { revision: number; values: Record<string, unknown> };
    const read = async () =>
      (await bureauCall(request, 'bureau.settings.get', {}, E2E_SHOWCASE_URL)) as Settings;
    const before = await read();
    try {
      const held = await holdCallsTo(context, 'bureau.settings.update', E2E_SHOWCASE_URL);
      await page.goto(`${E2E_SHOWCASE_URL}/settings`);
      await page.getByRole('button', { name: 'Revert 1 change' }).click();
      const undo = page
        .locator('.cinder-toast', { hasText: 'Reverted 1 change.' })
        .getByRole('button', { name: 'Undo' });
      await expect(undo).toBeVisible();
      held.hold();
      await undo.click();

      await leaveWithHeld(context, page, way, held, E2E_SHOWCASE_URL);

      await expect
        .poll(async () => {
          const settings = await read();
          return settings.values[KEY];
        })
        .toBe(before.values[KEY]);
      const revisions = held.bodies.map(
        (body) =>
          (JSON.parse(body) as { params: { expectedRevision: number } }).params.expectedRevision,
      );
      expect(revisions).toHaveLength(2);
      expect(new Set(revisions).size).toBe(2);
      await held.close();
    } finally {
      // The specs that follow read the sample world's change that waits for a restart.
      const now = await read();
      if (now.values[KEY] !== before.values[KEY]) {
        await bureauCall(
          request,
          'bureau.settings.update',
          { patch: { [KEY]: before.values[KEY] }, expectedRevision: now.revision },
          E2E_SHOWCASE_URL,
        );
      }
    }
  });

  /** Skips the next run of the schedule on its page, takes the skip back, and leaves before the answer. */
  const undoSkipAndLeave = async (
    context: BrowserContext,
    page: Page,
    origin: string,
    id: string,
    unskip: string,
  ): Promise<void> => {
    const held = await holdCallsTo(context, unskip, origin);
    await page.goto(`${origin}/schedules/${id}`);
    const skip = page.getByRole('button', { name: /^Skip / }).last();
    await expect(skip).toBeEnabled();
    await skip.click();
    const undo = page.getByRole('button', { name: /^Undo skipping / });
    await expect(undo).toBeEnabled();
    held.hold();
    await undo.click();
    await leaveWithHeld(context, page, way, held, origin);
    expect(held.bodies).toHaveLength(1);
    await held.close();
  };

  const skippedRunsOf = async (request: APIRequestContext, origin: string, id: string) => {
    const response = await request.get(`${origin}/v1/schedules/${id}`);
    return ((await response.json()) as { skippedOccurrences?: number[] }).skippedOccurrences ?? [];
  };

  test(`the Undo of a skipped run of an agent's schedule arrives when the page is left by ${way} before the answer`, async ({
    context,
    page,
    request,
  }) => {
    const created = (await bureauCall(
      request,
      'bureau.schedules.create',
      {
        agentName: 'demo:assistant',
        spec: '0 9 * * *',
        input: 'Say hello.',
        description: `e2e leave, an agent, ${way}`,
      },
      E2E_BUREAU_URL,
    )) as { id: string };
    try {
      await undoSkipAndLeave(context, page, E2E_BUREAU_URL, created.id, 'bureau.schedules.unskip');
      await expect.poll(() => skippedRunsOf(request, E2E_BUREAU_URL, created.id)).toEqual([]);
    } finally {
      await bureauCall(
        request,
        'bureau.schedules.cancel',
        { scheduleId: created.id },
        E2E_BUREAU_URL,
      );
    }
  });

  test(`the Undo of a skipped run of a code schedule arrives when the page is left by ${way} before the answer`, async ({
    context,
    page,
    request,
  }) => {
    const id = `e2e-leave-code-${crypto.randomUUID()}`;
    const response = await request.post('/v1/schedules', {
      data: {
        type: 'inventory-sync-sweep',
        id,
        description: `e2e leave, code, ${way}`,
        cronExpression: '0 9 * * *',
        input: { warehouseId: 'wh-main' },
      },
    });
    expect(response.status(), 'creating the schedule').toBe(201);
    try {
      await undoSkipAndLeave(context, page, E2E_BASE_URL, id, '/unskip');
      await expect.poll(() => skippedRunsOf(request, E2E_BASE_URL, id)).toEqual([]);
    } finally {
      await request.delete(`/v1/schedules/${id}`);
    }
  });
}

for (const way of WAYS_TO_LEAVE) {
  test(`asks before the document goes by ${way} while a change waits, after Back to another tab of the agent`, async ({
    context,
    page,
    request,
  }) => {
    const id = `e2e-leave-back-${way.replaceAll(' ', '-')}`;
    await createAgentFile(request, id, { tools: [] });
    try {
      const held = await holdCallsTo(context, UPDATE_AGENT);
      await page.goto(`/agents/${id}`);
      await page.getByRole('tab', { name: /^Access/ }).click();
      await expect(allowBox(page)).toBeEnabled();
      held.hold();
      await allowBox(page).check();
      await held.arrived;
      await allowBox(page).uncheck();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/agents/${id}$`));
      await expect(allowBox(page)).toHaveCount(0);

      await expectToBeAsked(page, way);

      // The person stayed: both changes are saved, in order, and then nothing is asked.
      await held.release();
      await expect.poll(() => held.bodies.length).toBe(2);
      const toolsSaved = async (): Promise<unknown> => {
        const { definition } = await readAgent(request, id);
        return definition?.tools;
      };
      await expect.poll(toolsSaved).toEqual([]);
      await leaveBy(page, 'a link');
      await held.close();
    } finally {
      await removeAgent(request, id);
    }
  });
}

test.describe('the question of the Access tab ends once every change is answered', () => {
  /** Allows two tools, with the first change held, and asks to go to Hooks. */
  async function askOverTwoChanges(context: BrowserContext, page: Page, id: string) {
    const held = await holdCallsTo(context, UPDATE_AGENT);
    await page.goto(`/agents/${id}/access`);
    held.hold();
    await allowBox(page).check();
    await held.arrived;
    await allowBox(page, OTHER_TOOL).check();
    await page.getByRole('link', { name: 'Hooks', exact: true }).first().click();
    const question = page.getByRole('dialog', { name: access.leave.title });
    await expect(question).toBeVisible();
    return { held, question };
  }

  test('and the page goes on to where the person was going when they are saved', async ({
    context,
    page,
    request,
  }) => {
    const id = 'e2e-leave-question-saved';
    await createAgentFile(request, id, { tools: [] });
    try {
      const { held, question } = await askOverTwoChanges(context, page, id);
      await held.release();
      await expect(page).toHaveURL(/\/hooks$/);
      await expect(question).toHaveCount(0);
      expect(held.bodies).toHaveLength(2);
      const { definition } = await readAgent(request, id);
      expect(definition?.tools.toSorted()).toEqual([OTHER_TOOL, TOOL]);
      await held.close();
    } finally {
      await removeAgent(request, id);
    }
  });

  test('and the page stays, and says so, when one is refused', async ({
    context,
    page,
    request,
  }) => {
    const id = 'e2e-leave-question-refused';
    await createAgentFile(request, id, { tools: [] });
    try {
      const { held, question } = await askOverTwoChanges(context, page, id);
      // Somebody else saves the agent, so the change on its way is made over an earlier revision.
      const { definition, hash } = await readAgent(request, id);
      await bureauCall(request, UPDATE_AGENT, {
        id,
        expectedHash: hash,
        definition: { ...definition, description: 'Saved somewhere else.' },
      });
      await held.release();
      await expect(question).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/agents/${id}/access$`));
      await expect(page.getByText(access.changedElsewhere)).toBeVisible();
      await expect(allowBox(page)).not.toBeChecked();
      await expect(allowBox(page, OTHER_TOOL)).not.toBeChecked();
      await held.close();
    } finally {
      await removeAgent(request, id);
    }
  });
});

test('the Access tab says what leaving does while a change waits', async ({
  context,
  page,
  request,
}) => {
  const id = 'e2e-leave-question';
  await createAgentFile(request, id, { tools: [] });
  try {
    const held = await holdCallsTo(context, UPDATE_AGENT);
    await page.goto(`/agents/${id}/access`);
    held.hold();
    await allowBox(page).check();
    await held.arrived;
    await allowBox(page).uncheck();

    await page.getByRole('link', { name: 'Hooks', exact: true }).first().click();
    const question = page.getByRole('dialog', { name: access.leave.title });
    await expect(question).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/agents/${id}/access$`));
    await question.getByRole('button', { name: access.leave.stay }).click();
    await expect(question).toHaveCount(0);

    await held.release();
    await expect(page.locator(`[data-tool="${TOOL}"]`)).not.toHaveAttribute('data-saving');
    await page.getByRole('link', { name: 'Hooks', exact: true }).first().click();
    await expect(page).toHaveURL(/\/hooks$/);
    await held.close();
  } finally {
    await removeAgent(request, id);
  }
});
