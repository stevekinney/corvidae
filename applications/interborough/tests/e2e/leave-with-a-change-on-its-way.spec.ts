/**
 * A change that is still on its way when the person leaves its page (COR-3748): a tool turned off on
 * an agent's Access tab, and the Undo of a hook's switch, of a revert in Settings and of a skipped
 * run. Each is held between the browser and the host (`held-call.ts`), the page is left by a link
 * that loads a new document, a reload or a closed tab, and the host is then read for the change. A
 * change the Access tab can't send yet, or one too large to outlive the page, makes the tab ask
 * first. A change made over an earlier state of the agent is sent once and refused.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';

import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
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

for (const kind of ['a file', 'code'] as const) {
  for (const pages of ['the same page, loaded again', 'another page'] as const) {
    test(`a tool allowed from an earlier state of an agent in ${kind} stays off after it was allowed and turned off in ${pages}`, async ({
      context,
      page,
      request,
    }) => {
      const file = kind === 'a file';
      const id = file ? `e2e-leave-earlier-${pages.replaceAll(/\W+/g, '-')}` : CODE_AGENT;
      const operation = file ? UPDATE_AGENT : UPDATE_OVERRIDES;
      const overrides = async (value: Record<string, unknown>): Promise<void> => {
        const { hash } = (await bureauCall(request, 'bureau.agents.overrides.get', { id })) as {
          hash: string;
        };
        await bureauCall(request, UPDATE_OVERRIDES, { id, expectedHash: hash, overrides: value });
      };
      if (file) await createAgentFile(request, id, { tools: [] });
      else await overrides({ tools: [] });
      try {
        const held = await holdCallsTo(context, operation);
        const address = `/agents/${encodeURIComponent(id)}/access`;
        await page.goto(address);
        await expect(allowBox(page)).not.toBeChecked();
        held.hold();
        await allowBox(page).check();
        await held.arrived;

        const later = pages === 'another page' ? await context.newPage() : page;
        await later.goto(address);
        for (const allow of [true, false]) {
          await allowBox(later).setChecked(allow);
          await expect(later.locator(`[data-tool="${TOOL}"]`)).not.toHaveAttribute('data-saving');
        }
        expect(held.bodies).toHaveLength(3);
        expect(await held.release()).toBe('passed on');

        if (later !== page) {
          await expect(page.getByText(access.changedElsewhere)).toBeVisible();
          await expect(allowBox(page)).not.toBeChecked();
        }
        // The change was sent once, and the host kept what was chosen last.
        expect(held.bodies).toHaveLength(3);
        await later.goto(address);
        await expect(allowBox(later)).toBeEnabled();
        await expect(allowBox(later)).not.toBeChecked();
        await held.close();
      } finally {
        if (file) await removeAgent(request, id);
        else await overrides({});
      }
    });
  }
}

test.describe('the question of the Access tab ends once every change is answered', () => {
  /** The link to Reviews: in the sidebar, or in the phone's bar, which stays on the screen. */
  const reviewsLink = (page: Page) => page.getByRole('link', { name: /^Reviews/ }).first();

  /** Allows two tools, with the first change held, and asks to go to another page. */
  async function askOverTwoChanges(
    context: BrowserContext,
    page: Page,
    id: string,
    away = page.getByRole('link', { name: 'Hooks', exact: true }).first(),
  ) {
    const held = await holdCallsTo(context, UPDATE_AGENT);
    await page.goto(`/agents/${id}/access`);
    held.hold();
    await allowBox(page).check();
    await held.arrived;
    await allowBox(page, OTHER_TOOL).check();
    await away.click();
    const question = page.getByRole('dialog', { name: access.leave.title });
    await expect(question).toBeVisible();
    return { held, question };
  }

  /**
   * Presses what lies at the button's place in every frame from now until 200 milliseconds after
   * the first frame without the question, as a person does who was about to press it. Answers how
   * often, before and after it was gone.
   */
  async function pressWhileItGoes(
    page: Page,
    button: ReturnType<Page['getByRole']>,
  ): Promise<() => Promise<{ before: number; after: number }>> {
    // Where the button is once the question has come in.
    await button.click({ trial: true });
    const box = await button.boundingBox();
    if (box === null) throw new Error('The button is not on the page.');
    const pressing = await page.evaluateHandle(
      ({ x, y }) => {
        const pressed = { before: 0, after: 0 };
        let goneAt: number | undefined;
        const asked = document.querySelector('dialog[open]');
        const done = new Promise<typeof pressed>((resolve) => {
          const press = () => {
            if (document.querySelector('dialog[open]') === null) goneAt ??= performance.now();
            if (goneAt !== undefined && performance.now() - goneAt > 200) {
              resolve(pressed);
              return;
            }
            // While the question still stands, its own button is not the one to press.
            const target = document.elementFromPoint(x, y);
            const standing =
              asked?.contains(target) === true && target?.closest('[inert]') === null;
            if (!standing && target !== null) {
              pressed[goneAt === undefined ? 'before' : 'after'] += 1;
              target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            }
            requestAnimationFrame(press);
          };
          requestAnimationFrame(press);
        });
        return { done };
      },
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    return () => pressing.evaluate(({ done }) => done);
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

  for (const { width, motion } of [
    { width: 1280, motion: 'no-preference' },
    { width: 390, motion: 'no-preference' },
    { width: 390, motion: 'reduce' },
    { width: 320, motion: 'no-preference' },
  ] as const) {
    const named = `at ${String(width)} pixels${motion === 'reduce' ? ' with reduced motion' : ''}`;

    test(`and the page stays, and says so at the change, when they are refused, ${named}`, async ({
      context,
      page,
      request,
    }) => {
      const id = `e2e-leave-refused-${String(width)}-${motion}`;
      await resizeAndSettle(page, { width, height: 800 });
      await page.emulateMedia({ reducedMotion: motion });
      await createAgentFile(request, id, { tools: [] });
      try {
        const { held, question } = await askOverTwoChanges(context, page, id, reviewsLink(page));
        // Somebody else saves the agent, so the change on its way is made over an earlier revision.
        const { definition, hash } = await readAgent(request, id);
        await bureauCall(request, UPDATE_AGENT, {
          id,
          expectedHash: hash,
          definition: { ...definition, description: 'Saved somewhere else.' },
        });
        const pressed = await pressWhileItGoes(
          page,
          question.getByRole('button', { name: access.leave.stay }),
        );
        await held.release();
        await expect(question).toHaveCount(0);
        const { after } = await pressed();
        expect(after).toBeGreaterThan(0);
        await expect(page).toHaveURL(new RegExp(`/agents/${id}/access$`));

        const reason = page.locator(`[data-failed="${OTHER_TOOL}"] [role="alert"]`);
        await expect(reason).toHaveText(access.changesElsewhere);
        await expect(reason).toBeInViewport({ ratio: 1 });
        await expect(reason).toBeFocused();
        await page.keyboard.press('Space');
        await page.keyboard.press('Enter');
        await expect(allowBox(page)).not.toBeChecked();
        await expect(allowBox(page, OTHER_TOOL)).not.toBeChecked();
        // Each change was sent once.
        expect(held.bodies).toHaveLength(2);

        // Made again, the change is saved over the agent as it is now, and the line goes.
        await expect(async () => {
          await allowBox(page, OTHER_TOOL).check();
        }).toPass();
        await expect(reason).toHaveCount(0);
        const saved = async (): Promise<unknown> => {
          const now = await readAgent(request, id);
          return now.definition?.tools;
        };
        await expect.poll(saved).toEqual([OTHER_TOOL]);
        await held.close();
      } finally {
        await removeAgent(request, id);
      }
    });

    test(`and a press meant for the question opens nothing else when they are saved, ${named}`, async ({
      context,
      page,
      request,
    }) => {
      const id = `e2e-leave-saved-${String(width)}-${motion}`;
      await resizeAndSettle(page, { width, height: 800 });
      await page.emulateMedia({ reducedMotion: motion });
      await createAgentFile(request, id, { tools: [] });
      try {
        const { held, question } = await askOverTwoChanges(context, page, id, reviewsLink(page));
        const pressed = await pressWhileItGoes(
          page,
          question.getByRole('button', { name: access.leave.confirm }),
        );
        await held.release();
        await expect(page).toHaveURL(/\/reviews/);
        const { after } = await pressed();
        expect(after).toBeGreaterThan(0);
        await expect(page).toHaveURL(/\/reviews/);
        await held.close();
      } finally {
        await removeAgent(request, id);
      }
    });
  }

  for (const { ending, press } of [
    { ending: 'saved', press: access.leave.confirm },
    { ending: 'refused', press: access.leave.stay },
  ] as const) {
    test(`and a finger that went down on it before they are ${ending} opens nothing when it is lifted later`, async ({
      context,
      page,
      request,
    }) => {
      const id = `e2e-leave-touch-${ending}`;
      await resizeAndSettle(page, { width: 390, height: 720 });
      await createAgentFile(request, id, { tools: [] });
      try {
        const { held, question } = await askOverTwoChanges(context, page, id, reviewsLink(page));
        const button = question.getByRole('button', { name: press });
        await button.click({ trial: true });
        const box = await button.boundingBox();
        if (box === null) throw new Error('The button is not on the page.');
        if (ending === 'refused') {
          const { definition, hash } = await readAgent(request, id);
          await bureauCall(request, UPDATE_AGENT, {
            id,
            expectedHash: hash,
            definition: { ...definition, description: 'Saved somewhere else.' },
          });
        }
        const touch = await context.newCDPSession(page);
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        // Both see the click that the lifted finger makes: the window first, the page only if let.
        const clicks = await page.evaluateHandle(() => {
          const seen = { window: 0, page: 0 };
          window.addEventListener('click', () => (seen.window += 1), { capture: true });
          document.addEventListener('click', () => (seen.page += 1), { capture: true });
          return seen;
        });
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
        });
        await held.release();
        await expect(question).toHaveCount(0);
        // Later than presses are swallowed that begin at the page as it is now.
        await page.evaluate(async () => {
          const gone = performance.now();
          while (performance.now() - gone < 500) await new Promise(requestAnimationFrame);
        });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(() => clicks.evaluate((seen) => seen.window)).toBe(1);
        expect(await clicks.evaluate((seen) => seen.page)).toBe(0);
        await expect(page).toHaveURL(ending === 'saved' ? /\/reviews/ : /\/access$/);

        // The next press is one at the page.
        await page.getByRole('link', { name: /^Chat/ }).first().click();
        await expect(page).toHaveURL(/\/chat/);
        await held.close();
      } finally {
        await removeAgent(request, id);
      }
    });
  }

  for (const width of [320, 390, 1280]) {
    for (const failure of ['a server error', 'a dropped connection'] as const) {
      test(`and the page stays at the nearest change when both fail with ${failure}, at ${String(width)} pixels`, async ({
        context,
        page,
        pageErrors,
        request,
      }) => {
        const id = `e2e-leave-failed-${String(width)}-${failure === 'a server error' ? 'error' : 'dropped'}`;
        await resizeAndSettle(page, { width, height: width > 1000 ? 800 : 720 });
        await createAgentFile(request, id, { tools: [] });
        try {
          const { held, question } = await askOverTwoChanges(context, page, id, reviewsLink(page));
          pageErrors.expectEvery({
            pattern: new RegExp(held.url),
            reason: 'the test fails both saves on purpose',
          });
          held.fail(failure);
          await expect(question).toHaveCount(0);

          // Each row says its own failure, and nothing else does.
          const lines = page.locator('[data-failed] [role="alert"]');
          await expect(lines).toHaveCount(2);
          await expect(lines.getByRole('button', { name: access.retry })).toHaveCount(2);
          await expect(page.locator('.ib-agent-access .cinder-alert')).toHaveCount(0);
          const focused = page.locator('[data-failed] [role="alert"]:focus');
          await expect(focused).toHaveCount(1);
          await expect(focused.getByRole('button', { name: access.retry })).toBeInViewport({
            ratio: 1,
          });
          await expect(page).toHaveURL(new RegExp(`/agents/${id}/access$`));
          await held.close();
        } finally {
          await removeAgent(request, id);
        }
      });
    }
  }
});

for (const width of [320, 390, 1280]) {
  test(`the agent editor says at Save that nothing was saved when the document could not be added, at ${String(width)} pixels`, async ({
    context,
    page,
    pageErrors,
    request,
  }) => {
    const words = AGENT_EDITOR_COPY.edit;
    const id = `e2e-leave-upload-failed-${String(width)}`;
    await resizeAndSettle(page, { width, height: 800 });
    await createAgentFile(request, id, {});
    try {
      const held = await holdCallsTo(context, 'bureau.agents.definitions.addreference');
      pageErrors.expectEvery({
        pattern: new RegExp(held.url),
        reason: 'the test fails the upload on purpose',
      });
      await page.goto(`/agents/${id}/edit`);
      const status = page.getByTestId('agent-save-status');
      // Versions go on counting when an agent is made again under the same identifier.
      await expect(status).toHaveText(/^\s*Saved, Version \d+\s*$/);
      await page
        .getByRole('textbox', { name: 'Description', exact: true })
        .fill('Changed meanwhile.');
      await expect(status).toHaveText(AGENT_EDITOR_COPY.try.notSavedYet);
      held.hold();
      await page
        .locator('#agent-reference-documents')
        .getByLabel('Add a document')
        .setInputFiles({
          name: 'zones.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Shipping zones.\n'),
        });
      await held.arrived;
      await page.getByRole('button', { name: AGENT_EDITOR_COPY.saveAction }).click();
      await expect(status).toHaveText(words.references.saveWaits);
      held.fail('a server error');

      await expect(status).toHaveText(words.notSaved.document('zones.txt'));
      await expect(status).toBeInViewport({ ratio: 1 });
      await page.getByRole('button', { name: words.notSaved.showDocument }).click();
      const reason = page.locator('#agent-reference-documents .cinder-alert');
      await expect(reason).toBeInViewport({ ratio: 1 });
      const { definition } = await readAgent(request, id);
      expect(definition?.description).not.toBe('Changed meanwhile.');
      await held.close();
    } finally {
      await removeAgent(request, id);
    }
  });
}

test('Save in the agent editor waits for a reference document on its way in', async ({
  context,
  page,
  request,
}) => {
  const words = AGENT_EDITOR_COPY;
  const id = 'e2e-leave-upload';
  // A document stays when its agent is removed, so each run on a host adds one of its own.
  const document = `zones-${crypto.randomUUID()}.txt`;
  await createAgentFile(request, id, {});
  try {
    const held = await holdCallsTo(context, 'bureau.agents.definitions.addreference');
    await page.goto(`/agents/${id}/edit`);
    await page
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill('Changed meanwhile.');
    held.hold();
    await page
      .locator('#agent-reference-documents')
      .getByLabel('Add a document')
      .setInputFiles({
        name: document,
        mimeType: 'text/plain',
        buffer: Buffer.from('Shipping zones.\n'),
      });
    await held.arrived;
    await page.getByRole('button', { name: words.saveAction }).click();
    await expect(page.getByTestId('agent-save-status')).toHaveText(words.edit.references.saveWaits);
    const before = await readAgent(request, id);
    expect(before.definition?.description).not.toBe('Changed meanwhile.');

    await held.release();
    await expect(page).toHaveURL(new RegExp(`/agents/${id}$`));
    const { definition } = await readAgent(request, id);
    expect(definition?.description).toBe('Changed meanwhile.');
    expect(definition?.references).toEqual([`references/${id}/${document}`]);
    await held.close();
  } finally {
    await removeAgent(request, id);
  }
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
