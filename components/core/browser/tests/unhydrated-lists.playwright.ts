/// <reference lib="dom" />
/**
 * COR-3717: a drawn `Select` and a `Combobox` picker with a `name` serve their list, so a person
 * can open it, choose and submit with no script. `server-rendered/unhydrated-lists.svelte` is
 * served with every script removed. The other half hydrates that same page, after a person has
 * already acted on it. Each form is posted to an intercepted route and read back.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';
import { CASES, KINDS, type ListComponent } from './server-rendered/unhydrated-lists.cases.ts';

const SOURCE = new URL('./server-rendered/unhydrated-lists.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/unhydrated-lists';
/** Cases no engine answers differently: the Firefox and WebKit projects leave them out. */
const CHROMIUM = '@chromium';
const COMPONENTS: readonly ListComponent[] = ['select', 'combobox'];
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

type PageName = 'cases' | 'modal' | ListComponent;
const propsOf = (name: PageName) =>
  name === 'cases' ? {} : name === 'modal' ? { modal: true } : { twins: name };
const renderedBy = new Map<PageName, ServerRenderedPage>();
let styles: string;
/** The client build of `hydrate-unhydrated-lists.ts`. */
let scripts: { path: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-lists-'));
  try {
    const result = await buildBrowser({
      entrypoints: [
        new URL('./server-rendered/hydrate-unhydrated-lists.ts', import.meta.url).pathname,
      ],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs
        .filter((output) => output.path.endsWith('.js'))
        .map(async (output) => ({
          path: output.path,
          body: Buffer.from(await output.arrayBuffer()),
        })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  [styles, scripts] = await Promise.all([allComponentStyles(), buildHydration()]);
  for (const name of ['cases', 'modal', ...COMPONENTS] as const) {
    renderedBy.set(name, await renderServerPage(SOURCE, propsOf(name)));
  }
});

async function open(
  page: Page,
  name: PageName = 'cases',
  // Boxes are only comparable once a panel has arrived.
  reducedMotion: 'reduce' | 'no-preference' = 'reduce',
): Promise<void> {
  await page.emulateMedia({ reducedMotion });
  for (const script of scripts) {
    await page.route(new URL(`/${basename(script.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ contentType: 'text/javascript', body: script.body }),
    );
  }
  const served = renderedBy.get(name)!;
  await openServerRenderedPage(
    page,
    {
      ...served,
      document: (theme) =>
        served.document(theme).replace('</head>', () => `<style>${styles}</style></head>`),
    },
    { path: PATH },
  );
}

async function hydrate(page: Page, name: PageName = 'cases'): Promise<void> {
  await page.addScriptTag({ url: '/hydrate-unhydrated-lists.js', type: 'module' });
  await page.waitForFunction(() => window.hydrateLists !== undefined);
  await page.evaluate((props) => window.hydrateLists!(props), propsOf(name));
}

const trigger = (page: Page, id: string) => page.locator(`#${id}`);
const panel = (page: Page, id: string) => page.locator(`#${id}-panel`);
/** An option's row, whose words a person presses. */
const row = (page: Page, id: string, number: number) => page.locator(`#${id}-option-${number - 1}`);
const radio = (page: Page, id: string, number: number) => row(page, id, number).locator('input');
/** What the owner was told: `request`, `value` and `change`, in order. */
const reports = (page: Page) =>
  page.evaluate(() => (document.body.dataset['reports'] ?? '').trim().split(' ').filter(Boolean));

/** Submits a case's form with `act` and returns the entries the browser posted, in order. */
async function submit(page: Page, id: string, act?: () => Promise<void>): Promise<string[][]> {
  const url = new URL('/received', FIXTURE_ORIGIN).href;
  await page.route(url, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>received</p>' }),
  );
  const [request] = await Promise.all([
    page.waitForRequest(url),
    act ? act() : page.getByRole('button', { name: `Send ${id}`, exact: true }).click(),
  ]);
  expect(request.method()).toBe('POST');
  return [...new URLSearchParams(request.postData() ?? '')];
}

/** The posted entries of a form whose field sends `choice`, or sends nothing. */
const entries = (choice?: string) => [
  ['before', '1'],
  ...(choice === undefined ? [] : [['choice', choice]]),
  ['after', '1'],
];

const caseOf = (id: string) => CASES.find((each) => each.id === id)!;

/** Every case that starts from another value, and the option ArrowDown chooses first in it. */
const STARTS = COMPONENTS.flatMap((component) =>
  [...KINDS, ...(component === 'combobox' ? (['past'] as const) : [])].map((kind) => ({
    id: `${component}-${kind}`,
    first: kind === 'disabled' ? 3 : kind === 'listed' ? 4 : 1,
    held: kind === 'disabled' || kind === 'listed',
  })),
);

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: DESKTOP });

    for (const { id, first, held } of STARTS) {
      test(`${id}: opens, chooses and submits by pointer`, async ({ page }) => {
        await open(page);
        await expect(panel(page, id)).toBeHidden();
        await trigger(page, id).click();
        await expect(panel(page, id)).toBeVisible();
        await row(page, id, 4).click();
        // The trigger cannot show the choice, so the list stays and does.
        await expect(panel(page, id)).toBeVisible();
        await expect(radio(page, id, 4)).toBeChecked();
        await row(page, id, 3).click();
        await expect(radio(page, id, 3)).toBeChecked();
        await expect(radio(page, id, 4)).not.toBeChecked();
        await page.keyboard.press('Escape');
        await expect(panel(page, id)).toBeHidden();
        expect(await submit(page, id)).toEqual(entries('option-3'));
      });

      test(`${id}: opens, chooses and submits by keyboard`, async ({ page }) => {
        await open(page);
        await trigger(page, id).focus();
        await page.keyboard.press('Enter');
        await expect(panel(page, id)).toBeVisible();
        await page.keyboard.press('Tab');
        const checked = held
          ? radio(page, id, first === 3 ? 2 : 3)
          : panel(page, id).locator('.cinder-_option-none');
        await expect(checked).toBeFocused();
        await expect(checked).toBeChecked();
        await page.keyboard.press('ArrowDown');
        await expect(radio(page, id, first)).toBeChecked();
        await expect(radio(page, id, first)).toBeFocused();
        await expect(panel(page, id)).toBeVisible();
        expect(await submit(page, id, () => page.keyboard.press('Enter'))).toEqual(
          entries(`option-${first}`),
        );
      });

      test(`${id}: untouched, submits what it was given`, async ({ page }) => {
        await open(page);
        expect(await submit(page, id)).toEqual(entries(caseOf(id).value));
      });
    }

    for (const component of COMPONENTS) {
      for (const part of ['words', 'chevron', 'edge'] as const) {
        test(`${component}: a press on its ${part}, then Tab, reaches the options`, async ({
          page,
        }) => {
          const id = `${component}-empty`;
          await open(page);
          const button = trigger(page, id);
          const spot = part === 'words' ? button.getByText('Pick an option') : button;
          await spot.scrollIntoViewIfNeeded();
          const box = (await spot.boundingBox())!;
          const x =
            part === 'words' ? box.x + 20 : part === 'chevron' ? box.x + box.width - 20 : box.x + 3;
          await page.mouse.click(x, box.y + box.height / 2);
          await expect(panel(page, id)).toBeVisible();
          await page.keyboard.press('Tab');
          await expect(panel(page, id).locator('.cinder-_option-none')).toBeFocused();
          await page.keyboard.press('ArrowDown');
          await expect(radio(page, id, 1)).toBeChecked();
        });
      }
    }
  });
}

test.describe('unhydrated, JavaScript off', () => {
  test.use({ javaScriptEnabled: false, viewport: DESKTOP });

  for (const component of COMPONENTS) {
    test(`${component}: draws the focus and the choice in the list ${CHROMIUM}`, async ({
      page,
    }) => {
      const id = `${component}-empty`;
      await open(page);
      await trigger(page, id).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      const list = panel(page, id).locator('.cinder-_option-none + *');
      await expect(list).toHaveCSS('outline-style', 'solid');
      const resting = await row(page, id, 1).evaluate((node) => getComputedStyle(node).boxShadow);
      await page.keyboard.press('ArrowDown');
      await expect(list).toHaveCSS('outline-style', 'none');
      await expect(row(page, id, 1)).not.toHaveCSS('box-shadow', resting);
      const tick = (number: number) =>
        row(page, id, number).evaluate((node) => getComputedStyle(node, '::after').content);
      expect(await tick(1)).toBe('""');
      expect(await tick(3)).toBe('none');
      // The pointer is still on the row it chose, or on the next one: a hover hides a row's divider,
      // which is drawn the same way, and must not take the tick with it.
      await row(page, id, 3).click();
      const drawn = () =>
        row(page, id, 3).evaluate((node) => getComputedStyle(node, '::after').visibility);
      expect(await drawn(), 'with the pointer on the chosen row').toBe('visible');
      await row(page, id, 4).hover();
      expect(await drawn(), 'with the pointer on the next row').toBe('visible');
    });

    test(`${component}: a reader is told of each option once ${CHROMIUM}`, async ({ page }) => {
      const id = `${component}-empty`;
      await open(page);
      await trigger(page, id).click();
      // `Combobox` names an option with a pause between its parts, mounted or not.
      const pause = component === 'combobox' ? ',' : '';
      expect(await panel(page, id).ariaSnapshot()).toBe(
        [
          '- group "Choice":',
          '  - radio "Pick an option" [checked]',
          '  - radio "Option 1"',
          `  - radio "Option 2${pause} Not available today." [disabled]`,
          '  - radio "Option 3"',
          '  - radio "Option 4"',
          '  - radio "Option 5"',
        ].join('\n'),
      );
      // With no placeholder the first takes the field's label.
      await page.keyboard.press('Escape');
      await trigger(page, `${component}-plain`).click();
      await expect(
        panel(page, `${component}-plain`).getByRole('radio').first(),
      ).toHaveAccessibleName('Choice');
    });

    test(`${component}: without a name its list waits for the script ${CHROMIUM}`, async ({
      page,
    }) => {
      await open(page);
      await expect(page.locator(`#${component}-unnamed-panel`)).toHaveCount(0);
      await expect(trigger(page, `${component}-unnamed`)).toHaveAttribute('role', 'combobox');
    });

    test(`${component}: disabled, neither opens nor submits ${CHROMIUM}`, async ({ page }) => {
      const id = `${component}-off`;
      await open(page);
      await trigger(page, id).click({ force: true });
      await expect(panel(page, id)).toBeHidden();
      expect(await submit(page, id)).toEqual(entries());
    });
  }

  for (const id of ['select-readonly', 'combobox-loading']) {
    test(`${id}: does not open, and submits its value ${CHROMIUM}`, async ({ page }) => {
      await open(page);
      await trigger(page, id).click();
      await expect(panel(page, id)).toBeHidden();
      expect(await submit(page, id)).toEqual(entries('option-3'));
    });
  }

  test(`select-outside: submits with the form it names ${CHROMIUM}`, async ({ page }) => {
    const id = 'select-outside';
    await open(page);
    await trigger(page, id).click();
    await row(page, id, 4).click();
    await page.keyboard.press('Escape');
    // The field comes before its form in the page, so its entry comes first.
    expect(await submit(page, id)).toEqual([
      ['choice', 'option-4'],
      ['before', '1'],
      ['after', '1'],
    ]);
  });

  test(`combobox-start: its first column shows the choice ${CHROMIUM}`, async ({ page }) => {
    const id = 'combobox-start';
    await open(page);
    await trigger(page, id).click();
    await row(page, id, 4).click();
    const check = (number: number) =>
      row(page, id, number).locator('.cinder-combobox__option-check');
    await expect(check(4)).toHaveCSS('visibility', 'visible');
    await expect(check(3)).toHaveCSS('visibility', 'hidden');
  });

  for (const component of COMPONENTS) {
    test(`${component}: a disabled option that was chosen cannot be chosen again`, async ({
      page,
    }) => {
      const id = `${component}-disabled`;
      await open(page);
      await trigger(page, id).click();
      const color = await row(page, id, 2).evaluate((node) => getComputedStyle(node).color);
      await row(page, id, 4).click();
      await row(page, id, 2).click();
      await expect(radio(page, id, 4)).toBeChecked();
      await radio(page, id, 4).focus();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await expect(radio(page, id, 1)).toBeChecked();
      // Its row is still there, and still looks like one that is off.
      await expect(row(page, id, 2)).toBeVisible();
      await expect(row(page, id, 2)).toHaveCSS('color', color);
      await page.keyboard.press('Escape');
      expect(await submit(page, id)).toEqual(entries('option-1'));
    });
  }

  test(`combobox-failed: "Try again" waits for the script ${CHROMIUM}`, async ({ page }) => {
    await open(page);
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(page.locator('.cinder-combobox__load-error-inline')).toBeVisible();
    await expect(retry).toHaveCount(0);
    await trigger(page, 'combobox-failed').click();
    await expect(panel(page, 'combobox-failed')).toContainText('Not loaded');
    await expect(retry).toHaveCount(0);
  });
});

test.describe('hydrated after a person acted', () => {
  test.use({ viewport: DESKTOP });

  for (const { id } of STARTS) {
    test(`${id}: untouched, submits the same once mounted`, async ({ page }) => {
      await open(page);
      await hydrate(page);
      await expect(trigger(page, id)).toHaveAttribute('role', 'combobox');
      expect(await reports(page)).toEqual([]);
      expect(await submit(page, id)).toEqual(entries(caseOf(id).value));
    });

    test(`${id}: keeps the option chosen before the script`, async ({ page }) => {
      await open(page);
      await trigger(page, id).click();
      await row(page, id, 4).click();
      await page.keyboard.press('Escape');
      await hydrate(page);
      await expect(trigger(page, id)).toContainText('Option 4');
      await expect(panel(page, id)).toBeHidden();
      expect(await reports(page)).toEqual([
        ...(id.startsWith('select') ? ['request:option-4'] : []),
        'value:option-4',
        'change:option-4',
      ]);
      expect(await submit(page, id)).toEqual(entries('option-4'));
    });
  }

  for (const component of COMPONENTS) {
    const cursor = (page: Page) =>
      component === 'select'
        ? trigger(page, 'select-empty')
        : panel(page, 'combobox-empty').getByRole('combobox');

    for (const chosen of [true, false]) {
      test(`${component}: a list left open ${chosen ? 'after a choice' : 'untouched'} stays open`, async ({
        page,
      }) => {
        const id = `${component}-empty`;
        await open(page);
        await trigger(page, id).focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        if (chosen) {
          await page.keyboard.press('ArrowDown');
          await expect(radio(page, id, 1)).toBeChecked();
        }
        await hydrate(page);
        await expect(panel(page, id)).toBeVisible();
        await expect(cursor(page)).toBeFocused();
        await expect(trigger(page, id)).toContainText(chosen ? 'Option 1' : 'Pick an option');
        if (chosen) {
          await expect(cursor(page)).toHaveAttribute('aria-activedescendant', `${id}-option-0`);
        }
        // The next choice closes the list, as any does.
        await row(page, id, 5).click();
        await expect(panel(page, id)).toBeHidden();
        await expect(trigger(page, id)).toContainText('Option 5');
        expect(await submit(page, id)).toEqual(entries('option-5'));
      });
    }

    test(`${component}: focus on its trigger, and on its footer, at mount`, async ({ page }) => {
      await open(page);
      await trigger(page, `${component}-footer`).focus();
      await page.keyboard.press('Enter');
      const link = panel(page, `${component}-footer`).getByRole('link');
      await link.focus();
      await hydrate(page);
      await expect(panel(page, `${component}-footer`)).toBeVisible();
      await expect(link).toBeFocused();
    });

    test(`${component}: one press closes a list left open, and the next opens it`, async ({
      page,
    }) => {
      const id = `${component}-listed`;
      await open(page);
      await trigger(page, id).click();
      await hydrate(page);
      await expect(panel(page, id)).toBeVisible();
      await trigger(page, id).click();
      await expect(panel(page, id)).toBeHidden();
      await expect(trigger(page, id)).toHaveAttribute('aria-expanded', 'false');
      await trigger(page, id).click();
      await expect(panel(page, id)).toBeVisible();
      await expect(trigger(page, id)).toHaveAttribute('aria-expanded', 'true');
    });

    test(`${component}: a reset goes back to what the server gave`, async ({ page }) => {
      const id = `${component}-listed`;
      await open(page);
      await trigger(page, id).click();
      await row(page, id, 5).click();
      await page.keyboard.press('Escape');
      await hydrate(page);
      await expect(trigger(page, id)).toContainText('Option 5');
      await page.locator(`#${id}-form`).evaluate((form) => {
        if (form instanceof HTMLFormElement) form.reset();
      });
      await expect(trigger(page, id)).toContainText('Option 3');
      expect(await submit(page, id)).toEqual(entries('option-3'));
    });
  }

  for (const { id, label, value, told } of [
    { id: 'select-refuse', label: 'Option 1', value: 'option-1', told: ['value:option-1'] },
    {
      id: 'select-replace',
      label: 'Option 5',
      value: 'option-5',
      told: ['value:option-5', 'change:option-5'],
    },
  ]) {
    test(`${id}: the owner's answer to a choice made before the script holds ${CHROMIUM}`, async ({
      page,
    }) => {
      await open(page);
      await trigger(page, id).click();
      await row(page, id, 4).click();
      await hydrate(page);
      await expect(trigger(page, id)).toContainText(label);
      await expect(page.locator(`#${id}-panel [aria-selected="true"]`)).toContainText(label);
      expect(await reports(page)).toEqual(['request:option-4', ...told]);
      await page.keyboard.press('Escape');
      expect(await submit(page, id)).toEqual(entries(value));
    });
  }

  test(`combobox: Enter in a search that matches nothing submits no form ${CHROMIUM}`, async ({
    page,
  }) => {
    await open(page);
    await hydrate(page);
    await trigger(page, 'combobox-listed').click();
    const search = panel(page, 'combobox-listed').getByRole('combobox');
    await expect(search).toBeFocused();
    await search.fill('zzz');
    await expect(panel(page, 'combobox-listed')).toContainText('No results');
    await search.press('Enter');
    await search.fill('Option 5');
    await search.press('Enter');
    await expect(trigger(page, 'combobox-listed')).toContainText('Option 5');
    expect(await reports(page)).toEqual(['value:option-5', 'change:option-5']);
  });
});

/** What a list and its trigger look like. The unnamed twin is drawn outside the page around it. */
async function look(page: Page, id: string) {
  const button = trigger(page, id);
  const drawn = panel(page, id);
  const read = (locator: Locator, properties: readonly string[]) =>
    locator.evaluate((node, names) => {
      const style = getComputedStyle(node);
      return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
    }, properties);
  const text = [
    'text-align',
    'text-transform',
    'white-space',
    'word-spacing',
    'letter-spacing',
    'line-height',
    'font',
    'color',
  ];
  const before = await read(button, ['background-image', 'background-color', 'color']);
  await button.click();
  await expect(drawn).toBeVisible();
  const chosen = drawn.locator('[aria-selected="true"]');
  await expect(chosen).toBeInViewport({ ratio: 1 });
  await page.mouse.move(1, 1);
  const scroller = drawn.locator('.cinder-anchored-scroller');
  const result = {
    trigger: await read(button, ['background-image', 'color']),
    panel: await read(drawn, [
      ...text,
      'width',
      'height',
      'overflow-y',
      'padding',
      'border',
      'box-shadow',
      'background-color',
      'scroll-padding-block',
    ]),
    faded: await drawn.evaluate((node) => getComputedStyle(node, '::after').content),
    // A phone's sheet has a title and a Close button over the list.
    parts: await drawn.evaluate((node) => {
      const panelBox = node.getBoundingClientRect();
      return Array.from(
        node.querySelectorAll('button, [class*="title"], .cinder-anchored-scroller'),
      )
        .map((part) => ({ box: part.getBoundingClientRect(), style: getComputedStyle(part) }))
        .filter(({ box }) => box.width > 0)
        .map(({ box, style }) => [
          ...[box.x - panelBox.x, box.y - panelBox.y, box.width, box.height].map(Math.round),
          style.backgroundColor,
          style.zIndex,
        ]);
    }),
    option: await read(chosen, [...text, 'width', 'height', 'background-color']),
    scrolled: await scroller.evaluate((node) => Math.round(node.scrollTop)),
    said: [await button.ariaSnapshot(), await drawn.ariaSnapshot()],
  };
  expect(result.trigger, 'the trigger keeps its colors').toEqual({
    'background-image': before['background-image'],
    color: before['color'],
  });
  await page.keyboard.press('Escape');
  await expect(drawn).toBeHidden();
  return result;
}

for (const [screen, viewport] of [
  ['desktop', DESKTOP],
  ['phone', PHONE],
] as const) {
  test.describe(`hydrated, on a ${screen}`, () => {
    test.use({ viewport });

    for (const component of COMPONENTS) {
      test(`${component}: a served list looks as one drawn outside the page ${CHROMIUM}`, async ({
        page,
      }) => {
        await open(page, component);
        await hydrate(page, component);
        const served = await look(page, 'named');
        expect(served.scrolled, 'it scrolls to the chosen option').toBeGreaterThan(0);
        expect(served).toEqual(await look(page, 'unnamed'));
        // Again, from where a person left it.
        await trigger(page, 'named').click();
        await panel(page, 'named')
          .locator('.cinder-anchored-scroller')
          .evaluate((node) => node.scrollTo(0, 0));
        await page.keyboard.press('Escape');
        expect(await look(page, 'named')).toEqual(served);
      });
    }
  });
}

/** Whether a field's list is open, and where the focus is, two frames after a press. */
const state = (page: Page, id: string) =>
  page.evaluate(async (field) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const focused = document.activeElement;
    const list = document.getElementById(`${field}-panel`);
    return {
      open: list?.checkVisibility({ visibilityProperty: true }) === true,
      focused:
        focused === document.body
          ? 'body'
          : (focused?.id || focused?.localName || '').replace(field, ''),
    };
  }, id);

for (const [screen, viewport] of [
  ['desktop', DESKTOP],
  ['phone', PHONE],
] as const) {
  test.describe(`hydrated, on a ${screen}, keys and presses`, () => {
    test.use({ viewport });

    for (const component of COMPONENTS) {
      const focusOwner = (page: Page, id: string) =>
        component === 'select' ? trigger(page, id) : panel(page, id).getByRole('combobox');

      for (const motion of ['reduce', 'no-preference'] as const) {
        test(`${component}: Tab leaves an open list for the next control, motion ${motion}`, async ({
          page,
        }) => {
          await open(page, component, motion);
          await hydrate(page, component);
          for (const id of ['named', 'unnamed']) {
            for (const [key, next] of [
              ['Tab', `Send ${id}`],
              ['Shift+Tab', `Before ${id}`],
            ] as const) {
              await trigger(page, id).focus();
              await page.keyboard.press('Enter');
              await expect(focusOwner(page, id)).toBeFocused();
              await expect(panel(page, id)).toBeVisible();
              await page.keyboard.press(key);
              await expect(page.getByRole('button', { name: next, exact: true })).toBeFocused();
              await expect(panel(page, id)).toBeHidden();
              await expect(page.getByRole('button', { name: next, exact: true })).toBeFocused();
            }
          }
        });
      }

      test(`${component}: Tab goes through the footer of an open list, then leaves it`, async ({
        page,
      }) => {
        const id = `${component}-footer`;
        await open(page);
        await hydrate(page);
        await trigger(page, id).focus();
        await page.keyboard.press('Enter');
        await expect(focusOwner(page, id)).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(panel(page, id).getByRole('link')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: `Send ${id}`, exact: true })).toBeFocused();
        await expect(panel(page, id)).toBeHidden();
      });

      test(`${component}: Tab leaves a list opened before the script`, async ({ page }) => {
        const id = `${component}-listed`;
        await open(page);
        await trigger(page, id).click();
        await hydrate(page);
        await focusOwner(page, id).focus();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: `Send ${id}`, exact: true })).toBeFocused();
        await expect(panel(page, id)).toBeHidden();
      });

      // A label hands a press on its words, and on what it holds, to its first control.
      test(`${component}: inside a label, presses do what they do in a list drawn outside the page`, async ({
        page,
      }) => {
        await open(page);
        await hydrate(page);
        // Room under the last field too, so no list opens over the label's words.
        await page.evaluate(() => (document.body.style.paddingBlockEnd = '100vh'));
        const parts: Record<string, (id: string) => Locator> = {
          'an option': (id) => row(page, id, 4),
          'a disabled option': (id) => row(page, id, 2),
          'the heading': (id) => panel(page, id).getByText('Near', { exact: true }),
          'the footer': (id) => panel(page, id).locator('[class$="__footer"]'),
          'the scroller': (id) => panel(page, id).locator('.cinder-anchored-scroller'),
          ...(component === 'combobox'
            ? { 'the empty state': (id) => panel(page, id).getByText('zebra') }
            : {}),
          "the label's words": (id) => page.getByText(`Words of ${id}`, { exact: true }),
          ...(screen === 'phone'
            ? { 'the title': (id) => panel(page, id).locator('.cinder-popover__sheet-title') }
            : {}),
        };
        for (const [part, locate] of Object.entries(parts)) {
          const after: Awaited<ReturnType<typeof state>>[] = [];
          for (const id of [`${component}-wrapped`, `${component}-wrapped-unnamed`]) {
            await page
              .getByText(`Words of ${id}`, { exact: true })
              .evaluate((words) => words.scrollIntoView());
            await trigger(page, id).click();
            await expect(focusOwner(page, id)).toBeFocused();
            await expect(panel(page, id)).toBeVisible();
            if (part === 'the empty state') await page.keyboard.type('zebra');
            await expect(locate(id)).toBeVisible();
            const point = await locate(id).evaluate((node, bare) => {
              const box = node.getBoundingClientRect();
              // The footer's start holds its link, so a part is pressed as near its end as it can
              // be: a sheet's Close button covers the end of the title. The scroller is pressed
              // where no row and no heading is.
              for (let y = bare ? box.top + 1 : box.top + box.height / 2; y < box.bottom; y += 1) {
                for (let x = box.right - 3; x > box.left; x -= 3) {
                  const under = document.elementFromPoint(x, y);
                  if (!node.contains(under)) continue;
                  if (!bare || !under!.closest('[role="option"], [class*="heading"]'))
                    return { x, y };
                }
              }
              return null;
            }, part === 'the scroller');
            expect(point, `${part} of ${id} can be pressed`).not.toBeNull();
            await page.mouse.click(point!.x, point!.y);
            after.push(await state(page, id));
            await page.keyboard.press('Escape');
            const left = await state(page, id);
            if (left.open) await trigger(page, id).click();
            await expect(panel(page, id)).toBeHidden();
          }
          expect(after[0], part).toEqual(after[1]);
          if (part === 'an option') expect(after[0]!.open, part).toBe(false);
          if (part === 'a disabled option') expect(after[0]!.open, part).toBe(true);
        }
        await expect(trigger(page, `${component}-wrapped`)).toContainText('Option 4');
        // A link in the footer still goes where it leads.
        await trigger(page, `${component}-wrapped`).click();
        await panel(page, `${component}-wrapped`).getByRole('link').click();
        await expect(page).toHaveURL(/#all$/);
      });
    }

    test(`combobox: its search is as tall in a Modal as one drawn outside it ${CHROMIUM}`, async ({
      page,
    }) => {
      await open(page, 'modal');
      await hydrate(page, 'modal');
      const heights: number[] = [];
      for (const id of ['named', 'unnamed']) {
        await trigger(page, id).click();
        const search = panel(page, id).getByRole('combobox');
        await expect(search).toBeFocused();
        heights.push((await search.boundingBox())!.height);
        await page.keyboard.press('Escape');
        await expect(panel(page, id)).toBeHidden();
      }
      expect(heights[0]).toBe(heights[1]!);
    });
  });
}

test(`combobox-failed: "Try again" works once mounted ${CHROMIUM}`, async ({ page }) => {
  await open(page);
  await hydrate(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await trigger(page, 'combobox-failed').click();
  await panel(page, 'combobox-failed').getByRole('button', { name: 'Try again' }).click();
  expect(await reports(page)).toEqual(['retry:combobox-failed', 'retry:combobox-failed']);
});
