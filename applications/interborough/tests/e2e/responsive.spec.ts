/**
 * Every route in the route table, and every tab it offers, at 375, 768 and 1280 pixels, with long
 * values seeded where a page prints them: a 2,000-character storage key, a 200-character agent
 * description and a 300-character unbroken memory.
 *
 * A route fits when, at every width and on every tab, all of these hold:
 *
 * - neither the document nor the shell's outlet scrolls sideways;
 * - no box in the outlet reaches past the viewport's right edge unless an ancestor below the outlet
 *   holds it, in the next two ways;
 * - a region that scrolls sideways (`overflow-x: auto` or `scroll`) holds at most twice the
 *   viewport's width, so a wide table is a few swipes, not a 16,000-pixel scroll to read one value;
 * - a region that clips sideways (`overflow-x: hidden` or `clip`) either holds what it contains or
 *   truncates it with an ellipsis (`text-overflow: ellipsis`). Content cut off with no ellipsis and
 *   no way to reach it is overflow. A one-pixel visually-hidden region is not, and neither is the
 *   value in a text field, which scrolls itself.
 *
 * The page is measured only once it holds its seeded content: the frame is in the state the seed
 * gives that route (`ready` unless `EXPECTED_STATE` says otherwise), nothing is busy, the text a
 * seeded value prints is there (`MARKERS`), and the outlet's text has stopped changing.
 *
 * A route listed in `pending` (`responsive-routes.ts`) is not yet made responsive, and names the
 * issue that owns doing it. The list can only shrink: a listed route that fits (at the widths its
 * entry says it fails at) fails this specification, so remove it; an unlisted route that overflows
 * fails it too.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { rm } from 'node:fs/promises';

import { SEEDED_GOAL_RUN_IDENTIFIER } from '@lostgradient/plugin-demo';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { RUN_STEPS_RUN_ID } from '~/fixtures/run-steps-ids.ts';
import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { CONNECTED_APPS_SETTINGS_COPY, STORAGE_COPY } from '~/src/application/copy/settings.ts';
import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { routes } from '~/src/application/routes.ts';
import { createAgentFile, removeAgent } from './agent-support.ts';
import { deleteChats, newThreadId, runToEnd } from './chat-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_BASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import {
  pending,
  responsiveAddresses,
  responsiveVariants,
  type ResponsiveSeed,
} from './responsive-routes.ts';
import { bureauCall, waitingReviewOf } from './task-support.ts';
import { TEXT_ECHO_AGENT_NAME } from './text-echo-agent.ts';
import { createWorkflowFile, removeWorkflow, workflowFilePath } from './workflow-support.ts';

const WIDTHS = [375, 768, 1280] as const;
const HEIGHT = 900;

/** One edit of the host's catalog, as far as this specification reads it. */
interface CatalogEdit {
  readonly provider: string;
  readonly model: string;
  readonly basedOn?: string;
}

interface ProviderSnapshot {
  readonly configurationRevision: string | null;
  readonly catalog: CatalogEdit[];
  readonly providers: readonly { readonly name: string; readonly hasKey: boolean }[];
}

/** A scrolling region may hold this many viewports of content before it counts as overflow. */
const SCROLL_REGION_VIEWPORTS = 2;

const AGENT_ID = 'responsive-long-description';
/** The agent whose instructions hold the long word, on its Instructions tab and in its editor. */
const INSTRUCTIONS_AGENT_ID = 'responsive-long-instructions';
const LONG_DESCRIPTION = 'An agent description that keeps going well past one line. '
  .repeat(4)
  .padEnd(200, 'x')
  .slice(0, 200);
/** An instructions body with a word no line can break at, to be rendered as a document. */
const LONG_INSTRUCTIONS = `Responsive instructions ${'i'.repeat(300)}`;
const LONG_STORAGE_KEY = `responsive-${'k'.repeat(1989)}`;
const LONG_MEMORY = `responsive-memory-${'m'.repeat(300)}`;
/** A catalog row whose model name is one unbroken word, to be listed on Settings › Models. */
const LONG_MODEL = `responsive-model-${'m'.repeat(300)}`;
const CHAT_THREAD = newThreadId('responsive');
/** The chats whose runs wait on, and have had, an approval: each title is one 300-character word. */
const REVIEW_THREAD = newThreadId('responsive-review');
const DECIDED_REVIEW_THREAD = newThreadId('responsive-decided-review');
/** A hook with a name at the Bureau's longest and an address that has no place to break. */
const LONG_HOOK_NAME = 'h'.repeat(100);
const LONG_HOOK_URL = `http://127.0.0.1:9/${'u'.repeat(300)}`;
/** A schedule whose name is one unbroken 300-character word, read in a zone with a long name. */
const LONG_SCHEDULE_ID = `responsive-schedule-${String(Date.now())}`;
const LONG_SCHEDULE_DESCRIPTION = `Responsive ${'s'.repeat(300)}`;
const LONG_SCHEDULE_ZONE = 'America/Argentina/Buenos_Aires';
const LONG_REVIEW_TITLE = `Refund ${'w'.repeat(300)}`;
/**
 * A tag of one unbroken word on the seeded order-processing run, listed by the engine's workflow
 * table: at the engine's longest (128 bytes).
 */
const LONG_TAG = `responsive-tag-${'t'.repeat(113)}`;
const MEMORY_THREAD = newThreadId('responsive-memory');
/** The agent-authored workflow the end-to-end host starts with; it has a file, so it has an editor. */
const WORKFLOW_FILE = 'e2e-digest';
/** The agent-authored workflow the run setup page is measured on, with a field of one 300-character word. */
const RUN_SETUP_FILE = 'responsive-run-setup';
const LONG_FIELD = `longField${'f'.repeat(300)}`;
const LONG_FIELD_DESCRIPTION = `What it holds ${'d'.repeat(300)}`;

/** The state the frame is in once a route holds its seeded content; `ready` unless listed. */
const EXPECTED_STATE: Readonly<Record<string, string>> = {
  // The main host serves no plugin page (`responsive-routes.ts`), so its address is the not-found state.
  '/plugins/:plugin/*': 'not-found',
};

/**
 * The state a capture is named for when it is not the frame's own: this host's engine lists none of
 * the Bureau's own types, so its Internal workflows page is empty here; this capture takes its own
 * state name instead of overwriting the showcase capture's files of the same route.
 */
const CAPTURE_STATE: Readonly<Record<string, string>> = {
  '/internal-workflows': 'no-internal-types',
};

/** Text a route prints only once its seeded content has loaded. */
const MARKERS: Readonly<Record<string, RegExp>> = {
  // The list prints the seeded chats' titles, among them the memory thread's 300-character one.
  '/chats': /Say hello/,
  '/chats/:chat': /Say hello/,
  // The list names each agent at every width; a phone row leaves out its identifier.
  '/agents': /responsive.long.description/i,
  '/capabilities': /Reads|Changes things|Dangerous|Not classified/,
  // The empty form prints its footer's summary before any test has passed (row 33n).
  '/capabilities/connect': /Test the connection to choose tools/,
  // A skill's row reads its identifier as words: "e2e-summarize" is "E2e summarize".
  '/capabilities (skills tab)': /E2e summarize/,
  '/capabilities (sources tab)': /e2e-petstore/,
  // The open source prints its tools' switches and the saved setting that is the long word.
  '/capabilities (source open)': /uuuuuuuuuu/,
  // Only the open skill's detail prints this heading; the long word is in its row at 1280 too.
  '/capabilities (skill open)': /Where it comes from/,
  '/agents/:agent': /An agent description that keeps going/,
  '/agents/:agent/instructions': /iiiiiiiiii/,
  // The skills load last, and the seeded long-named one is among them.
  '/agents/:agent/access': /responsive-skill-kkkkkkkk/,
  // The line over the rows names the filter only once the agent's hooks have loaded.
  '/agents/:agent/hooks': /filtered to this agent/,
  '/agents/:agent/settings': /Version 1/,
  // Only the loaded form prints the read-only guardrails line; the long word is in the textarea,
  // which the text does not include.
  '/agents/:agent/edit': /Spend limit:/,
  '/agents/:agent/memory': /mmmmmmmmmm/,
  // The open memory prints its text and the facts under it, among them where an agent's memory came
  // from; the row's text is clamped.
  '/agents/:agent/memory (memory open)': /Came from/,
  '/workflows': /Order processing/,
  // The heading already names the workflow, so the marker is what only a listed run says.
  '/workflows/:workflow/runs': /, created /,
  '/workflows/:workflow (file)': /Writes the daily digest/,
  '/workflows/:workflow (file, code tab)': /Write the digest/,
  // Only the Runs tab prints its link to the whole Runs list; its rows or its empty state follow.
  '/workflows/:workflow (file, runs tab)': /All runs/,
  // The History tab prints its versions with the footnote under them, or says none has run.
  '/workflows/:workflow (file, history tab)':
    /Compatibility says whether|No version of this workflow has run yet/,
  '/workflows/:workflow/runs/:run': /Input and output/,
  // The builder's summary prints the file's trigger and steps; the JSON tab's editor text does not count.
  // A phone has no builder for a new workflow: it prints the state that says so.
  '/workflows/new': /In plain words|Workflows are built on a larger screen/,
  '/workflows/:workflow/edit': /In plain words/,
  // The form prints the field's description, which is the long word.
  '/workflows/:workflow/run': /dddddddddd/,
  // Before the page is opened on a schedule, which `reveal` does, the page prints its choices.
  '/workflows/:workflow/run (code, on a schedule)': /Starts a run each time the schedule fires/,
  '/runs (start picker)': /Choose the workflow to run/,
  // The applied filter prints the agent's name, which the address names.
  '/runs (long agent filter)': /aaaaaaaaaa/,
  '/runs/:run': /Input and output/,
  // The step list is there; the 300-character value is in the whole log, which `reveal` opens.
  '/runs/:run (steps and logs)': /Input and output/,
  // The list prints the question each waiting review asks, and the open review its source line,
  // which links to the chat whose title is the long word.
  '/reviews': /Refund order order-1001 for/,
  // The waiting chat prints its approval's question, beside the title that is the long word.
  '/chats/:chat (approval waiting)': /Refund order order-1001 for/,
  '/reviews (review open)': /wwwwwwwwww/,
  '/reviews (done tab, review open)': /wwwwwwwwww/,
  // The list prints the long-named schedule's title, which clamps at two lines.
  '/schedules': /ssssssssss/,
  // Before a workflow is chosen, which `reveal` does for the variants, the page prints its lead.
  '/schedules/new': /Pick what runs, then when, then name it/,
  '/schedules/new (chat)': /Pick what runs, then when, then name it/,
  '/schedules/new (workflow)': /Pick what runs, then when, then name it/,
  // The long-named schedule's page prints its runs and the zone they are shown in.
  '/schedules/:schedule': /Upcoming above, past below/,
  '/schedules/:schedule/edit': /If Interborough was off/,
  '/goals': /say-hello/,
  // A goal's page is titled by the goal's name.
  '/goals/:goal': /say-hello/,
  // The Edit page prints its heading's line, whatever the goal's name.
  '/goals/:goal/edit': /Changes apply to future attempts only/,
  // A row's status is what the seeded hook's failed test delivery came to.
  '/hooks': /Retrying|Gave up/,
  // A new hook has no summary box until it has an event: the header's line is what the page prints.
  '/hooks/new': /Pick an event, then what should happen/,
  // The delivery log lists the test delivery, which `reveal` opens to its tries.
  '/hooks/:hook': /Test event/,
  // This host's engine holds none of the Bureau's own types; the Bureau's host lists them (26-workflows).
  '/internal-workflows': /No internal workflows/,
  '/health/runs': /Order processing/,
  // The summary line prints once the fleet, its queues and its diagnostics have all been read.
  '/health/workers': /\d+ of \d+ connected/,
  '/health/workers (worker open)': /Last heard from/,
  // Only an open queue prints its strategy, with the seeded retry storm among its recovery diagnostics.
  '/health/workers (queue open)': /Strategy/,
  // The address searches the log for schedule creations, among them the seeded long-named one.
  '/health/audit': /Created a schedule/,
  // The added row's long name, beside the Decisions part's heading, which loads last.
  '/settings/models': /mmmmmmmmmm/,
  // The agent that opts in is listed by its name as a person says it.
  '/settings/a2a': /Responsive long description/,
  // The endpoint's address, which only this page prints.
  '/settings/mcp': /\/bureau\/mcp/,
  // Each tab of the API reference prints a value only its own read gives.
  '/settings/api-keys': /Issue key/,
  '/settings/connected-apps': new RegExp(CONNECTED_APPS_SETTINGS_COPY.disabled),
  '/settings/api-reference': /\/api\//,
  '/settings/api-reference (discovery)': /\/openapi\.json/,
  '/settings/api-reference (scopes)': /hooks:write/,
  '/settings/api-reference (sources)': /Where Interborough reads workflow files from/,
};

/** What was measured: how far the document and the outlet scroll sideways, and what else does not fit. */
interface Overflow {
  readonly document: number;
  readonly outlet: number;
  readonly violations: readonly string[];
}

/** Measures the page by the rules in this file's header. */
async function overflowOf(page: Page): Promise<Overflow> {
  return page.evaluate((scrollRegionViewports) => {
    const outlet = document.querySelector('main.weft-shell-outlet');
    const viewport = window.innerWidth;
    const limit = viewport + 1;
    const name = (element: Element): string => {
      const first = typeof element.className === 'string' ? element.className.split(' ')[0] : '';
      return element.tagName.toLowerCase() + (first ? `.${first}` : '');
    };
    /** Whether an ancestor below the outlet scrolls or clips sideways; that region is judged on its own. */
    const heldByRegion = (element: Element): boolean => {
      for (let parent = element.parentElement; parent && parent !== outlet;) {
        if (getComputedStyle(parent).overflowX !== 'visible') return true;
        parent = parent.parentElement;
      }
      return false;
    };
    const violations: string[] = [];
    const add = (violation: string): void => {
      if (!violations.includes(violation) && violations.length < 8) violations.push(violation);
    };
    if (outlet !== null) {
      for (const element of outlet.querySelectorAll('*')) {
        const style = getComputedStyle(element);
        if (style.display === 'none') continue;
        // A text field scrolls its own value, which is what it is for.
        const isField = /^(input|textarea|select)$/i.test(element.tagName);
        if (
          !isField &&
          style.overflowX !== 'visible' &&
          element.clientWidth > 1 &&
          element.scrollWidth > element.clientWidth + 1
        ) {
          const held = `${name(element)} holds ${element.scrollWidth}px in ${element.clientWidth}px`;
          if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
            if (element.scrollWidth > scrollRegionViewports * viewport) {
              // Name the widest thing inside, so a failure says what made the region wide.
              let widest: Element | undefined;
              let reach = 0;
              for (const inner of element.querySelectorAll('*')) {
                // The region, or a pane inside it, may be scrolled sideways: measure from the scroll
                // origin of every box between this one and the region.
                let shift = 0;
                for (let up = inner.parentElement; up; up = up.parentElement) {
                  shift += up.scrollLeft;
                  if (up === element) break;
                }
                const right = inner.getBoundingClientRect().right + shift;
                if (right > reach) {
                  reach = right;
                  widest = inner;
                }
              }
              // A box can hold more than its own rectangle shows (a pseudo-element, a clipped
              // child), so name the box that holds the most as well.
              let holder: Element | undefined;
              let holds = 0;
              for (const inner of element.querySelectorAll('*')) {
                if (inner.scrollWidth > holds) {
                  holds = inner.scrollWidth;
                  holder = inner;
                }
              }
              add(
                `scrolls: ${held}` +
                  (widest === undefined
                    ? ''
                    : ` (widest inside: ${name(widest)} ends at ${Math.round(reach)}px)`) +
                  (holder === undefined
                    ? ''
                    : ` (holds most: ${name(holder)} holds ${holds}px at ${holder.clientWidth}px)`),
              );
            }
          } else if (style.textOverflow !== 'ellipsis') {
            // Hiding each descendant in turn names the ones that make the region wider than it is.
            const culprits: string[] = [];
            const widening: HTMLElement[] = [];
            if (element.scrollWidth > element.clientWidth + 1) {
              for (const inner of element.querySelectorAll<HTMLElement>('*')) {
                const before = inner.style.display;
                inner.style.display = 'none';
                const narrower = element.scrollWidth <= element.clientWidth + 1;
                inner.style.display = before;
                if (narrower) widening.push(inner);
              }
              // The innermost ones: an ancestor of a culprit is only on the way to it.
              for (const inner of widening) {
                if (widening.some((other) => other !== inner && inner.contains(other))) continue;
                if (culprits.length >= 6) break;
                const box = inner.getBoundingClientRect();
                culprits.push(
                  `${name(inner)} ${Math.round(box.left)}..${Math.round(box.right)} scroll ${inner.scrollWidth}/${inner.clientWidth} ${getComputedStyle(inner).whiteSpace} "${(inner.textContent ?? '').trim().slice(0, 40)}"`,
                );
              }
            }
            add(
              `cut off: ${held}` +
                (culprits.length === 0 ? '' : ` (made wider by ${culprits.join('; ')})`),
            );
          }
        }
        const box = element.getBoundingClientRect();
        if (box.width > 0 && box.right > limit && !heldByRegion(element)) {
          const chain: string[] = [];
          for (let up = element.parentElement; up && up !== outlet && chain.length < 5;) {
            chain.push(`${name(up)} ${Math.round(up.getBoundingClientRect().width)}w`);
            up = up.parentElement;
          }
          add(
            `escapes: ${name(element)} ends at ${Math.round(box.right)}px` +
              ` (text "${(element.textContent ?? '').trim().slice(0, 40)}", inside ${chain.join(' < ')})`,
          );
        }
      }
    }
    return {
      document: document.documentElement.scrollWidth - viewport,
      outlet: outlet === null ? 0 : outlet.scrollWidth - outlet.clientWidth,
      violations,
    };
  }, SCROLL_REGION_VIEWPORTS);
}

/** What does not fit in a measurement, in words; empty when it all fits. */
function problemsOf(overflow: Overflow): string[] {
  return [
    ...(overflow.document > 0 ? [`the document scrolls ${overflow.document}px`] : []),
    ...(overflow.outlet > 0 ? [`the outlet scrolls ${overflow.outlet}px`] : []),
    ...overflow.violations,
  ];
}

/** Waits until the outlet's text and busy state have stopped changing for three reads in a row. */
async function untilQuiet(page: Page): Promise<void> {
  const outlet = page.locator('main.weft-shell-outlet');
  let previous = '';
  let streak = 0;
  await expect
    .poll(
      async () => {
        const text = await outlet.innerText();
        const busy = await outlet.locator('[aria-busy="true"]').count();
        const signature = `${busy}:${text.length}`;
        streak = signature === previous && busy === 0 ? streak + 1 : 0;
        previous = signature;
        return streak;
      },
      { intervals: [150] },
    )
    .toBeGreaterThanOrEqual(3);
}

/**
 * The address a page last loaded, and the tab its outlet had selected when it opened, so `settle`
 * moves a route it already loaded to the next width with a resize instead of loading it again.
 */
const loaded = new WeakMap<Page, { readonly address: string; tab: string | undefined }>();

/**
 * What reads its width only when it mounts. Cinder's resizable panels (the list and detail of
 * `/chats`, `/reviews`, `/capabilities`, `/health/workers`, `/health/audit`, an agent's memory)
 * keep the pane sizes they took at the width they opened at, so after a resize the panes are not
 * the ones a fresh load lays out there (probed on every route and variant at 375 to 768 and 768 to
 * 1280, 2026-11-30: the list pane stayed 274px where a load gives 280px, 530px where it gives
 * 637px). A page showing one is loaded again at each width. Every other route measured the same
 * resized as loaded.
 */
const READS_WIDTH_ON_MOUNT = '.cinder-resizable-panels';

/** The name of the tab the outlet has selected, if it shows tabs. */
async function selectedTab(page: Page): Promise<string | undefined> {
  const selected = page.locator('main.weft-shell-outlet [role="tab"][aria-selected="true"]');
  if ((await selected.count()) === 0) return undefined;
  return ((await selected.first().textContent()) ?? '').trim();
}

/**
 * Opens `pattern`'s address at `width` and waits until the page holds its seeded content: the
 * frame is in the state the seed gives the route, the route's marker text is there, and the outlet
 * has stopped changing.
 *
 * With `resizeOpenPage`, which the width loops pass, a route already open in `page` is moved to
 * `width` with a resize, then put back on the tab it opened on and scrolled to the top, so every
 * width starts from the page as it opened. A page showing something that reads its width only
 * when it mounts (`READS_WIDTH_ON_MOUNT`), or a route whose address changed, is loaded again. Without it the page is always loaded afresh.
 */
async function settle(
  page: Page,
  pattern: string,
  width: number,
  { height = HEIGHT, resizeOpenPage = false }: { height?: number; resizeOpenPage?: boolean } = {},
): Promise<void> {
  const address = (addresses[pattern] ?? variantAddresses[pattern])!;
  await resizeAndSettle(page, { width, height });
  const opened = loaded.get(page);
  const resized =
    resizeOpenPage &&
    opened?.address === address &&
    (await page.locator(READS_WIDTH_ON_MOUNT).count()) === 0;
  if (!resized) {
    await page.goto(address);
    loaded.set(page, { address, tab: undefined });
  }
  const outlet = page.locator('main.weft-shell-outlet');
  await expect(outlet).toBeVisible();
  const frame = outlet.locator('[data-view]').first();
  await expect(frame).toHaveAttribute('data-state', EXPECTED_STATE[pattern] ?? 'ready');
  const state = loaded.get(page)!;
  // The width before left the page on the last tab it measured; the marker is on the first.
  if (resized && state.tab !== undefined) {
    const first = outlet.getByRole('tab', { name: state.tab, exact: true }).first();
    if ((await first.count()) > 0 && (await first.getAttribute('aria-selected')) !== 'true') {
      await first.click();
      await expect(first).toHaveAttribute('aria-selected', 'true');
    }
  }
  const marker = MARKERS[pattern];
  if (marker !== undefined) await expect(outlet).toContainText(marker);
  // Tabs a phone folds away are recorded at the first width that shows them, before any is chosen.
  state.tab ??= await selectedTab(page);
  if (resized) {
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelector('main.weft-shell-outlet')?.scrollTo(0, 0);
    });
  }
  await reveal[pattern]?.(page);
  await untilQuiet(page);
}

/** Opens a disclosure unless it is already open, so a reveal holds after a resize too. */
async function expand(disclosure: Locator): Promise<void> {
  const details = disclosure.locator('..');
  if (!(await details.evaluate((node) => node.hasAttribute('open')))) await disclosure.click();
  await expect(details).toHaveJSProperty('open', true);
}

/** Types into a picker and chooses the option with that text, as a person does. */
async function choosePicker(page: Page, label: RegExp, option: string): Promise<void> {
  const picker = page.getByRole('combobox', { name: label });
  // A picker ignores clicks while its options load, as Cinder's Combobox does by design.
  await expect(picker).not.toHaveAttribute('aria-busy', 'true');
  await picker.click();
  await page
    .getByRole('option', { name: new RegExp(option) })
    .first()
    .click();
}

/**
 * What a page needs done before it prints a seeded value: the storage page lists keys a page at a
 * time, so it searches for the long key's start and opens the key. `settle` runs a reveal again at
 * each width of a page it resized, so each one leaves a page it already revealed as it is.
 */
const reveal: Readonly<Record<string, (page: Page) => Promise<void>>> = {
  // A record table ends a long value with an ellipsis and keeps the whole of it in the title (row 16c).
  '/settings/models': async (page) => {
    await expect(
      page.locator('.ib-models__identifier .cinder-text', { hasText: LONG_MODEL }),
    ).toBeVisible();
  },
  '/health/runs': async (page) => {
    const table = page.locator('table.weft-workflows-table');
    // The long tag is shown whole, wrapping inside its chip; stacked rows leave tags to the run's page.
    const tag = table.locator('.weft-workflows-table__tag', { hasText: LONG_TAG }).first();
    if ((page.viewportSize()?.width ?? 1280) > 640) await expect(tag).toBeVisible();
    else await expect(tag).toBeHidden();
  },
  // The test delivery's line opens to the tries, each of which got no answer from the address.
  '/hooks/:hook': async (page) => {
    await expand(
      page
        .locator('summary')
        .filter({ hasText: /^\s*Test event/ })
        .first(),
    );
    await expect(page.getByText('No answer').first()).toBeVisible();
  },
  '/hooks': async (page) => {
    // A row says a webhook's host on line two and keeps the whole name and address in the row's
    // one tooltip, the title then line two, since the row is a link (COR-2227).
    await expect(page.locator('.ib-hooks__line').first()).toBeVisible();
    await expect(page.locator(`li[data-hook][title*="${LONG_HOOK_URL}"]`).first()).toBeVisible();
    await expect(page.locator(`li[data-hook][title^="${LONG_HOOK_NAME}"]`).first()).toBeVisible();
  },
  // The whole log is closed until asked for; open it so its lines are measured too.
  '/runs/:run (steps and logs)': async (page) => {
    const logs = page.locator('[data-section="logs"]');
    await expand(logs.locator('summary').filter({ hasText: /^\s*Logs/ }));
    await expect(logs.getByText('finished after the last step')).toBeVisible();
    await expect(logs.getByText(/vvvvvvvvvv/)).toBeVisible();
  },
  // When opens on a schedule, so the builder's Repeats, At and Time zone are measured too.
  '/workflows/:workflow/run (code, on a schedule)': async (page) => {
    await page.getByRole('radio', { name: new RegExp(WORKFLOW_COPY.runSetup.schedule) }).click();
    await expect(page.getByRole('combobox', { name: 'Time zone' })).toBeVisible();
  },
  // The built-in chat asks for an agent, a message and whether to continue one chat.
  '/schedules/new (chat)': async (page) => {
    if (!(await page.getByTestId('new-schedule-chat-input').isVisible())) {
      await choosePicker(page, /^Workflow/, SCHEDULE_COPY.create.chat.label);
    }
    await expect(page.getByTestId('new-schedule-chat-input')).toBeVisible();
    await expect(
      page.getByRole('switch', { name: SCHEDULE_COPY.create.continueLabel }),
    ).toBeVisible();
  },
  // A code-defined workflow follows with its input (this host's declares none, so it is an optional JSON field), then When and the Name.
  '/schedules/new (workflow)': async (page) => {
    if (!(await page.getByTestId('new-schedule-input').isVisible())) {
      await choosePicker(page, /^Workflow/, 'Order processing');
    }
    await expect(page.getByTestId('new-schedule-input')).toBeVisible();
    await expect(page.getByLabel(/^Name/)).toHaveValue('Order processing');
  },
  // The file's header carries Edit, Start run and the "⋯" menu that holds the rest; measure the
  // page only once all three are there.
  '/workflows/:workflow (file)': async (page) => {
    const header = page.locator('[data-page="workflow-detail"] .cinder-page-header__actions');
    for (const name of [
      WORKFLOW_COPY.page.startAction,
      WORKFLOW_COPY.editAction,
      WORKFLOW_COPY.page.menu.label,
    ]) {
      await expect(
        header.getByRole('button', { name }).or(header.getByRole('link', { name })),
      ).toBeVisible();
    }
  },
  // "Starts with" is a prefix read, so the long key is listed as soon as its start is typed. The
  // table cuts it short with an ellipsis, and the pane beside it holds the whole key.
  '/health/storage': async (page) => {
    const name = page.getByTestId('storage-key-name');
    const shown = (await name.isVisible()) ? await name.textContent() : null;
    if (!shown?.includes(LONG_STORAGE_KEY)) {
      await page.getByLabel(STORAGE_COPY.searchLabel).fill('responsive-');
      const key = page.locator(`tr[data-cinder-row-id="${LONG_STORAGE_KEY}"]`);
      await expect(key).toBeVisible();
      await key.click();
    }
    await expect(name).toContainText(LONG_STORAGE_KEY);
  },
};

/**
 * Everything that does not fit on `pattern` at `width`: the page as opened, then each tab it offers
 * (and each tab a tab reveals), one at a time. A finding names the tab it was found on.
 */
async function problemsAt(page: Page, pattern: string, width: number): Promise<string[]> {
  await settle(page, pattern, width, { resizeOpenPage: true });
  const state = CAPTURE_STATE[pattern] ?? EXPECTED_STATE[pattern] ?? 'ready';
  await captureForDesignReview(page, { route: pattern, state, source: 'responsive.spec.ts' });
  const findings = problemsOf(await overflowOf(page));
  const outlet = page.locator('main.weft-shell-outlet');
  const visited = new Set<string>();
  for (let clicks = 0; clicks < 40; clicks += 1) {
    const tabs = await outlet.getByRole('tab').evaluateAll((elements) =>
      elements.map((element) => ({
        name: (element.textContent ?? '').trim(),
        selected: element.getAttribute('aria-selected') === 'true',
        disabled:
          element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true',
        // A tab that opens another page (an agent's Memory) is never the selected tab: that page
        // is measured at its own address.
        opensPage: element.hasAttribute('data-opens-page'),
      })),
    );
    for (const tab of tabs) if (tab.selected) visited.add(tab.name);
    const next = tabs.find((tab) => !visited.has(tab.name) && !tab.disabled && !tab.opensPage);
    if (next === undefined) break;
    visited.add(next.name);
    const trigger = outlet.getByRole('tab').filter({ hasText: next.name }).first();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-selected', 'true');
    await untilQuiet(page);
    await captureForDesignReview(page, {
      route: pattern,
      state,
      tab: next.name,
      source: 'responsive.spec.ts',
    });
    for (const problem of problemsOf(await overflowOf(page))) {
      findings.push(`[tab ${next.name}] ${problem}`);
    }
  }
  return findings;
}

async function providerSnapshot(request: APIRequestContext): Promise<ProviderSnapshot> {
  const response = await request.get('/host/providers');
  expect(response.ok(), 'reading provider snapshot').toBe(true);
  return (await response.json()) as ProviderSnapshot;
}

/**
 * Whether this specification connected Gemini, which the host did not have a key for, so `afterAll`
 * disconnects it again: a later specification on the same host reads which providers are connected.
 */
let connectedGemini = false;

/**
 * Adds a row named `model` to the host's catalog, on Gemini, which has no allowlist, so the host
 * serves it (the end-to-end home restricts Anthropic to two models). Connecting is safe to repeat.
 */
async function addCatalogRow(request: APIRequestContext, model: string): Promise<void> {
  const providerSnapshotBeforeConnect = await providerSnapshot(request);
  connectedGemini ||= !providerSnapshotBeforeConnect.providers.some(
    (entry) => entry.name === 'gemini' && entry.hasKey,
  );
  const connected = await request.put('/host/providers/gemini', {
    data: {
      apiKey: 'e2e-responsive-gemini-key',
      operationId: crypto.randomUUID(),
      expectedRevision: providerSnapshotBeforeConnect.configurationRevision,
    },
  });
  expect(connected.ok(), 'connecting gemini').toBe(true);
  const snapshot = await providerSnapshot(request);
  const edits = snapshot.catalog.filter((edit) => edit.model !== model);
  const put = await request.put('/host/catalog', {
    data: {
      edits: [...edits, { provider: 'gemini', model, basedOn: 'gemini-2.5-pro' }],
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.configurationRevision,
    },
  });
  expect(put.status(), 'adding the long model').toBe(200);
}

/** Takes the row named `model` out of the host's catalog edits, and disconnects Gemini if this file connected it. */
async function removeCatalogRow(request: APIRequestContext, model: string): Promise<void> {
  const snapshot = await providerSnapshot(request);
  const edits = snapshot.catalog.filter((edit) => edit.model !== model);
  const response = await request.put('/host/catalog', {
    data: {
      edits,
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.configurationRevision,
    },
  });
  expect(response.ok(), 'removing the long model').toBe(true);
  if (!connectedGemini) return;
  const connected = await providerSnapshot(request);
  const disconnected = await request.delete('/host/providers/gemini', {
    data: {
      operationId: crypto.randomUUID(),
      expectedRevision: connected.configurationRevision,
    },
  });
  expect(disconnected.status(), 'disconnecting gemini').toBe(200);
  connectedGemini = false;
}

/**
 * Starts a refund run named `title` that waits on its approval, and returns the review's identifier.
 * The chat is titled by what the run was asked, so the review's source line links to a long title.
 */
async function reviewOfRun(
  request: APIRequestContext,
  threadId: string,
  title: string,
): Promise<string> {
  await runToEnd(request, 'demo:tool-runner', threadId, title);
  const review = await waitingReviewOf(request, threadId);
  return review.id;
}

let seed: ResponsiveSeed;
let addresses: Readonly<Record<string, string>>;
let variantAddresses: Readonly<Record<string, string>>;

/**
 * The routes that print the waiting review. A tool approval stops waiting a few minutes after it is
 * asked for, so the one `beforeAll` seeded may be gone by the time a run reaches these routes. Each
 * viewport therefore reads the pending list and rebinds the deep link to this thread's current
 * review before it opens the route.
 */
const NEEDS_WAITING_REVIEW = new Set([
  '/reviews',
  '/chats/:chat (approval waiting)',
  '/reviews (review open)',
]);

async function ensureWaitingReview(request: APIRequestContext): Promise<void> {
  const listed = (await bureauCall(request, 'bureau.reviews.list', { status: 'pending' })) as {
    reviews: { id: string; sessionId?: string }[];
  };
  const current = listed.reviews.find((review) => review.sessionId === REVIEW_THREAD);
  const review = current ?? {
    id: await reviewOfRun(request, REVIEW_THREAD, LONG_REVIEW_TITLE),
    sessionId: REVIEW_THREAD,
  };
  if (seed.review === `bureau:${review.id}`) return;
  seed = { ...seed, review: `bureau:${review.id}` };
  addresses = responsiveAddresses(seed);
  variantAddresses = responsiveVariants(seed);
}

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL: E2E_BASE_URL });
  try {
    await removeAgent(request, AGENT_ID);
    await createAgentFile(request, AGENT_ID, {
      name: AGENT_ID,
      description: LONG_DESCRIPTION,
      // It opts in to A2A, so Settings › A2A prints it and the long address of its card. A longer
      // name would widen the agent facet of Runs, which lists every agent, past a phone.
      a2a: true,
    });
    await removeAgent(request, INSTRUCTIONS_AGENT_ID);
    await createAgentFile(request, INSTRUCTIONS_AGENT_ID, {
      name: INSTRUCTIONS_AGENT_ID,
      description: LONG_DESCRIPTION,
      instructions: LONG_INSTRUCTIONS,
      // The Access tab's largest values, and a tool that asks every time.
      approvals: { 'demo:lookup-order': 'always' },
      limits: {
        cost: { run: 1_000_000, chat: 1_000_000 },
        tools: { calls: 100_000, seconds: 86_400 },
      },
    });
    await runToEnd(request, 'demo:assistant', CHAT_THREAD, 'Say hello');
    await runToEnd(request, TEXT_ECHO_AGENT_NAME, MEMORY_THREAD, LONG_MEMORY);
    const storedMemories = (await bureauCall(request, 'bureau.memory.list', {
      agentId: TEXT_ECHO_AGENT_NAME,
      limit: 100,
    })) as { memories: { id: string; content: string }[] };
    const longMemory = storedMemories.memories.find((memory) =>
      memory.content.includes(LONG_MEMORY),
    );
    const waitingReview = await reviewOfRun(request, REVIEW_THREAD, LONG_REVIEW_TITLE);
    const decidedReview = await reviewOfRun(request, DECIDED_REVIEW_THREAD, LONG_REVIEW_TITLE);
    await bureauCall(request, 'bureau.reviews.resolve', {
      id: decidedReview,
      decision: 'approve',
      round: 0,
    });
    const stored = await request.put(`/v1/storage/${encodeURIComponent(LONG_STORAGE_KEY)}`, {
      headers: { 'content-type': 'application/octet-stream' },
      data: Buffer.from('a value'),
    });
    expect(stored.status(), 'storing the long key').toBeLessThan(300);
    await addCatalogRow(request, LONG_MODEL);
    const listed = await request.get('/v1/workflows?type=order-processing&limit=1');
    const runs = (await listed.json()) as { items?: { id: string }[] };
    const taggedRun = runs.items?.[0]?.id;
    if (taggedRun !== undefined) {
      const tagged = await request.post(`/v1/workflows/${encodeURIComponent(taggedRun)}/tags`, {
        data: { tags: [LONG_TAG] },
      });
      expect(tagged.status(), `tagging the run: ${await tagged.text()}`).toBeLessThan(300);
    }
    const timelineResponse = await request.get(
      `/v1/workflows/${encodeURIComponent(RUN_STEPS_RUN_ID)}/timeline`,
    );
    const stepsTimeline = (await timelineResponse.json()) as { step: number }[];
    const made = await request.post('/v1/schedules', {
      data: {
        type: 'order-processing',
        id: LONG_SCHEDULE_ID,
        description: LONG_SCHEDULE_DESCRIPTION,
        cronExpression: '0 9 * * 1-5',
        timeZone: LONG_SCHEDULE_ZONE,
        input: { orderId: 'responsive-order' },
      },
    });
    expect(made.status(), `creating the long-named schedule: ${await made.text()}`).toBe(201);
    const hook = (await bureauCall(request, 'bureau.hooks.create', {
      name: LONG_HOOK_NAME,
      events: ['goal.attempt.evaluating', 'review.requested', 'definitions.changed'],
      action: { type: 'webhook', url: LONG_HOOK_URL },
      signingSecret: 'responsive-signing-secret-0123456789',
    })) as { id: string };
    // Nothing listens on the address, so the test delivery fails: a failing hook, with a long error.
    await bureauCall(request, 'bureau.hooks.test', { hookId: hook.id });
    // The agent page's Hooks tab lists what is limited to that agent.
    await bureauCall(request, 'bureau.hooks.create', {
      name: LONG_HOOK_NAME,
      events: ['review.requested'],
      scope: { kind: 'agent', id: INSTRUCTIONS_AGENT_ID },
      action: { type: 'notify' },
    });
    seed = {
      chat: CHAT_THREAD,
      agent: AGENT_ID,
      instructionsAgent: INSTRUCTIONS_AGENT_ID,
      memoryAgent: TEXT_ECHO_AGENT_NAME,
      memory: longMemory?.id ?? 'responsive-memory',
      workflow: 'order-processing',
      workflowFile: WORKFLOW_FILE,
      runSetupFile: RUN_SETUP_FILE,
      run: runs.items?.[0]?.id ?? 'responsive-run',
      stepsRun: RUN_STEPS_RUN_ID,
      stepsRunStep: stepsTimeline[1]?.step ?? 1,
      schedule: LONG_SCHEDULE_ID,
      goal: SEEDED_GOAL_RUN_IDENTIFIER,
      hook: hook.id,
      review: `bureau:${waitingReview}`,
      reviewChat: REVIEW_THREAD,
      decidedReview: `bureau:${decidedReview}`,
    };
    await createWorkflowFile(request, RUN_SETUP_FILE, {
      // A signal starts it, because a schedule fires with no input and the schema requires some.
      trigger: { kind: 'signal', name: 'responsive-run-setup-go' },
      steps: [{ kind: 'await-signal', signal: 'responsive-run-setup-wait' }],
      inputSchema: {
        type: 'object',
        properties: {
          [LONG_FIELD]: { type: 'string', description: LONG_FIELD_DESCRIPTION },
          topic: { type: 'string', title: 'Topic' },
        },
        required: ['topic'],
      },
    });
    addresses = responsiveAddresses(seed);
    variantAddresses = responsiveVariants(seed);
  } finally {
    await request.dispose();
  }
});

test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL: E2E_BASE_URL });
  try {
    await removeAgent(request, AGENT_ID);
    await removeAgent(request, INSTRUCTIONS_AGENT_ID);
    await removeWorkflow(request, RUN_SETUP_FILE);
    await rm(await workflowFilePath(request, RUN_SETUP_FILE), { force: true });
    await request.delete(`/v1/storage/${encodeURIComponent(LONG_STORAGE_KEY)}`);
    await removeCatalogRow(request, LONG_MODEL);
    await request.delete(`/v1/schedules/${LONG_SCHEDULE_ID}`);
    const hooks = (await bureauCall(request, 'bureau.hooks.list', {})) as {
      hooks: { id: string; name: string | null }[];
    };
    for (const hook of hooks.hooks) {
      if (hook.name === LONG_HOOK_NAME)
        await bureauCall(request, 'bureau.hooks.delete', { hookId: hook.id });
    }
    const listed = await request.post('/bureau/jsonrpc', {
      data: {
        jsonrpc: '2.0',
        id: 'list',
        method: 'bureau.memory.list',
        params: { agentId: TEXT_ECHO_AGENT_NAME, limit: 100 },
      },
    });
    const body = (await listed.json()) as {
      result?: { memories: { id: string; content: string }[] };
    };
    for (const memory of body.result?.memories ?? []) {
      if (!memory.content.includes(LONG_MEMORY)) continue;
      await request.post('/bureau/jsonrpc', {
        data: {
          jsonrpc: '2.0',
          id: 'forget',
          method: 'bureau.memory.forget',
          params: { agentId: TEXT_ECHO_AGENT_NAME, id: memory.id },
        },
      });
    }
    await deleteChats([CHAT_THREAD, MEMORY_THREAD, REVIEW_THREAD, DECIDED_REVIEW_THREAD]);
  } finally {
    await request.dispose();
  }
});

test('gives every route in the table an address, and every pending route an owner and a route', () => {
  const patterns = routes.filter((route) => route.redirect === undefined).map((r) => r.pattern);
  expect(Object.keys(addresses).toSorted()).toEqual(patterns.toSorted());
  for (const entry of pending) {
    expect(patterns, entry.pattern).toContain(entry.pattern);
    expect(entry.issue, entry.pattern).toMatch(/^COR-\d+$/);
  }
  expect(new Set(pending.map((entry) => entry.pattern)).size).toBe(pending.length);
});

test('/agents/:agent/hooks keeps the last switch reachable above the phone tabs at 320px', async ({
  page,
}) => {
  const route = '/agents/:agent/hooks';
  await settle(page, route, 320, { height: 640 });
  const outlet = page.locator('main.weft-shell-outlet');
  const tabBar = page.getByRole('navigation', { name: 'Main tabs', exact: true });
  const toggle = page.getByTestId('agent-hooks').getByRole('switch').last();
  await expect(toggle).toBeVisible();
  await outlet.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const boxes = await readBoxes(page, { outlet, tabBar, toggle });
  expect(boxes.toggle.y).toBeGreaterThanOrEqual(boxes.outlet.y);
  expect(boxes.toggle.y + boxes.toggle.height).toBeLessThanOrEqual(boxes.tabBar.y);
  expect(boxes.toggle.y + boxes.toggle.height).toBeLessThanOrEqual(
    boxes.outlet.y + boxes.outlet.height,
  );
  await toggle.click({ trial: true });
  await captureForDesignReview(page, {
    route,
    state: 'last hook switch at scroll end',
    source: 'responsive.spec.ts',
  });
});

test.describe('the measurement', () => {
  /** Appends `html` to the outlet of a settled page at 375 pixels and measures it. */
  async function measureInjected(page: Page, html: string): Promise<string[]> {
    await settle(page, '/reviews', 375);
    await page.evaluate((markup) => {
      const holder = document.createElement('div');
      holder.innerHTML = markup;
      document.querySelector('main.weft-shell-outlet')!.append(holder);
    }, html);
    return problemsOf(await overflowOf(page));
  }

  test('passes a page that fits', async ({ page }) => {
    await settle(page, '/reviews', 375);
    expect(problemsOf(await overflowOf(page))).toEqual([]);
  });

  test('fails a box that reaches past the viewport', async ({ page }) => {
    const problems = await measureInjected(page, '<div style="width: 2000px">wide</div>');
    expect(problems.join('\n')).toContain('escapes: div');
  });

  test('passes a scrolling region that holds up to twice the viewport, and fails one that holds more', async ({
    page,
  }) => {
    const fits = await measureInjected(
      page,
      '<div style="overflow-x: auto; width: 300px"><div style="width: 700px">table</div></div>',
    );
    expect(fits).toEqual([]);
    const tooWide = await measureInjected(
      page,
      '<div style="overflow-x: auto; width: 300px"><div style="width: 2000px">table</div></div>',
    );
    expect(tooWide.join('\n')).toContain('scrolls: div holds');
  });

  test('passes a line truncated with an ellipsis, and fails content clipped without one', async ({
    page,
  }) => {
    const truncated = await measureInjected(
      page,
      '<div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 200px">' +
        `${'k'.repeat(2000)}</div>`,
    );
    expect(truncated).toEqual([]);
    const clipped = await measureInjected(
      page,
      '<div style="overflow-x: clip; width: 200px"><div style="width: 2000px">cut</div></div>',
    );
    expect(clipped.join('\n')).toContain('cut off: div holds');
  });
});

for (const pattern of ['/health/runs', '/workflows/:workflow/runs']) {
  test(`${pattern} keeps revision and updated readable at doubled text`, async ({ page }) => {
    await settle(page, pattern, 1280);
    const table = page.locator('table.weft-workflows-table');
    await expect(table.locator('tbody .weft-workflows-table__time').first()).toBeVisible();
    await page.evaluate(() => {
      const elements = [...document.querySelectorAll('body *')];
      const sizes = elements.map((item) => Number.parseFloat(getComputedStyle(item).fontSize));
      elements.forEach((item, index) => {
        if (item instanceof HTMLElement) item.style.fontSize = `${(sizes[index] ?? 0) * 2}px`;
      });
    });
    const result = await table.evaluate((element) => {
      const headers = [...element.querySelectorAll('thead th')];
      const revision = headers.find((header) => header.textContent?.trim() === 'Revision');
      const updated = headers.find((header) => header.textContent?.trim() === 'Updated');
      if (!revision || !updated) throw new Error('Workflow headers are missing');
      const rows = [...element.querySelectorAll('tbody tr')];
      const times = [...element.querySelectorAll('tbody .weft-workflows-table__time')];
      const textBox = (node: Element) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
      };
      return {
        separation: textBox(updated).left - textBox(revision).right,
        headersFit: headers
          .filter((header) => header.textContent?.trim())
          .every((header) => {
            const text = textBox(header);
            const bounds = header.getBoundingClientRect();
            return text.left >= bounds.left && text.right <= bounds.right;
          }),
        statusesFit:
          rows.length > 0 &&
          rows.every((row) => {
            const cell = row.querySelector('[data-cinder-stack="status"]');
            if (!cell) return false;
            const text = textBox(cell);
            const bounds = cell.getBoundingClientRect();
            return text.left >= bounds.left && text.right <= bounds.right;
          }),
        timesFit:
          times.length === rows.length &&
          times.length > 0 &&
          times.every((time) => {
            const cell = time.closest('td');
            const visibleText = [...time.childNodes].find(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            );
            if (!cell || !visibleText) return false;
            const range = document.createRange();
            range.selectNodeContents(visibleText);
            const text = range.getBoundingClientRect();
            const bounds = cell.getBoundingClientRect();
            return text.left >= bounds.left && text.right <= bounds.right;
          }),
      };
    });
    expect(result.separation).toBeGreaterThan(0);
    expect(result.headersFit).toBe(true);
    expect(result.statusesFit).toBe(true);
    expect(result.timesFit).toBe(true);
    if (pattern === '/workflows/:workflow/runs') {
      await expect(page.locator('.weft-shell-outlet')).toHaveAttribute('data-width', 'content');
      const open = page.getByRole('link', { name: 'Open the workflow', exact: true });
      await expect(open).toBeVisible();
      await expect(page.locator('p').filter({ has: open })).toContainText(
        'start. Open the workflow',
      );
      const search = page.getByRole('searchbox', { name: 'Filter by workflow ID prefix' });
      await expect(search).toBeVisible();
      const placeholderFits = await search.evaluate((element) => {
        if (!(element instanceof HTMLInputElement)) return false;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (context === null) return false;
        const style = getComputedStyle(element);
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const available =
          element.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        return context.measureText(element.placeholder).width <= available;
      });
      expect(placeholderFits).toBe(true);
    }
  });

  test(`${pattern} at 768 pixels: one Updated column, a Type that tells runs apart, one line for the revision`, async ({
    page,
  }) => {
    await settle(page, pattern, 768);
    const table = page.locator('table.weft-workflows-table');
    await expect(table).toBeVisible();

    // One Updated column in place of Created and Updated, with the Created time in each cell's
    // title and, visually hidden, in its text. The tags are Type's second line, not a column.
    const headerTexts = await table.locator('thead tr > *').allInnerTexts();
    const headers = headerTexts.map((text) => text.trim());
    expect(headers).toContain('Updated');
    expect(headers).not.toContain('Created');
    expect(headers).not.toContain('Tags');
    await expect(table.locator('thead th', { hasText: 'Updated' })).not.toHaveAttribute('title');
    expect(await table.locator('tbody .weft-workflows-table__created').count()).toBeGreaterThan(0);

    // No sideways scroll: the table's right edge is on its container's, and Updated is whole.
    const fit = await table.evaluate((element) => {
      const scroll = element.closest('.cinder-table-scroll') as HTMLElement;
      const box = scroll.getBoundingClientRect();
      const tableBox = element.getBoundingClientRect();
      const updated = Array.from(element.querySelectorAll('thead th')).find(
        (cell) => cell.textContent?.trim() === 'Updated',
      ) as HTMLElement;
      const column = Array.from(updated.parentElement?.children ?? []).indexOf(updated);
      const cells = Array.from(element.querySelectorAll('tbody tr')).map(
        (row) => row.children[column] as HTMLElement,
      );
      // The table sits inside the frame's border, so its edge is compared with the content edge.
      const inner = box.right - Number.parseFloat(getComputedStyle(scroll).borderRightWidth);
      const limit = inner + 0.5;
      return {
        scrolls: scroll.scrollWidth > scroll.clientWidth + 1,
        edge: Math.abs(tableBox.right - inner),
        headerWhole: updated.scrollWidth <= updated.clientWidth + 1,
        headerInside: updated.getBoundingClientRect().right <= limit,
        valuesWhole: cells.every(
          (cell) =>
            cell.scrollWidth <= cell.clientWidth + 1 && cell.getBoundingClientRect().right <= limit,
        ),
      };
    });
    expect(fit.scrolls).toBe(false);
    expect(fit.edge).toBeLessThanOrEqual(1);
    expect(fit.headerWhole && fit.headerInside).toBe(true);
    expect(fit.valuesWhole).toBe(true);

    // Every tag is whole: it wraps inside its chip, and nothing in it is cut or clipped.
    const tagReads = await table.locator('tbody .weft-workflows-table__tag').evaluateAll((tags) =>
      tags.map((tag) => {
        const cell = tag.closest('th, td') as HTMLElement;
        return {
          text: (tag.textContent ?? '').trim(),
          overflowing: tag.scrollWidth > tag.clientWidth + 1,
          insideCell: tag.getBoundingClientRect().right <= cell.getBoundingClientRect().right + 1,
          ellipsis: getComputedStyle(tag).textOverflow === 'ellipsis',
        };
      }),
    );
    for (const read of tagReads) {
      expect(read.overflowing || read.ellipsis, `tag "${read.text}" is whole`).toBe(false);
      expect(read.insideCell, `tag "${read.text}" stays inside its cell`).toBe(true);
    }

    const times = table.locator('tbody .weft-workflows-table__time');
    expect(await times.count()).toBeGreaterThan(0);
    for (const title of await times.evaluateAll((all) =>
      all.map((element) => element.getAttribute('title') ?? ''),
    )) {
      expect(title).toMatch(/Created \d{4}-\d{2}-\d{2}T/);
    }

    // Each row leads with the workflow's name, whole, and shows its run identifier beside it as
    // secondary monospace text on one line, with the whole of it in its title.
    // A workflow's own runs lead with when each started; the fleet's lead with the workflow.
    const typeColumn = headers.indexOf(pattern === '/health/runs' ? 'Type' : 'Started');
    const idColumn = headers.indexOf('Workflow ID');
    expect(typeColumn).toBeGreaterThanOrEqual(0);
    expect(typeColumn).toBeLessThan(idColumn);
    const reads = await table.locator('tbody tr').evaluateAll((rows) =>
      rows.map((row) => {
        const link = row.querySelector<HTMLElement>('.weft-workflows-table__run-link');
        const id = row.querySelector<HTMLElement>('.weft-workflows-table__id');
        return {
          name: (link?.innerText ?? '').trim(),
          nameWhole: link !== null && link.scrollWidth <= link.clientWidth + 1,
          nameFamily: link === null ? '' : getComputedStyle(link).fontFamily,
          id: (id?.textContent ?? '').trim(),
          idTitle: id?.title ?? '',
          idFits: id !== null && id.scrollWidth <= id.clientWidth + 1,
          idFamily: id === null ? '' : getComputedStyle(id).fontFamily,
        };
      }),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read.name, 'a row leads with its workflow name').not.toBe('');
      expect(read.nameWhole, `name "${read.name}" is whole`).toBe(true);
      expect(read.idFits, `the end of id "${read.id}" shows`).toBe(true);
      expect(read.idTitle, 'the title holds the whole identifier').toBe(read.id);
      expect(read.idFamily, 'the identifier is monospace').not.toBe(read.nameFamily);
    }

    // The shortened revision is one line in its column.
    const revision = table.locator('.weft-workflows-table__revision').first();
    await expect(revision).toBeVisible();
    const measured = await revision.evaluate((element) => {
      const style = getComputedStyle(element);
      const wrapper = element.closest('.cinder-tooltip-wrapper') as HTMLElement | null;
      const cell = element.closest('td') as HTMLElement | null;
      return {
        text: element.textContent?.trim(),
        whiteSpace: style.whiteSpace,
        height: element.getBoundingClientRect().height,
        fontSize: Number.parseFloat(style.fontSize),
        clipped: element.scrollWidth > element.clientWidth,
        revision: {
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          width: element.getBoundingClientRect().width,
        },
        wrapper:
          wrapper === null
            ? null
            : {
                clientWidth: wrapper.clientWidth,
                scrollWidth: wrapper.scrollWidth,
                width: wrapper.getBoundingClientRect().width,
              },
        cell:
          cell === null
            ? null
            : {
                clientWidth: cell.clientWidth,
                scrollWidth: cell.scrollWidth,
                width: cell.getBoundingClientRect().width,
              },
      };
    });
    expect(measured.whiteSpace).toBe('nowrap');
    expect(measured.height).toBeLessThan(measured.fontSize * 2);
    expect(measured.clipped, `revision fit ${JSON.stringify(measured)}`).toBe(false);
  });
}

for (const route of routes) {
  if (route.redirect !== undefined) continue;
  const owner = pending.find((entry) => entry.pattern === route.pattern);

  if (owner === undefined) {
    test(`${route.pattern} fits at 375, 768 and 1280 pixels, on every tab`, async ({ page }) => {
      for (const width of WIDTHS) {
        if (NEEDS_WAITING_REVIEW.has(route.pattern)) await ensureWaitingReview(page.request);
        expect(
          await problemsAt(page, route.pattern, width),
          `${route.pattern} at ${width}px`,
        ).toEqual([]);
      }
    });
  } else {
    test(`${route.pattern} still overflows, which ${owner.issue} owns (remove it from pending once it fits)`, async ({
      page,
    }) => {
      const failing: number[] = [];
      for (const width of WIDTHS) {
        const problems = await problemsAt(page, route.pattern, width);
        if (problems.length > 0) failing.push(width);
      }
      expect(failing.length, `${route.pattern} fits now; remove it from pending`).toBeGreaterThan(
        0,
      );
      for (const width of owner.failsAt ?? []) {
        expect(failing, `${route.pattern} fits at ${width}px now; narrow its failsAt`).toContain(
          width,
        );
      }
    });
  }
}

/**
 * A `fit` table below a phone's width is a list of flat rows (COR-2364, Cinder Table). Measures the
 * rows of the table in `scope` against the layout the design review agreed: the table and the
 * document do not scroll sideways, a row's title, status and field labels start at one x, the
 * status word is whole, the end value shares the title's first-line baseline and ends at the row's
 * inline end, every cell that is not empty is drawn with its header text as its label, and the rows
 * are flat, divided by one 1px line, with none after the last.
 */
async function stackedRowProblems(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((scopeSelector) => {
    const problems: string[] = [];
    const table = document.querySelector<HTMLTableElement>(`${scopeSelector} table`);
    if (table === null) return ['no table'];
    if (table.scrollWidth > table.clientWidth) problems.push('the table scrolls sideways');
    const box = table.parentElement;
    if (box !== null && box.scrollWidth > box.clientWidth) problems.push('the scroll box scrolls');
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) {
      problems.push('the document scrolls sideways');
    }
    if (getComputedStyle(table).display === 'table') problems.push('the table did not stack');
    const rows = Array.from(table.querySelectorAll<HTMLElement>(':scope > tbody > tr'));
    if (rows.length === 0) problems.push('no rows');
    const baselineOf = (element: Element): number | undefined => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node !== null && (node.textContent ?? '').trim() === '') node = walker.nextNode();
      if (node === null) return undefined;
      const probe = document.createElement('span');
      probe.style.cssText = 'display:inline-block;width:0;height:0';
      node.parentNode?.insertBefore(probe, node);
      const bottom = probe.getBoundingClientRect().bottom;
      probe.remove();
      return bottom;
    };
    rows.forEach((row, index) => {
      const where = `row ${index + 1}`;
      const style = getComputedStyle(row);
      if (Number.parseFloat(style.borderTopLeftRadius) > 0) problems.push(`${where} has a radius`);
      if (style.boxShadow !== 'none') problems.push(`${where} has a shadow`);
      const last = index === rows.length - 1;
      if (
        last ? Number.parseFloat(style.borderBottomWidth) !== 0 : style.borderBottomWidth !== '1px'
      ) {
        problems.push(`${where} has a ${style.borderBottomWidth} bottom line`);
      }
      const title = row.querySelector<HTMLElement>('[data-cinder-stack-title]');
      if (title === null) {
        problems.push(`${where} has no title`);
        return;
      }
      const left = title.getBoundingClientRect().left;
      for (const cell of Array.from(row.children) as HTMLElement[]) {
        const empty = cell.hasAttribute('data-cinder-stack-empty');
        if (empty) {
          if (getComputedStyle(cell).display !== 'none')
            problems.push(`${where} draws an empty cell`);
          continue;
        }
        const part = cell.getAttribute('data-cinder-stack');
        const label = cell.getAttribute('data-cinder-stack-label') ?? '';
        if (part !== 'end' && Math.abs(cell.getBoundingClientRect().left - left) > 1) {
          problems.push(`${where}: ${label} starts at a different x from the title`);
        }
        if (part === 'status' && cell.scrollWidth > cell.clientWidth) {
          problems.push(`${where}: the status is clipped`);
        }
        if (part === 'end') {
          const end = baselineOf(cell);
          const heading = baselineOf(title);
          if (end === undefined || heading === undefined || Math.abs(end - heading) > 1) {
            problems.push(`${where}: the end value is off the title's baseline`);
          }
          const rowBox = row.getBoundingClientRect();
          const inset = Number.parseFloat(style.paddingRight);
          if (Math.abs(cell.getBoundingClientRect().right - (rowBox.right - inset)) > 1) {
            problems.push(`${where}: the end value is not at the row's inline end`);
          }
        }
        if (cell !== title && part === null) {
          const content = getComputedStyle(cell, '::before').content.replace(/^"|"$/g, '');
          if (label === '' || content !== label) problems.push(`${where}: ${label} has no label`);
        }
      }
    });
    return problems;
  }, scope);
}

for (const width of [768, 1280]) {
  test(`Models is a four-column table at ${width} pixels`, async ({ page }) => {
    await settle(page, '/settings/models', width);
    const section = page.locator('[data-section="models"]');
    expect(await section.locator('table').evaluate((el) => getComputedStyle(el).display)).toBe(
      'table',
    );
    await expect(section.locator('thead th')).toHaveCount(4);
    // The stacked sort control is in the server's HTML of a sortable fit table, and CSS draws it
    // only in the card form, so a wide table holds it hidden (COR-2771).
    await expect(section.locator('.cinder-table__stack-sort')).toBeHidden();
  });
}

for (const width of [320, 375]) {
  test(`Models stacks as flat rows at ${width} pixels`, async ({ page }) => {
    await settle(page, '/settings/models', width);
    expect(await stackedRowProblems(page, '[data-section="models"]')).toEqual([]);
    // Sorting stays reachable on a phone: one Select above the rows, the header buttons out of the tab order.
    await expect(page.locator('[data-section="models"] .cinder-table__stack-sort')).toHaveCount(1);
    // The sort control is compact at the rows' inline end, drawn at most 36px tall with a 44px hit area.
    const sort = await page
      .locator('[data-section="models"] .cinder-table__stack-sort')
      .evaluate((box) => {
        const select = box.querySelector('select') as HTMLSelectElement;
        const hit = box.querySelector('.cinder-table__stack-sort-hit') as HTMLElement;
        const table = box.parentElement?.querySelector('table') as HTMLElement;
        const row = table.querySelector('tbody tr') as HTMLElement;
        return {
          selectHeight: select.getBoundingClientRect().height,
          hitHeight: hit.getBoundingClientRect().height,
          selectWidth: select.getBoundingClientRect().width,
          boxWidth: box.getBoundingClientRect().width,
          selectRight: select.getBoundingClientRect().right,
          rowsRight: row.getBoundingClientRect().right,
          options: Array.from(select.options).map((option) => option.textContent ?? ''),
        };
      });
    const models = page.locator('[data-section="models"]');
    const picker = models.getByRole('combobox', { name: 'Sort by', exact: true });
    await expect(picker).toBeEnabled();
    for (const column of ['Model', 'Context']) {
      const header = models.locator('thead th[aria-sort]').filter({ hasText: column });
      for (const direction of ['ascending', 'descending']) {
        await picker.selectOption({ label: `${column} ${direction}` });
        await expect(header).toHaveAttribute('aria-sort', direction);
      }
    }
    expect(sort.selectHeight).toBeLessThanOrEqual(36);
    expect(sort.hitHeight).toBeGreaterThanOrEqual(43.5);
    expect(sort.selectWidth).toBeLessThan(sort.boxWidth);
    // The control keeps 4px of room inside its scroll box for its focus ring, so it ends 4px short
    // of the rows' edge.
    expect(Math.abs(sort.selectRight - (sort.rowsRight - 4))).toBeLessThanOrEqual(1);
    expect(
      sort.options.filter((option) => option.trim().endsWith(' ascending')).length,
    ).toBeGreaterThan(0);
  });

  test(`Internal workflows stacks as flat rows at ${width} pixels`, async ({ page }) => {
    await settle(page, '/internal-workflows', width);
    const rows = page.locator('[data-page="internal-workflows"] tbody tr');
    // This host's engine registers none of the Bureau's own types (see MARKERS), so the table is
    // measured where the Bureau's host lists them.
    test.skip((await rows.count()) === 0, 'this host lists no internal workflows');
    expect(await stackedRowProblems(page, '[data-page="internal-workflows"]')).toEqual([]);
    // Tapping the card outside its link opens the workflow's runs; the link's ::after covers the row.
    const row = rows.first();
    const box = (await row.boundingBox())!;
    await page.mouse.click(box.x + box.width - 4, box.y + box.height - 4);
    await expect(page).toHaveURL(/\/workflows\/.+\/runs/);
  });
}

test('the scoped engine workflow table stacks its runs at 320 pixels, with no sideways scroll and no selection box', async ({
  page,
}) => {
  await settle(page, '/workflows/:workflow/runs', 320);
  const table = page.locator('table.weft-workflows-table');
  await expect(table).toBeVisible();
  // A phone shows each run as stacked lines, the name first, and no row selection (no bulk action there).
  expect(await table.evaluate((element) => getComputedStyle(element).display)).not.toBe('table');
  await expect(table.getByRole('checkbox')).toHaveCount(0);
  await expect(table.locator('tbody .weft-workflows-table__run-link').first()).toBeVisible();
  const scroller = page.locator('.cinder-table-scroll');
  expect(await scroller.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

// The names do not depend on the seed's values, only the addresses do.
const VARIANTS = Object.keys(responsiveVariants({ workflowFile: WORKFLOW_FILE } as ResponsiveSeed));
for (const variant of VARIANTS) {
  test(`${variant} fits at 375, 768 and 1280 pixels, on every tab`, async ({ page }) => {
    for (const width of WIDTHS) {
      if (NEEDS_WAITING_REVIEW.has(variant)) await ensureWaitingReview(page.request);
      expect(await problemsAt(page, variant, width), `${variant} at ${width}px`).toEqual([]);
    }
  });
}
