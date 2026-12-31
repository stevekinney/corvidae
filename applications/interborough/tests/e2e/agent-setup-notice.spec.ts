/**
 * What an agent waits for before it runs (COR-3670), over every tab of its page: the notice keeps the
 * tab's own spacing from what follows it, at a phone's width and at a desktop's. The agent names a
 * Worker that this host never paired, so the host's own answer puts the notice there.
 */
import { join } from 'node:path';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
import { AGENT_TABS, agentTabPath } from '~/src/lib/agent-paths.ts';
import {
  agentDirectory,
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
