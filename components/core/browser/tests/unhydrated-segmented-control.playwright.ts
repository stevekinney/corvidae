/// <reference lib="dom" />
/**
 * COR-3655: a named `SegmentedControl` on a page that is never hydrated is native radio buttons and
 * checkboxes, so a person changes it and the form submits what they chose. The server HTML of
 * `server-rendered/named-segmented-control.svelte` is served with every script removed, once with
 * JavaScript off and once with it on. The hydrated cases use that same document and add the client
 * build afterwards, so a choice made first is still there when the script arrives.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/named-segmented-control.svelte', import.meta.url)
  .pathname;
const PATH = '/server-rendered/named-segmented-control';
const ACTION = new URL(`${PATH}/save`, FIXTURE_ORIGIN).href;
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-segmented-control';
const DESKTOP = { width: 1280, height: 900 };
/** What the untouched form posts: a disabled control and a tab list send nothing. */
const UNEDITED = [
  ['view', 'list'],
  ['days', 'mon'],
  ['plan', 'old'],
  ['then', 'Send a webhook'],
  ['otherwise', 'Send a webhook'],
  ['size', 'small'],
  ['extras', 'lid'],
];

let rendered: ServerRenderedPage;

/** The client build of `hydrate-named-segmented-control.ts`: its script and the styles it brings. */
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-segmented-'));
  try {
    const entry = new URL('./server-rendered/hydrate-named-segmented-control.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  clientOutputs = await buildHydration();
});

/** The server page, and a `hydrate` that adds the script to the very document that was served. */
async function openHydratable(page: Page, theme?: ServerRenderedTheme) {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH, ...(theme ? { theme } : {}) });
  for (const url of styles) await page.addStyleTag({ url });

  return async function hydrate(): Promise<void> {
    await page.addScriptTag({ url: '/hydrate-named-segmented-control.js', type: 'module' });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
  };
}

const control = (page: Page, testId: string) => page.getByTestId(testId);
/** The painted option, a label until and after mount. */
const option = (page: Page, testId: string, value: string) =>
  control(page, testId).locator(`[data-cinder-segment-value="${value}"]`);

/** Presses Save and returns the entries the browser posted. The page stays, on a 204. */
async function submit(page: Page): Promise<string[][]> {
  await page.route(ACTION, (route) => route.fulfill({ status: 204 }));
  const [request] = await Promise.all([
    page.waitForRequest(ACTION),
    page.getByRole('button', { name: 'Save' }).click(),
  ]);
  return [...new URLSearchParams(request.postData() ?? '')];
}

const sorted = (entries: string[][]) => entries.map((entry) => entry.join('=')).toSorted();
const fillOf = (locator: Locator) =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: DESKTOP });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('an untouched form posts each choice once', async ({ page }) => {
      expect(sorted(await submit(page))).toEqual(sorted(UNEDITED));
    });

    test('a choice made by pointer is what posts', async ({ page }) => {
      await option(page, 'view', 'board').click();
      await option(page, 'days', 'tue').click();
      expect(sorted(await submit(page))).toEqual(
        sorted([...UNEDITED.slice(1), ['view', 'board'], ['days', 'tue']]),
      );
    });

    test('a choice made by keyboard is what posts', async ({ page }) => {
      // Tab lands on the chosen radio, and each checkbox is a stop of its own.
      await page.keyboard.press('Tab');
      await expect(control(page, 'view').getByRole('radio', { name: 'List' })).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Tab');
      await expect(control(page, 'days').getByRole('checkbox', { name: 'Monday' })).toBeFocused();
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      expect(sorted(await submit(page))).toEqual(
        sorted([...UNEDITED.slice(2), ['view', 'map'], ['days', 'tue']]),
      );
    });

    test('the focus ring stays as the arrows move between radios', async ({ page }) => {
      const shadowOf = (value: string) =>
        option(page, 'view', value).evaluate((element) => getComputedStyle(element).boxShadow);
      // The ring is the 2px spread; its transition is polled to the end.
      const ring = /0px 0px 0px 2px$/u;
      await page.keyboard.press('Tab');
      await expect(control(page, 'view').getByRole('radio', { name: 'List' })).toBeFocused();
      await expect.poll(() => shadowOf('list')).toMatch(ring);
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => shadowOf('board')).toMatch(ring);
    });

    test('a disabled option that is chosen posts, and cannot be chosen again', async ({ page }) => {
      await option(page, 'plan', 'new').click();
      await option(page, 'plan', 'old').click({ force: true });
      expect(sorted(await submit(page))).toEqual(
        sorted([...UNEDITED.filter(([name]) => name !== 'plan'), ['plan', 'new']]),
      );
    });

    test('Tab reaches a control whose chosen option is disabled', async ({ page }) => {
      // The control between them is disabled, so this is the next stop.
      await control(page, 'days').getByRole('checkbox', { name: 'Wednesday' }).focus();
      await page.keyboard.press('Tab');
      await expect(control(page, 'plan').getByRole('radio', { name: 'Old' })).toBeFocused();
    });

    test('the chosen option looks chosen and focus shows', async ({ page }) => {
      const list = option(page, 'view', 'list');
      const board = option(page, 'view', 'board');
      const idle = await fillOf(board);
      const chosen = await fillOf(list);
      expect(chosen).not.toBe(idle);
      // The same pill the unnamed control draws from its attribute.
      expect(chosen).toBe(await fillOf(option(page, 'unnamed', 'list')));

      await board.click();
      await page.mouse.move(0, 0);
      await expect.poll(() => fillOf(board)).toBe(chosen);
      await expect.poll(() => fillOf(list)).toBe(idle);

      await control(page, 'view').getByRole('radio', { name: 'Board' }).focus();
      await page.keyboard.press('ArrowRight');
      await expect(option(page, 'view', 'map')).not.toHaveCSS('box-shadow', 'none');
    });

    test('a disabled option cannot be chosen and a disabled control posts nothing', async ({
      page,
    }) => {
      await option(page, 'view', 'week').click({ force: true });
      await option(page, 'locked', 'off').click({ force: true });
      await expect(control(page, 'view').getByRole('radio', { name: 'Week' })).toBeDisabled();
      expect(sorted(await submit(page))).toEqual(sorted(UNEDITED));
    });
  });
}

test.describe('hydration', () => {
  test.use({ viewport: DESKTOP });

  const boxes = async (page: Page) => {
    const found: unknown[] = [];
    for (const testId of ['view', 'unnamed', 'days', 'locked', 'plan']) {
      found.push(await control(page, testId).boundingBox());
      for (const item of await control(page, testId).locator('[data-cinder-segment-value]').all()) {
        found.push(await item.boundingBox());
      }
    }
    return found;
  };

  test('moves nothing and posts as before', async ({ page }) => {
    const hydrate = await openHydratable(page);
    const before = await boxes(page);
    await hydrate();
    expect(await boxes(page)).toEqual(before);
    await expect(page.getByTestId('changes')).toHaveText('[]');
    expect(sorted(await submit(page))).toEqual(sorted(UNEDITED));
  });

  test('keeps a choice made first, and reports it once', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await option(page, 'view', 'board').click();
    await option(page, 'days', 'mon').click();
    await option(page, 'days', 'wed').click();
    await option(page, 'narrow', 'Notify me').click();
    await option(page, 'picked', 'Start a workflow').click();

    await hydrate();

    await expect(page.getByTestId('value')).toHaveText('board');
    await expect(page.getByTestId('set')).toHaveText('wed');
    await expect(page.getByTestId('changes')).toHaveText('["board"]');
    await expect(control(page, 'view').getByRole('radio', { name: 'Board' })).toBeChecked();
    await expect(control(page, 'picked').getByRole('combobox')).toHaveValue('Start a workflow');
    expect(sorted(await submit(page))).toEqual(
      sorted([
        ['view', 'board'],
        ['days', 'wed'],
        ['plan', 'old'],
        ['then', 'Notify me'],
        ['otherwise', 'Start a workflow'],
        ['size', 'small'],
        ['extras', 'lid'],
      ]),
    );
  });

  test('forced colors draws a chosen option the same before and after mount', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    const hydrate = await openHydratable(page);
    const drawn = () =>
      Promise.all(
        (
          [
            ['view', 'list'],
            ['locked', 'on'],
            ['plan', 'old'],
          ] as const
        ).map(([testId, value]) =>
          option(page, testId, value).evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.color, style.backgroundColor, style.outlineStyle, style.outlineColor];
          }),
        ),
      );
    const before = await drawn();
    await hydrate();
    await page.mouse.move(0, 0);
    await expect.poll(drawn).toEqual(before);
  });

  test('keeps an empty set and focus', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await option(page, 'days', 'mon').click();
    await control(page, 'view').getByRole('radio', { name: 'List' }).focus();

    await hydrate();

    await expect(page.getByTestId('set')).toHaveText('');
    await expect(control(page, 'view').getByRole('radio', { name: 'List' })).toBeFocused();
  });

  test('has no axe violation as served, as it mounts and after, best practices included', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    const violations = async () => {
      const results = await new AxeBuilder({ page }).analyze();
      return results.violations.flatMap(({ id, nodes }) =>
        nodes.map((node) => `${id}: ${node.html}`),
      );
    };
    expect(await violations()).toEqual([]);

    // At the takeover: every option and native input stays the element it was, with the role it
    // had, at each step of mounting and not only at its end.
    // `picked` is left out: it asks for a menu where it does not fit, so it becomes a `<select>`.
    const watched = await page.evaluateHandle(() => {
      const changes: string[] = [];
      const attributeFilter = ['role', 'type', 'tabindex', 'aria-checked', 'aria-pressed'];
      const observer = new MutationObserver((records) => {
        for (const { attributeName, target } of records) {
          changes.push(`${attributeName} on ${target.nodeName}`);
        }
      });
      const kept = ['view', 'days', 'locked', 'plan', 'narrow', 'wrong', 'wrongs', 'shut'].flatMap(
        (testId) => [
          ...document.querySelectorAll(
            `[data-testid="${testId}"] :is([data-cinder-segment-value], [type='radio'], [type='checkbox'])`,
          ),
        ],
      );
      for (const element of kept) observer.observe(element, { attributeFilter });
      return { kept, changes };
    });
    await hydrate();
    expect(await violations()).toEqual([]);
    const takeover = await watched.evaluate(({ kept, changes }) => ({
      kept: kept.length,
      replaced: kept.filter((element) => !element.isConnected).length,
      changes,
    }));
    // Twenty options, each a label and its input.
    expect(takeover).toEqual({ kept: 40, replaced: 0, changes: [] });

    await option(page, 'view', 'board').click();
    await option(page, 'days', 'tue').click();
    await expect(page.getByTestId('set')).toHaveText('mon,tue');
    expect(await violations()).toEqual([]);
  });

  test('has the roles, stops and keys it had, and one click changes once', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await hydrate();
    const view = control(page, 'view');
    await expect(view.getByRole('radiogroup', { name: 'View' })).toBeVisible();
    await expect(view.getByRole('radio')).toHaveCount(4);
    await page.keyboard.press('Tab');
    await expect(view.getByRole('radio', { name: 'List' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      control(page, 'days').getByRole('checkbox', { name: 'Monday' }),
      'one stop for the group',
    ).toBeFocused();

    await view.getByRole('radio', { name: 'List' }).focus();
    await page.keyboard.press('End');
    await expect(view.getByRole('radio', { name: 'Map' })).toBeFocused();
    await expect(view.getByRole('radio', { name: 'Map' })).toBeChecked();
    await page.keyboard.press('Home');
    await expect(view.getByRole('radio', { name: 'List' })).toBeChecked();
    await page.keyboard.press('ArrowRight');
    await expect(view.getByRole('radio', { name: 'Board' })).toBeFocused();
    await expect(view.getByRole('radio', { name: 'Board' })).toBeChecked();
    await page.keyboard.press('ArrowRight');
    await expect(view.getByRole('radio', { name: 'Map' })).toBeChecked();
    await view.getByRole('radio', { name: 'List' }).focus();
    await page.keyboard.press('Space');
    await expect(view.getByRole('radio', { name: 'List' })).toBeChecked();
    await view.getByRole('radio', { name: 'Board' }).focus();
    await page.keyboard.press('Enter');
    await expect(view.getByRole('radio', { name: 'Board' })).toBeChecked();

    const days = control(page, 'days');
    await expect(days.getByRole('group', { name: 'Days' })).toBeVisible();
    const tuesday = days.getByRole('checkbox', { name: 'Tuesday' });
    await expect(tuesday).not.toBeChecked();
    await tuesday.click();
    await expect(tuesday).toBeChecked();
    await expect(page.getByTestId('set')).toHaveText('mon,tue');
    await tuesday.press('Space');
    await expect(tuesday).not.toBeChecked();
    await expect(page.getByTestId('set')).toHaveText('mon');
    await tuesday.press('Enter');
    await expect(page.getByTestId('set')).toHaveText('mon,tue');

    await expect(page.locator('input[type="hidden"][name="panel"]')).toHaveCount(0);
  });

  for (const direction of ['ltr', 'rtl'] as const) {
    for (const axis of ['across', 'down'] as const) {
      test(`every arrow does what it does on an unnamed control: ${axis}, ${direction}`, async ({
        page,
      }) => {
        const hydrate = await openHydratable(page);
        await hydrate();
        await page.evaluate((dir) => (document.documentElement.dir = dir), direction);

        /** The chosen and the focused option after each arrow, from the middle one. */
        const read = async (kind: 'named' | 'unnamed') => {
          const radios = control(page, `${axis}-${kind}`).getByRole('radio');
          const found: Record<string, unknown> = {};
          for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
            await radios.nth(1).focus();
            await page.keyboard.press('Space');
            await expect(radios.nth(1)).toBeChecked();
            await page.keyboard.press(key);
            found[key] = await radios.evaluateAll((elements) => {
              const chosen = elements.findIndex((element) =>
                element instanceof HTMLInputElement
                  ? element.checked
                  : element.getAttribute('aria-checked') === 'true',
              );
              const focused = elements.indexOf(document.activeElement as HTMLElement);
              return { chosen, focused, ring: elements[focused]?.matches(':focus-visible') };
            });
          }
          return found;
        };

        const unnamed = await read('unnamed');
        const stays = { chosen: 1, focused: 1, ring: true };
        const next = { chosen: 2, focused: 2, ring: true };
        const previous = { chosen: 0, focused: 0, ring: true };
        expect(unnamed).toEqual({
          ArrowLeft: axis === 'down' ? stays : previous,
          ArrowRight: axis === 'down' ? stays : next,
          ArrowUp: previous,
          ArrowDown: next,
        });
        expect(await read('named')).toEqual(unnamed);
      });
    }
  }

  test('a label of two lines sits in its option as an unnamed one does', async ({ page }) => {
    const hydrate = await openHydratable(page);
    /** Each line of the first option's label, from the option's left and top edge. */
    const lines = (kind: 'named' | 'unnamed') =>
      option(page, `wide-${kind}`, 'one').evaluate((element) => {
        const edge = element.getBoundingClientRect();
        const text = document
          .createTreeWalker(element, NodeFilter.SHOW_TEXT, (node) =>
            node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
          )
          .nextNode()!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return [...range.getClientRects()].map(({ left, top }) => [
          Math.round(left - edge.left),
          Math.round(top - edge.top),
        ]);
      });
    const unnamed = await lines('unnamed');
    expect(new Set(unnamed.map(([, top]) => top)).size, 'the label wraps').toBeGreaterThan(1);
    expect(await lines('named')).toEqual(unnamed);
    await hydrate();
    expect(await lines('named')).toEqual(unnamed);
  });

  test('forced colors draws a focused detached option as an unnamed one', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    const hydrate = await openHydratable(page);
    await hydrate();
    // An unchosen option takes the focus alone from a script; the key makes it a keyboard's.
    await page.keyboard.press('Tab');
    const edge = async (kind: 'named' | 'unnamed') => {
      await control(page, `wide-${kind}`).getByRole('radio').nth(1).focus();
      const drawn = option(page, `wide-${kind}`, 'two');
      await expect(drawn).toHaveCSS('outline-width', '2px');
      return drawn.evaluate((element) => {
        const { borderTopColor, borderTopWidth, outlineColor, outlineOffset } =
          getComputedStyle(element);
        return { borderTopColor, borderTopWidth, outlineColor, outlineOffset };
      });
    };
    expect(await edge('named')).toEqual(await edge('unnamed'));
  });

  test('a choice the browser restores on the way back is the choice, and posts', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    await hydrate();
    await option(page, 'view', 'board').click();
    await option(page, 'days', 'tue').click();
    await page.goto(new URL('/', FIXTURE_ORIGIN).href, { waitUntil: 'load' });
    await page.goBack({ waitUntil: 'load' });

    await expect(control(page, 'view').getByRole('radio', { name: 'Board' })).toBeChecked();
    await hydrate();
    await expect(page.getByTestId('value')).toHaveText('board');
    await expect(page.getByTestId('set')).toHaveText('mon,tue');
    expect(sorted(await submit(page))).toEqual(
      sorted([...UNEDITED.slice(1), ['view', 'board'], ['days', 'tue']]),
    );
  });

  test('a form reset returns each choice', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await hydrate();
    await option(page, 'view', 'map').click();
    await option(page, 'days', 'tue').click();
    // These two are drawn another way: stacked, and as a select.
    await option(page, 'narrow', 'Notify me').click();
    await control(page, 'picked').getByRole('combobox').selectOption('Start a workflow');
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByTestId('value')).toHaveText('list');
    await expect(page.getByTestId('set')).toHaveText('mon');
    await expect(
      control(page, 'narrow').getByRole('radio', { name: 'Send a webhook' }),
    ).toBeChecked();
    await expect(control(page, 'picked').getByRole('combobox')).toHaveValue('Send a webhook');
    expect(sorted(await submit(page))).toEqual(sorted(UNEDITED));
  });
});

/** A full-page image for design review, in the folder the browser workflow uploads. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

test.describe('design review captures', () => {
  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    for (const width of [320, 390, 1280]) {
      for (const variant of ['left to right', 'right to left', 'forced colors'] as const) {
        test(`${theme} at ${width}px, ${variant}`, async ({ page }, testInfo) => {
          await resizeAndSettle(page, { width, height: 900 });
          if (variant === 'forced colors') await page.emulateMedia({ forcedColors: 'active' });
          const hydrate = await openHydratable(page, theme);
          if (variant === 'right to left') {
            await page.locator('html').evaluate((element) => element.setAttribute('dir', 'rtl'));
          }
          const name = `${theme}-${width}-${variant.replaceAll(' ', '-')}`;
          await capture(page, testInfo, `${name}-unhydrated`);
          await hydrate();
          await capture(page, testInfo, `${name}-hydrated`);
        });
      }
    }
  }
});

/** Whether focusing changes how the option is outlined: by outline in forced colors, else shadow. */
async function expectRing(page: Page, move: () => Promise<void>): Promise<void> {
  const options = control(page, 'plan').locator('[data-cinder-segment-value]');
  const read = () =>
    options.evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return window.matchMedia('(forced-colors: active)').matches
          ? `${style.outlineStyle} ${style.outlineColor} ${style.outlineOffset}`
          : style.boxShadow;
      }),
    );
  const idle = await read();
  await move();
  const index = await options.evaluateAll((elements) =>
    elements.findIndex((element) => element.matches(':focus, :focus-within')),
  );
  expect(index).toBeGreaterThan(-1);
  await expect.poll(() => read().then((styles) => styles[index])).not.toBe(idle[index]);
}

for (const scheme of ['light', 'dark', 'forced'] as const) {
  test.describe(`focus on a disabled chosen option, ${scheme}`, () => {
    test.use({ viewport: DESKTOP });

    test('shows before and after the page is ready', async ({ page }) => {
      await page.emulateMedia(
        scheme === 'forced' ? { forcedColors: 'active' } : { colorScheme: scheme },
      );
      const hydrate = await openHydratable(page, scheme === 'dark' ? 'dark' : 'light');
      const last = control(page, 'days').getByRole('checkbox', { name: 'Wednesday' });
      await last.focus();
      await expectRing(page, () => page.keyboard.press('Tab'));
      await hydrate();
      await last.focus();
      await expectRing(page, () => page.keyboard.press('Tab'));
    });
  });
}
