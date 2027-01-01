/**
 * What an agent waits for before it runs (COR-3670), over every tab of its page: the notice keeps the
 * tab's own spacing from what follows it, at a phone's width and at a desktop's. The agent names a
 * Worker that this host never paired, so the host's own answer puts the notice there.
 */
import { join } from 'node:path';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import type { Page } from '@playwright/test';
import { AGENT_PAGE_COPY, AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
import { AGENT_TABS, agentTabPath } from '~/src/lib/agent-paths.ts';
import {
  agentDirectory,
  listedStateOf,
  readAgent,
  removeAgent,
  writeAgentFileAtomically,
} from './agent-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

const SOURCE = 'agent-setup-notice.spec.ts';
const ID = 'waits-for-its-worker';
const FILE = `---
name: Contract reader
description: Reads contracts and lists their terms.
model: worker/openai/gpt-5
worker:
  installation: 742839c3-c8cf-4b11-b747-0c8f85e8751f
  billing: api-key
---
List the terms of the contract.
`;

test('the notice keeps its distance from what follows it on every tab', async ({
  page,
  request,
}) => {
  const directory = await agentDirectory(request);
  await writeAgentFileAtomically(join(directory, `${ID}.md`), FILE);
  try {
    await expect
      .poll(async () => {
        const agent = await readAgent(request, ID).catch(() => undefined);
        return agent?.problem?.code;
      })
      .toBe('needs-setup');
    for (const width of [320, 1280]) {
      await resizeAndSettle(page, { width, height: 900 });
      for (const tab of AGENT_TABS) {
        await page.goto(agentTabPath(ID, tab));
        const notice = page.locator('.ib-agent-setup');
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(AGENT_SETUP_COPY.title);
        // What the tab draws once it is read. Memory's stands in a stale region, which has no box.
        await expect(page.getByTestId('agent-tab-loading')).toHaveCount(0);
        const next = page.locator(
          '.ib-agent-setup + :not(.cinder-stale-region), .ib-agent-setup + .cinder-stale-region > .ib-memory',
        );
        await expect(next).toBeVisible();
        const boxes = await readBoxes(page, { notice, next });
        const gap = boxes.next.y - (boxes.notice.y + boxes.notice.height);
        expect(gap, `${tab} at ${width}`).toBeGreaterThanOrEqual(16);
        if (width === 320 && (tab === 'access' || tab === 'settings')) {
          await captureForDesignReview(page, {
            route: agentTabPath(ID, tab),
            state: 'waits for its Worker',
            source: SOURCE,
          });
        }
      }
    }
  } finally {
    await removeAgent(request, ID);
  }
});

const READER = 'reads-changed-text';
const readerWith = (instructions: string) => `---
name: Contract reader
description: Reads contracts and lists their terms.
model: anthropic/sonnet
---
${instructions}
`;
const BEFORE = readerWith('List the terms of the contract.\nName the clause each term is from.');
/** The part of a longer text that two changes stand on either side of. */
const SAME = Array.from({ length: 9 }, (_, line) => `Read part ${line + 1}.`).join('\n');
const LONGER = readerWith(
  `List the terms of the contract.\nName the clause each term is from.\n${SAME}\nEnd with the dates.`,
);
/** What a file changed outside Interborough holds: one line, one that wraps, and many. */
const CHANGES = {
  'a short change': readerWith(
    'List the terms and the dates of the contract.\nName the clause each term is from.',
  ),
  'two distant changes': readerWith(
    `List the terms and the dates of the contract.\nName the clause each term is from.\n${SAME}\nEnd with the page each date is on.`,
  ),
  'a long line changed': readerWith(
    `List the terms of the contract.\nName the clause each term is from, and ${'compare it with the clause of the contract before it, '.repeat(8)}then stop.\nhttps://contracts.example/${'archive-of-signed-agreements/'.repeat(8)}`,
  ),
  'many lines changed': readerWith(
    Array.from({ length: 40 }, (_, line) => `Read part ${line + 1} and list its terms.`).join('\n'),
  ),
  'nobody saved it': null,
} as const;

/**
 * COR-3736 — puts what `textChange` answers into the host's own answer about the agent, because this
 * host has one person, for whom there is nothing to read. `onSave` runs as a save reaches the host.
 */
async function answerTextChange(
  page: Page,
  textChange: () => object | null,
  onSave: () => void = () => {},
): Promise<void> {
  await page.route('**/jsonrpc', async (route) => {
    const call = route.request().postDataJSON() as { method?: string; params?: { id?: string } };
    if (call.method === 'bureau.agents.definitions.update') onSave();
    if (call.method !== 'bureau.agents.definitions.get' || call.params?.id !== READER) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as { result?: Record<string, unknown> };
    if (body.result !== undefined) body.result['textChange'] = textChange();
    await route.fulfill({ response, json: body });
  });
}

test('the reason of a refused save on Settings is brought into view on a phone', async ({
  page,
  request,
}) => {
  const copy = AGENT_PAGE_COPY.settings;
  const file = join(await agentDirectory(request), `${READER}.md`);
  const after = CHANGES['a short change'];
  const lastSaved = { revision: 1, savedAt: '2026-11-02T16:00:00.000Z', text: BEFORE };
  let refused = false;
  await answerTextChange(
    page,
    () => (refused ? { text: after, lastSaved } : null),
    () => (refused = true),
  );
  const reason = page.getByRole('alert').filter({ hasText: copy.stale });
  const save = page.getByRole('button', { name: copy.save });
  await writeAgentFileAtomically(file, BEFORE);
  try {
    await expect.poll(() => listedStateOf(request, READER)).toBe('ready');
    for (const [width, height, reducedMotion, place] of [
      [320, 640, 'no-preference', 'center'],
      [320, 640, 'no-preference', 'end'],
      [390, 844, 'no-preference', 'center'],
      [390, 844, 'no-preference', 'end'],
      [320, 640, 'reduce', 'end'],
      [390, 844, 'reduce', 'end'],
    ] as const) {
      await test.step(`${place} at ${width}, motion ${reducedMotion}`, async () => {
        // The changed text slides open where motion is welcome, and opens at once where it isn't.
        await page.emulateMedia({ reducedMotion });
        refused = false;
        await writeAgentFileAtomically(file, BEFORE);
        await resizeAndSettle(page, { width, height });
        await page.goto(agentTabPath(READER, 'settings'));
        const steps = page.getByRole('spinbutton', { name: copy.stepLimitLabel });
        await steps.fill('20');
        await steps.blur();
        await expect(save).toBeEnabled();
        await expect(page.getByTestId('agent-setup')).toHaveCount(0);
        await writeAgentFileAtomically(file, after);
        await save.evaluate((button, block) => button.scrollIntoView({ block }), place);
        await save.click();
        // The notice comes in above the reason, with the read that follows the refusal.
        await expect(page.getByRole('region', { name: AGENT_SETUP_COPY.file.lines })).toBeVisible();
        await page.locator('.ib-agent-setup').evaluate(async (notice) => {
          const slides = notice.getAnimations({ subtree: true });
          await Promise.allSettled(slides.map((slide) => slide.finished));
        });
        await expect
          .poll(async () => {
            const outlet = page.locator('.weft-shell-outlet');
            const boxes = await readBoxes(page, { reason, outlet });
            return {
              above: boxes.reason.y < boxes.outlet.y - 1,
              below:
                boxes.reason.y + boxes.reason.height > boxes.outlet.y + boxes.outlet.height + 1,
            };
          })
          .toEqual({ above: false, below: false });
        if (reducedMotion === 'no-preference') {
          await captureForDesignReview(page, {
            route: agentTabPath(READER, 'settings'),
            state: `a refused save, from the ${place === 'end' ? 'bottom' : 'middle'}`,
            source: SOURCE,
          });
        }
        // Reading it again keeps what was typed, which is then put back to leave the page.
        await reason.getByRole('button', { name: copy.reload }).click();
        await expect(reason).toHaveCount(0);
        await page.getByRole('button', { name: copy.discard }).click();
        await expect(save).toBeDisabled();
      });
    }
  } finally {
    await removeAgent(request, READER);
  }
});

/** COR-3736 — the text of a file changed outside Interborough, on the Settings tab. */
test('the changed text of an agent’s file is read whole on its Settings tab', async ({
  page,
  request,
}) => {
  const directory = await agentDirectory(request);
  await writeAgentFileAtomically(join(directory, `${READER}.md`), BEFORE);
  let textChange: object | null = null;
  await answerTextChange(page, () => textChange);
  try {
    await expect.poll(() => listedStateOf(request, READER)).toBe('ready');
    for (const [state, after] of Object.entries(CHANGES)) {
      textChange =
        after === null
          ? { text: BEFORE, lastSaved: null }
          : {
              text: after,
              lastSaved: {
                revision: 3,
                savedAt: '2026-11-02T16:00:00.000Z',
                text: after.includes(SAME) ? LONGER : BEFORE,
              },
            };
      for (const width of [320, 390, 1280]) {
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto(agentTabPath(READER, 'settings'));
        const { documents, file } = AGENT_SETUP_COPY;
        await expect(page.getByTestId('agent-setup')).toContainText(file.outside);
        const name = after === null ? documents.textOf(`${READER}.md`) : file.lines;
        const text = page.getByRole('region', { name });
        await expect(text).toBeVisible();
        await expect(page.getByTestId('agent-tab-loading')).toHaveCount(0);
        await captureForDesignReview(page, {
          route: agentTabPath(READER, 'settings'),
          state,
          source: SOURCE,
        });
        // It is scrolled from the keyboard to its last line, and nothing of it is off to the side.
        await text.focus();
        await page.keyboard.press('End');
        await expect
          .poll(() =>
            text.evaluate((element) => ({
              below: element.scrollHeight - element.clientHeight - element.scrollTop > 1,
              beside: element.scrollWidth > element.clientWidth,
            })),
          )
          .toEqual({ below: false, beside: false });
      }
    }
  } finally {
    await removeAgent(request, READER);
  }
});
