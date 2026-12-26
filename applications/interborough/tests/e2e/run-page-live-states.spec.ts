/**
 * The run page (`/runs/:run`) in the captioned states the sample world does not hold (COR-2424,
 * design rows 54l, 54f, 56g and 06b), captured for the design review on a desktop and a phone. Each
 * state is the sample world's own run with the host's answers rewritten by route stubbing, the way
 * `runs-states.spec.ts` builds its `row states` variant: the failed Release notes run answers as a
 * run you started by hand on the current version, still going at step 2 of 4 (54l, 54p), and as one
 * parked on the signal `notes-approved` (56g), the finished chat run answers as a run that is still
 * at its first call, with its message bar docked (06b), and
 * the finished chat run itself holds Run again because no provider is connected (54f).
 *
 * Not run on this host (the browser suites run on GitHub, `main.yml`).
 */
import type { Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW_MILLISECONDS, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { assertedWidths } from './asserted-widths.ts';
import { isBureauCall, rewriteBureauAnswer } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { touchHeight } from './hit-area.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'run-page-live-states.spec.ts';
const WIDTHS = [1280, 375] as const;
/**
 * The cases that only say what a run's page reads (a run you started and still going, one parked on
 * a signal, one tried three times) are read in-process by `run-detail-engine-runs.test.ts` and run
 * only while the design review captures, at both widths. Every night the browser keeps the docked
 * message bar of a running chat (at 1280 and on a phone, where it sits above the tab bar) and Run
 * again's caption below its button (at 1280).
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;
const DESKTOP_WIDTHS = assertedWidths(WIDTHS);
const PHONE_WIDTHS = assertedWidths(WIDTHS, { phone: true });

type JsonRecord = Record<string, unknown>;

/** Answers the Bureau operation `method` with its own answer rewritten by `rewrite`; others pass through. */
async function rewriteOperation(
  page: Page,
  method: string,
  rewrite: (result: JsonRecord, params: JsonRecord) => JsonRecord,
): Promise<void> {
  await page.route(isBureauCall, async (route: Route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      params?: JsonRecord;
    };
    if (body.method !== method) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const answer = (await response.json()) as { result?: JsonRecord };
    await route.fulfill({
      response,
      json: { ...answer, result: rewrite(answer.result ?? {}, body.params ?? {}) },
    });
  });
}

/** A further rewrite of the engine's state and of the Bureau's record of an instance. */
interface InstanceRewrite {
  readonly engine?: (state: JsonRecord) => JsonRecord;
  readonly record?: (record: JsonRecord) => JsonRecord;
}

/**
 * Makes the sample world's failed Release notes run answer as a run still going: the engine says
 * `running` since `startedMilliseconds` before the sample clock, the Bureau's record agrees, and the
 * history ends without its terminal event.
 */
async function answerAsRunningInstance(
  page: Page,
  runId: string,
  startedMilliseconds: number,
  waitingForSignals: readonly string[],
  also: InstanceRewrite = {},
): Promise<void> {
  const startedAt = SAMPLE_NOW_MILLISECONDS - startedMilliseconds;
  // One handler for each answer: a second handler's `route.fetch()` would go to the network and
  // undo the first's rewrite, so a further rewrite (`also`) is applied inside these.
  await rewriteOperation(page, 'weft.workflows.get', (state, params) => {
    if (params['workflowId'] !== runId) return state;
    delete state['error'];
    delete state['errorStack'];
    delete state['failureCategory'];
    delete state['result'];
    const running = {
      ...state,
      status: 'running',
      createdAt: startedAt,
      updatedAt: SAMPLE_NOW_MILLISECONDS - 1000,
      ...(waitingForSignals.length === 0 ? {} : { waitingForSignals }),
    };
    return also.engine?.(running) ?? running;
  });
  await rewriteOperation(page, 'bureau.workflows.runs.get', (record) => {
    const running = {
      ...record,
      status: 'running',
      error: null,
      finishReason: null,
      createdAt: new Date(startedAt).toISOString(),
      updatedAt: new Date(SAMPLE_NOW_MILLISECONDS - 1000).toISOString(),
    };
    return also.record?.(running) ?? running;
  });
  await rewriteOperation(page, 'bureau.workflows.runs.history', (history) => ({
    ...history,
    events: ((history['events'] as JsonRecord[] | undefined) ?? []).filter(
      (event) => event['type'] !== 'file-workflow:run-terminal',
    ),
  }));
}

/** The principal the local, uncredentialed caller is (`weft.system.principal`'s subject). */
const LOCAL_PRINCIPAL = 'anonymous:local';

/** One JSON-RPC call to the sample world's Bureau, as the local caller. */
async function bureauResult<T>(method: string, params: JsonRecord): Promise<T> {
  const response = await fetch(new URL('/bureau/jsonrpc', E2E_SHOWCASE_URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params }),
  });
  const body = (await response.json()) as { result?: T; error?: unknown };
  if (body.result === undefined) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

/**
 * Makes the Release notes instance one a person started by hand from the workflow's page, on the
 * workflow's current version, with the one field a person fills in (rows 54l and 54p): the Bureau's
 * record names the viewer as its origin and the current version as the one it runs, while the engine
 * presents that one field and empty, editable tags. The schedule-fired run the sample world holds would read the
 * Schedule chain and "1.2.0, older version".
 */
async function personStarted(): Promise<InstanceRewrite> {
  const file = await bureauResult<{ version: string | null }>('bureau.workflows.get', {
    id: 'release-notes',
  });
  const current = file.version;
  if (current === null) throw new Error('Release notes has no current version.');
  // The record keeps the actual manual envelope and person origin (`workflow-runtime.ts`). The live
  // state presents the row's one visible input field, instead of the envelope's JSON-only metadata.
  const origin = { kind: 'person', principal: LOCAL_PRINCIPAL, surface: 'web' };
  const trigger = { kind: 'manual', input: { branch: 'main' }, origin };
  return {
    engine: (state) => ({
      ...state,
      input: { branch: 'main' },
      tags: [],
      versionTuple: {
        ...(state['versionTuple'] as JsonRecord | undefined),
        workflowVersion: current,
      },
    }),
    record: (record) => ({ ...record, origin, trigger, workflowVersion: current }),
  };
}

/**
 * Makes the chat's thread read as the run still at its first call (row 06b): the message that
 * started it is sent as the run starts, the call is made `callAfterMilliseconds` later and has no
 * result yet, and there is no reply. Every row of the thread after the run's first call is dropped.
 */
async function answerThreadAsInFlight(
  page: Page,
  runId: string,
  startedAt: number,
  callAfterMilliseconds: number,
  title?: string,
): Promise<void> {
  if (title !== undefined) {
    await rewriteOperation(page, 'bureau.contexts.get', (context) => ({ ...context, title }));
  }
  await page.route('**/ag-ui/threads/*/messages', async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as JsonRecord & { messages?: JsonRecord[] };
    const rows = body.messages ?? [];
    const firstCall = rows.findIndex(
      (row) =>
        String(row['id']).startsWith(`${runId}:`) &&
        row['role'] === 'assistant' &&
        Array.isArray(row['toolCalls']) &&
        row['toolCalls'].length > 0,
    );
    if (firstCall === -1) {
      await route.fulfill({ response, json: body });
      return;
    }
    const lastUser = rows.slice(0, firstCall).findLastIndex((row) => row['role'] === 'user');
    const messages = rows.slice(0, firstCall + 1).map((row, index) => {
      const captioned =
        title === undefined
          ? row
          : (JSON.parse(JSON.stringify(row).replaceAll('4468', '4472')) as JsonRecord);
      if (index === lastUser) return { ...captioned, createdAt: new Date(startedAt).toISOString() };
      if (index === firstCall) {
        return {
          ...captioned,
          createdAt: new Date(startedAt + callAfterMilliseconds).toISOString(),
        };
      }
      return captioned;
    });
    await route.fulfill({ response, json: { ...body, messages } });
  });
  // The run's own stream is held open with nothing on it: the Bureau's stream of the finished run
  // would hand the page its reply and its terminal status.
  await page.route('**/bureau/v1/subscriptions/bureau.tasks.events**', () => {
    // Never answered: the stream stays connecting.
  });
}

/** Opens `path` at `width` and waits until the run's header says its status. */
async function openRun(
  page: Page,
  path: string,
  width: number,
  now: number = SAMPLE_NOW_MILLISECONDS,
): Promise<void> {
  await page.clock.setFixedTime(now);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  await expect(page.locator('[data-run-header] [data-status-word]')).toBeVisible();
}

for (const width of WIDTHS) {
  // The route leads the title, so a design review's route filter (`--grep '/runs/:run'`) runs these.
  test.describe(`/runs/:run at ${String(width)} pixels`, () => {
    if (width <= 600) test.use({ hasTouch: true, isMobile: true });

    if (CAPTURING) {
      test('a Release notes run you started, still going, says when it started and its step, and offers no Run again (54l, 54p)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await answerAsRunningInstance(page, world.runs.failed, 40_000, [], await personStarted());
        await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);

        const header = page.locator('[data-run-header]');
        await expect(header).toContainText(/Running\s*started 40s ago\s*step 2 of 4/i);
        await expect(header.getByRole('link', { name: 'Run again' })).toHaveCount(0);
        await expect(header.getByRole('button', { name: 'Run again' })).toHaveCount(0);
        // Started by names the viewer, the manual launch and the current run (54l).
        const lineage = page.getByTestId('run-lineage');
        await expect(lineage.getByRole('listitem')).toHaveText([
          /^You$/,
          /^Run Release notes Mon, Nov 2, 10:45\sAM$/,
          /^This run$/,
        ]);
        await expect(lineage).not.toContainText('Schedule');
        // The current version, and the branch the person gave it (54p).
        await expect(page.getByText(/1\.3\.0\s+Current version/)).toBeVisible();
        await expect(page.locator('[data-section="input-output"]')).toContainText(/Branch\s*main/);
        await expect(page.locator('[data-section="input-output"]')).toContainText('1 field');
        await expect(page.locator('[data-section="input-output"]')).not.toContainText(
          'in JSON only',
        );
        // The spinner and the sentence beside it share a center line.
        const offset = await page.locator('.ib-run__pending').evaluate((note) => {
          const middle = (box: DOMRect) => (box.top + box.bottom) / 2;
          const words = document.createRange();
          words.selectNodeContents(note);
          words.setStartAfter(note.querySelector('span')!);
          const spinner = note.querySelector('.cinder-spinner')!.getBoundingClientRect();
          return Math.abs(middle(spinner) - middle(words.getBoundingClientRect()));
        });
        expect(offset).toBeLessThanOrEqual(1);
        const details = page.getByRole('complementary', { name: 'Run details' });
        await expect(details).toContainText(/Tags\s*None/);
        await expect(details.getByRole('button', { name: 'Add a tag' })).toBeVisible();
        await expect(details.locator('.cinder-description-list__tag')).toHaveCount(0);
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'live instance',
          source: SOURCE,
        });
      });
    }

    if (CAPTURING) {
      test('a live run whose active step streams shows its output so far under that step, with a still cursor and no live region (54m)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const streamKey = 'release-notes-draft';
        await answerAsRunningInstance(page, world.runs.failed, 40_000, [], await personStarted());
        // The engine's timeline names the stream the active step (step 2) writes to.
        await page.route(isBureauCall, async (route: Route) => {
          const body = route.request().postDataJSON() as { method?: string; params?: JsonRecord };
          if (
            body.method !== 'weft.workflows.timeline.get' ||
            body.params?.['workflowId'] !== world.runs.failed
          ) {
            await route.fallback();
            return;
          }
          const response = await route.fetch();
          const answer = (await response.json()) as { result: JsonRecord[] };
          let renamed = false;
          const result = answer.result.map((entry) => {
            if (renamed || entry['documentStep'] !== 1) return entry;
            renamed = true;
            return { ...entry, operationType: 'stream', operationLabel: streamKey };
          });
          if (!renamed) throw new Error('The run’s timeline holds no entry for step 2.');
          await route.fulfill({ response, json: { ...answer, result } });
        });
        // What the step has written so far, as the Bureau answers the stream's chunks.
        await page.route(isBureauCall, async (route: Route) => {
          const body = route.request().postDataJSON() as { method?: string; id?: unknown };
          if (body.method !== 'weft.workflows.streams.chunks') {
            await route.fallback();
            return;
          }
          await route.fulfill({
            json: {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                chunks: [
                  { sequence: 0, value: { text: 'Merged changes since 1.2.0: ' } },
                  { sequence: 1, value: { text: 'the checkout rewrite, ' } },
                  { sequence: 2, value: { text: 'two bug fixes and a new export' } },
                ],
              },
            },
          });
        });
        await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);

        const partial = page.locator('[data-section="what-happened"] [data-partial-output]');
        await expect(partial).toBeVisible();
        await expect(partial).toContainText(
          'Merged changes since 1.2.0: the checkout rewrite, two bug fixes and a new export',
        );
        // It sits under the active step's own entry, never under a finished one.
        await expect(
          page.locator('li[data-state="current"]').locator('[data-partial-output]'),
        ).toHaveCount(1);
        const cursor = partial.locator('[data-partial-cursor]');
        await expect(cursor).toHaveCount(1);
        await expect(cursor).toHaveAttribute('aria-hidden', 'true');
        // The text grows in place, so nothing around it announces every chunk.
        await expect(partial.locator('[aria-live]')).toHaveCount(0);
        await expect(partial).not.toHaveAttribute('aria-live', /.*/);
        await expect(partial.locator('xpath=ancestor::*[@aria-live]')).toHaveCount(0);
        await expect(
          partial.locator('xpath=ancestor::*[@role="log" or @role="status"]'),
        ).toHaveCount(0);

        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'live partial output',
          source: SOURCE,
        });
      });
    }

    if (CAPTURING) {
      test('a run parked on a signal reads Waiting, and its header offers Cancel run (56g)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await answerAsRunningInstance(page, world.runs.failed, 56 * 60_000, ['notes-approved']);
        await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);

        const header = page.locator('[data-run-header]');
        await expect(header).toContainText('Waiting');
        await expect(header).toContainText('Waiting for a signal');
        // What it waits for, and nothing of its step (56g).
        await expect(header).not.toContainText('step 2 of 4');
        await expect(header).toContainText('notes-approved');
        await expect(header.getByRole('button', { name: 'Cancel run' })).toBeVisible();
        await expect(page.locator('[data-section="waiting"]')).toHaveCount(0);
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'waiting on a signal',
          source: SOURCE,
        });
      });
    }

    if (PHONE_WIDTHS.includes(width)) {
      test('a chat run still going shows how long it has run and docks its message bar (06b)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        // Started at 10:45:50 AM, made its call 4 s later, and read 12 s after it started (06b).
        const startedAt = Date.parse('2026-11-02T10:45:50-06:00');
        const now = startedAt + 12_000;
        await rewriteOperation(page, 'bureau.tasks.get', (task) => ({
          ...task,
          status: 'working',
          createdAt: new Date(startedAt).toISOString(),
          updatedAt: new Date(now - 1000).toISOString(),
        }));
        await answerThreadAsInFlight(page, world.runs.done, startedAt, 4000, 'Look up order 4472');
        await openRun(page, `/runs/${encodeURIComponent(world.runs.done)}`, width, now);

        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Look up order 4472');
        await expect(page.locator('[data-run-header]')).toContainText(/12s so far/);
        await expect(page.locator('[data-run-header] [data-status-word]')).toHaveAttribute(
          'data-status-word',
          'Running',
        );
        // What happened says when it started to the second, and the call after the start (06b).
        const happened = page.locator('[data-section="what-happened"]');
        await expect(happened).toContainText('Started 10:45:50\u00a0AM');
        await expect(happened.locator('.ib-run-happened__offset').first()).toHaveText('+4s');
        await expect(happened).toContainText('Not run yet');
        // The bar is docked: on the screen without scrolling, above the tab bar on a phone.
        const bar = page.getByRole('group', { name: 'Message the run' });
        await expect(bar).toBeVisible();
        const field = bar.getByRole('textbox', { name: 'Send a message' });
        const submit = bar.getByRole('button', { name: 'Send a message', exact: true });
        const cancel = bar.getByRole('button', { name: 'Cancel run' });
        await expect(field).toHaveAttribute(
          'placeholder',
          'Add context the agent will see on its next step',
        );
        await expect(submit).toBeDisabled();
        // Capture the empty dock before typing: it is the baseline state whose placeholder names
        // the context a person can add on the agent's next step.
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'live chat run',
          source: SOURCE,
        });
        const hint = bar.getByTestId('run-message-hint');
        await resizeAndSettle(page, { width: 320, height: 900 });
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText('Add context the agent will see on its next step');
        expect(
          await hint.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getClientRects().length;
          }),
        ).toBeGreaterThan(1);
        await field.fill('Please include the customer’s updated address.');
        await expect(hint).toBeHidden();
        await resizeAndSettle(page, { width, height: 900 });
        // These remain distinct native controls after text makes the submission available.
        await expect(submit).toBeEnabled();
        await expect(cancel).toBeEnabled();
        expect(await submit.evaluate((element) => element.tagName)).toBe('BUTTON');
        expect(await cancel.evaluate((element) => element.tagName)).toBe('BUTTON');
        if (width <= 600) {
          const { docked, tabs } = await readBoxes(page, {
            docked: bar,
            // By its role: the tab bar's popover scope carries the bar's class too.
            tabs: page.getByRole('navigation', { name: 'Main tabs' }),
          });
          expect(docked.y + docked.height).toBeLessThanOrEqual(tabs.y + 1);
          expect(docked.y).toBeGreaterThan(0);
          expect(await touchHeight(submit)).toBeGreaterThanOrEqual(44);
          expect(await touchHeight(cancel)).toBeGreaterThanOrEqual(44);
        }
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'live chat run with a draft',
          source: SOURCE,
        });
      });
    }

    if (CAPTURING) {
      test('a Release notes run whose step was tried three times says so on the step (14t, 55b)', async ({
        page,
      }) => {
        // Bureau runs an agent step once, so the sample world's failed run tried step 2 once: the
        // engine's timeline is rewritten to hold three tries of it, 3.4 s from the first to the last.
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await rewriteOperation(page, 'weft.workflows.get', (state, params) =>
          params['workflowId'] !== world.runs.failed
            ? state
            : {
                ...state,
                error:
                  'Agent "assistant" failed (finish reason "error"): {"name":"AgentRunError","message":"GitHub did not answer (HTTP 503) while Collect merged changes was reading the pull requests"}',
              },
        );
        await page.route(isBureauCall, async (route: Route) => {
          const body = route.request().postDataJSON() as { method?: string; params?: JsonRecord };
          if (
            body.method !== 'weft.workflows.timeline.get' ||
            body.params?.['workflowId'] !== world.runs.failed
          ) {
            await route.fallback();
            return;
          }
          const response = await route.fetch();
          const answer = (await response.json()) as { result: JsonRecord[] };
          const entries = answer.result;
          const tries = entries.filter(
            (entry) => entry['documentStep'] === 1 && entry['operationType'] === 'activity',
          );
          const first = tries[0];
          if (first === undefined)
            throw new Error('The failed run’s timeline holds no try of step 2.');
          const start = Number(first['timestamp']);
          const retried = [0, 1400, 2800].map((offset, index) => ({
            ...first,
            step: Number(first['step']) + index,
            timestamp: start + offset,
            duration: 600,
            status: 'failed',
          }));
          await route.fulfill({
            response,
            json: {
              ...answer,
              result: [...entries.filter((entry) => !tries.includes(entry)), ...retried].toSorted(
                (left, right) => Number(left['timestamp']) - Number(right['timestamp']),
              ),
            },
          });
        });
        // The Bureau stored one try of the step (it runs an agent step once), so its explanation is
        // rewritten to say the three the engine's timeline above holds.
        await rewriteBureauAnswer(page, 'bureau.tasks.explain', (result) => ({
          ...result,
          tries: 3,
        }));
        await openRun(page, `/runs/${encodeURIComponent(world.runs.failed)}`, width);

        const block = page.getByTestId('run-step-failure');
        await expect(block).toContainText('Step 2, Collect merged changes, failed after 3 tries');
        // The tries are in the explanation's Tries row, with how long they took in all (row 55b),
        // and the step's message is in none of the words: only the stack, behind its disclosure.
        await expect(block.locator('[data-explanation="root"] dl')).toContainText(
          /Tries\s*3, 3s in all/,
        );
        await expect(block).not.toContainText('GitHub did not answer');
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'failed after three tries',
          source: SOURCE,
        });
      });
    }

    if (DESKTOP_WIDTHS.includes(width)) {
      test('a finished chat run holds Run again with a link to connect a provider beneath it (54f)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await openRun(page, `/runs/${encodeURIComponent(world.runs.done)}`, width);

        const again = page.getByRole('button', { name: 'Run again' });
        await expect(again).toHaveAttribute('aria-disabled', 'true');
        const connect = page.getByRole('link', { name: 'Connect a provider' });
        await expect(connect).toHaveAttribute('href', '/settings/models');
        await expect(again).toHaveAttribute(
          'aria-describedby',
          (await connect.getAttribute('id')) ?? '',
        );
        // Beneath the actions, in the header's caption, never beside or above them (54f, 54z).
        const { button, link } = await readBoxes(page, { button: again, link: connect });
        expect(link.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
        await captureForDesignReview(page, {
          route: '/runs/:run',
          state: 'run again held, no provider',
          source: SOURCE,
        });
      });
    }
  });
}
