/// <reference lib="dom" />
/**
 * COR-3692: eight custom properties let a page set a field's text size, a segment's size and color,
 * the weight of labels and headings, and a Modal title's size. The `unset` cases hold what every
 * part drew before the properties existed, recorded on the base commit in
 * `type-properties.expected.json`; the other cases set them.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const expectedFile = resolve(import.meta.dirname, 'type-properties.expected.json');

/** What each part draws: `size weight color height`, by the fixture's test id and the part. */
type Drawn = Record<string, string>;

const PARTS = [
  '.cinder-input',
  '.cinder-input-group__leading',
  '.cinder-input-group__trailing',
  '.cinder-input-group__unit',
  '.cinder-number-input__adornment',
  '.cinder-date-range-field__date-input',
  '.cinder-search-field__shortcut',
  '.cinder-form-field__label',
  '.cinder-segmented-control-option',
  '.cinder-alert__heading',
  '.cinder-callout__title',
  '.cinder-collapsible__label',
  '.cinder-modal__title',
  'select',
];

/** The values a set case gives the properties: `large` ones that differ from every default, or
 * `small` ones below the 16px touch floor. Two parts take a value of their own, on the component. */
const SET = {
  large: `
    .type-properties {
      --cinder-input-font-size: 1.25rem;
      --cinder-segmented-control-font-size: 1.125rem;
      --cinder-segmented-control-option-color: rgb(180, 0, 90);
      --cinder-form-field-label-font-weight: 800;
      --cinder-alert-heading-font-weight: 500;
      --cinder-callout-title-font-weight: 500;
      --cinder-collapsible-label-font-weight: 500;
      --cinder-modal-title-font-size: 1.875rem;
    }
    [data-testid='input-own'] input,
    [data-testid='search-own'] .cinder-search-field {
      --cinder-input-font-size: 1.5rem;
    }
    [data-testid='segmented-own'] .cinder-segmented-control {
      --cinder-segmented-control-font-size: 1.25rem;
    }
  `,
  small: `
    .type-properties {
      --cinder-input-font-size: 0.75rem;
      --cinder-segmented-control-font-size: 0.875rem;
      --cinder-modal-title-font-size: 0.875rem;
    }
  `,
};

async function open(page: Page, set?: keyof typeof SET, width = 1280, query = '') {
  // Before any script of the page's, so a control that measures itself at mount sees the values.
  if (set !== undefined)
    await page.addInitScript((css) => {
      // This runs before the parser has made the document, so it waits for the head.
      new MutationObserver((_, observer) => {
        if (document.head === null) return;
        observer.disconnect();
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
      }).observe(document, { childList: true, subtree: true });
    }, SET[set]);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(`${fixtureRoute('drawer')}&type-properties=1${query}`);
  await expect(page.getByTestId('segmented-stacked').locator('[data-cinder-stacked]')).toHaveCount(
    1,
  );
  await expect(page.getByTestId('segmented-select').locator('select')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

const read = (page: Page): Promise<Drawn> =>
  page.locator('.type-properties').evaluate((root, parts) => {
    const drawn: Record<string, string> = {};
    for (const host of root.querySelectorAll<HTMLElement>('[data-testid]')) {
      for (const part of parts) {
        host.querySelectorAll<HTMLElement>(part).forEach((element, index) => {
          const style = getComputedStyle(element);
          // A stacked row's line is the font's own (`line-height: normal`), which differs by
          // machine, so it is held by its least height.
          const height = element.closest('[data-cinder-stacked]')
            ? `min ${style.minBlockSize}`
            : `h ${Math.round(element.getBoundingClientRect().height * 100) / 100}`;
          drawn[`${host.dataset['testid']} ${part} ${index}`] =
            `${style.fontSize} | ${style.fontWeight} | ${style.color} | ${height}`;
          if (element instanceof HTMLInputElement && element.placeholder !== '') {
            const placeholder = getComputedStyle(element, '::placeholder');
            drawn[`${host.dataset['testid']} ${part} ${index} placeholder`] =
              `${placeholder.fontSize} | ${placeholder.color}`;
          }
        });
      }
    }
    return drawn;
  }, PARTS);

function expectAsRecorded(name: string, drawn: Drawn) {
  const recorded = JSON.parse(readFileSync(expectedFile, 'utf8')) as Record<string, Drawn>;
  expect(drawn).toEqual(recorded[name]);
}

const option = (page: Page, testId: string, name: string) =>
  page.getByTestId(testId).locator('.cinder-segmented-control-option', { hasText: name }).first();

const colorOf = (page: Page, testId: string, name: string) =>
  option(page, testId, name).evaluate((element) => getComputedStyle(element).color);

/** Every option of every control, hovered in turn: the unselected, selected and disabled colors. */
async function hovered(page: Page): Promise<Drawn> {
  const drawn: Drawn = {};
  for (const testId of [
    'segmented-md',
    'segmented-tabs',
    'segmented-stacked',
    'segmented-named',
    'band-accent',
    'band-night',
    'band-stacked-accent',
    'band-stacked-night',
  ]) {
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      // A disabled option is not actionable, so the pointer is moved there rather than `hover()`.
      const target = option(page, testId, name);
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      // The color eases in.
      await target.evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      drawn[`${testId} ${name}`] = await colorOf(page, testId, name);
    }
  }
  await page.mouse.move(0, 0);
  return drawn;
}

/** The named control's options as the server draws them, before the component mounts. */
const unmount = (page: Page) =>
  page.getByTestId('segmented-named').evaluate((host) => {
    for (const label of host.querySelectorAll<HTMLElement>('label')) {
      const input = label.querySelector('input')!;
      input.checked = label.dataset['cinderSegmentValue'] === 'alpha';
      label.setAttribute('data-cinder-unhydrated', '');
      label.removeAttribute('data-cinder-selected');
    }
  });

async function openModal(page: Page) {
  await page.getByTestId('open-modal').click();
  const dialog = page.locator('.cinder-modal[open]');
  await expect(dialog).toBeVisible();
  // The panel arrives in motion. A scroll-driven animation never finishes, so only timed ones count.
  await expect
    .poll(() =>
      dialog.evaluate(
        (element) =>
          element
            .getAnimations({ subtree: true })
            .filter(
              (animation) =>
                animation.timeline instanceof DocumentTimeline &&
                animation.playState !== 'finished',
            ).length,
      ),
    )
    .toBe(0);
  return dialog;
}

/** The title and input, and how far the close button's centre is from the title's first line's. */
const readModal = (page: Page) =>
  page.locator('.cinder-modal[open]').evaluate((dialog) => {
    const title = dialog.querySelector<HTMLElement>('.cinder-modal__title')!;
    const close = dialog.querySelector('.cinder-modal__close')!.getBoundingClientRect();
    const style = getComputedStyle(title);
    const box = title.getBoundingClientRect();
    const line = Number.parseFloat(style.lineHeight);
    return {
      sheet: dialog.getAttribute('data-cinder-sheet'),
      size: style.fontSize,
      weight: style.fontWeight,
      color: style.color,
      lines: Math.round(box.height / line),
      offCentre: Math.abs(close.top + close.height / 2 - (box.top + line / 2)),
    };
  });

const recordModal = (drawn: Awaited<ReturnType<typeof readModal>>): Drawn => ({
  title: `${drawn.sheet} | ${drawn.size} | ${drawn.weight} | ${drawn.color}`,
});

/** The served page names its theme on the root, which outranks the system's color scheme. */
const theme = (page: Page, name: 'light' | 'dark') =>
  page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
    document.documentElement.style.colorScheme = value;
  }, name);

test.describe('with a mouse, unset', () => {
  test('every part draws as it did, light, dark and in forced colors', async ({ page }) => {
    await open(page);
    expectAsRecorded('mouse', await read(page));
    await theme(page, 'dark');
    expectAsRecorded('dark', await read(page));
    await theme(page, 'light');
    await page.emulateMedia({ forcedColors: 'active' });
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    expectAsRecorded('forced', await read(page));
  });

  test('every option keeps its color under the pointer', async ({ page }) => {
    await open(page);
    expectAsRecorded('hover', await hovered(page));
  });

  test('a named control draws as it did before it mounts', async ({ page }) => {
    await open(page);
    await unmount(page);
    expectAsRecorded('unmounted', await read(page));
  });

  for (const width of [1280, 390]) {
    test(`the Modal title and close button at ${width}px`, async ({ page }) => {
      await open(page, undefined, width);
      await openModal(page);
      const modal = await readModal(page);
      expectAsRecorded(`modal ${width}`, recordModal(modal));
      expect(modal.offCentre).toBeLessThanOrEqual(1);
    });
  }
});

test.describe('by touch, unset', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('every part draws as it did', async ({ page }) => {
    await open(page, undefined, 390);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    expectAsRecorded('touch', await read(page));
  });
});

test('a SettingRow draws its error at the size of its description, and an ancestor sets it (COR-3744)', async ({
  page,
}) => {
  await open(page);
  const sizes = () =>
    page
      .locator('#type-setting')
      .locator('.cinder-form-field__description, .cinder-form-field__error')
      .evaluateAll((messages) => messages.map((message) => getComputedStyle(message).fontSize));
  await expect(page.getByText('Pick an earlier end.')).toBeVisible();
  expect(await sizes()).toEqual(['13px', '13px']);
  await page.addStyleTag({
    content: '.type-properties { --cinder-setting-row-message-font-size: 1.125rem; }',
  });
  expect(await sizes()).toEqual(['18px', '18px']);
});

const COLOR = 'rgb(180, 0, 90)';

/** The `font-size` part of a recorded or read line. */
const sizeOf = (line: string | undefined) => line?.split(' | ')[0];

const recorded = (name: string): Drawn =>
  (JSON.parse(readFileSync(expectedFile, 'utf8')) as Record<string, Drawn>)[name]!;

/** The painted heights of the two halves of a field joined to a button. */
const joined = (page: Page) =>
  page
    .getByTestId('button-group')
    .evaluate((host) =>
      ['.cinder-input', '.cinder-button'].map(
        (part) => host.querySelector(part)!.getBoundingClientRect().height,
      ),
    );

test.describe('set', () => {
  test('a field joined to a button stays as tall as the button', async ({ page }) => {
    await open(page);
    const [field, button] = await joined(page);
    expect(button).toBe(field);
    await open(page, 'large');
    const [larger, stretched] = await joined(page);
    expect(larger).toBeGreaterThan(field!);
    expect(stretched).toBe(larger);
  });

  test('a field, its placeholder and the text beside it follow the size', async ({ page }) => {
    await open(page, 'large');
    const drawn = await read(page);
    const unset = recorded('mouse');
    const followers = Object.keys(drawn).filter(
      (key) =>
        /\.cinder-(input|input-group__|number-input__adornment|date-range-field__date-input)/.test(
          key,
        ) && !/^(input-bare|input-own|search-own) /.test(key),
    );
    // Every family that draws an Input is among them.
    for (const id of [
      'input-sm',
      'input-units-md',
      'search-lg',
      'input-code',
      'input-disabled',
      'number',
      'duration',
      'duration-fixed',
      'phone',
      'time',
      'date-range',
      'color',
      'form-field',
      'setting-row',
    ]) {
      expect(followers.some((key) => key.startsWith(`${id} `))).toBe(true);
    }
    for (const key of followers) expect.soft(sizeOf(drawn[key]), key).toBe('20px');
    // A bare field, the selects beside a field and the shortcut hint keep their own sizes.
    for (const key of Object.keys(drawn).filter(
      (key) =>
        key.startsWith('input-bare ') ||
        key.includes('search-field__shortcut') ||
        (key.includes(' select ') && !key.startsWith('input-units-')),
    )) {
      expect.soft(sizeOf(drawn[key]), key).toBe(sizeOf(unset[key]));
    }
    expect.soft(sizeOf(drawn['input-own .cinder-input 0'])).toBe('24px');
    expect.soft(sizeOf(drawn['search-own .cinder-input 0'])).toBe('24px');
    expect.soft(sizeOf(drawn['search-own .cinder-input-group__leading 0'])).toBe('24px');
  });

  test('a DurationField measures its number at the size it is drawn', async ({ page }) => {
    await open(page, 'large');
    const slot = await page.getByTestId('duration').evaluate((host) => {
      const field = host.querySelector('.cinder-number-input-field')!;
      const input = field.querySelector('input')!;
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = `${style.fontSize} ${style.fontFamily}`;
      return {
        sizer: getComputedStyle(field, '::after').fontSize,
        room:
          input.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight),
        digits: context.measureText('00').width,
      };
    });
    expect(slot.sizer).toBe('20px');
    expect(slot.room).toBeGreaterThanOrEqual(slot.digits);
  });

  test('a size below the default shrinks a field with a mouse', async ({ page }) => {
    await open(page, 'small');
    const drawn = await read(page);
    for (const key of [
      'input-md .cinder-input 0',
      'input-md .cinder-input-group__leading 0',
      'input-units-md .cinder-input-group__unit 0',
    ]) {
      expect(sizeOf(drawn[key]), key).toBe('12px');
    }
  });

  test('options follow the size in every form but the Select', async ({ page }) => {
    await open(page, 'large');
    const drawn = await read(page);
    const unset = recorded('mouse');
    const options = Object.keys(drawn).filter(
      (key) => key.includes('segmented-control-option') && !key.startsWith('segmented-own '),
    );
    for (const key of options) {
      // The strip behind a Select is hidden; the Select itself follows neither property.
      if (key.startsWith('segmented-select ')) continue;
      expect.soft(sizeOf(drawn[key]), key).toBe('18px');
    }
    expect
      .soft(sizeOf(drawn['segmented-select select 0']))
      .toBe(sizeOf(unset['segmented-select select 0']));
    expect.soft(sizeOf(drawn['segmented-own .cinder-segmented-control-option 0'])).toBe('20px');
    const row = drawn['segmented-stacked .cinder-segmented-control-option 1']!;
    // The row is one line of the set size tall.
    expect
      .soft(row.split(' | ')[3])
      .not.toBe(unset['segmented-stacked .cinder-segmented-control-option 1']!.split(' | ')[3]);
    // A focused stacked row keeps the size, so nothing jumps.
    await option(page, 'segmented-stacked', 'Beta').focus();
    const focused = await read(page);
    expect(sizeOf(focused['segmented-stacked .cinder-segmented-control-option 1'])).toBe('18px');
  });

  test('only an option neither selected nor disabled takes the color', async ({ page }) => {
    await open(page, 'large');
    for (const testId of [
      'segmented-sm',
      'segmented-md',
      'segmented-lg',
      'segmented-tabs',
      'segmented-stacked',
      'segmented-named',
    ]) {
      expect.soft(await colorOf(page, testId, 'Beta'), testId).toBe(COLOR);
      expect.soft(await colorOf(page, testId, 'Alpha'), testId).not.toBe(COLOR);
      expect.soft(await colorOf(page, testId, 'Gamma'), testId).not.toBe(COLOR);
    }
    await unmount(page);
    expect.soft(await colorOf(page, 'segmented-named', 'Beta')).toBe(COLOR);
    expect.soft(await colorOf(page, 'segmented-named', 'Alpha')).not.toBe(COLOR);
  });

  test('selected, disabled, band, hover and forced colors keep their colors', async ({ page }) => {
    await open(page, 'large');
    const colors = (drawn: Drawn) =>
      Object.fromEntries(
        Object.entries(drawn)
          .filter(([key]) => key.includes('segmented-control-option'))
          .map(([key, line]) => [key, line.split(' | ')[2]!]),
      );
    const unset = colors(recorded('mouse'));
    const set = colors(await read(page));
    for (const [key, color] of Object.entries(unset)) {
      // Beta is the one option of each control that may take the color.
      const follows = key.endsWith(' 1') && !/^(band-|segmented-disabled)/.test(key);
      expect.soft(set[key], key).toBe(follows ? COLOR : color);
    }
    expect.soft(await hovered(page)).toEqual(recorded('hover'));
    await page.emulateMedia({ forcedColors: 'active' });
    expect.soft(colors(await read(page))).toEqual(colors(recorded('forced')));
  });

  test('labels, headings and titles take the weight', async ({ page }) => {
    await open(page, 'large');
    const drawn = await read(page);
    const weights = (part: string) =>
      Object.entries(drawn)
        .filter(([key]) => key.includes(part))
        .map(([key, line]) => [key, line.split(' | ')[1]!] as const);
    const labelled = [
      'input-md',
      'number',
      'duration',
      'time',
      'shortcut',
      'form-field',
      'setting-row',
    ];
    for (const id of labelled) {
      expect.soft(drawn[`${id} .cinder-form-field__label 0`]?.split(' | ')[1], id).toBe('800');
    }
    const unset = recorded('mouse');
    const own = ['own-select', 'own-textarea', 'own-combobox', 'own-checkbox', 'segmented-select'];
    for (const id of own) {
      const key = `${id} .cinder-form-field__label 0`;
      expect(unset[key], key).toBeDefined();
      expect.soft(drawn[key]?.split(' | ')[1], id).toBe(unset[key]?.split(' | ')[1]);
    }
    for (const part of [
      '.cinder-alert__heading',
      '.cinder-callout__title',
      '.cinder-collapsible__label',
    ]) {
      expect(weights(part).length).toBeGreaterThan(0);
      for (const [key, weight] of weights(part)) expect.soft(weight, key).toBe('500');
    }
  });

  for (const set of ['large', 'small'] as const) {
    for (const width of [1280, 390]) {
      test(`the Modal title is ${set} at ${width}px, with the close button on it`, async ({
        page,
      }) => {
        await open(page, set, width);
        await openModal(page);
        const modal = await readModal(page);
        expect(modal.sheet).toBe(width === 390 ? 'docked' : null);
        expect(modal.size).toBe(set === 'large' ? '30px' : '14px');
        if (set === 'large') expect(modal.lines).toBeGreaterThan(1);
        expect(modal.offCentre).toBeLessThanOrEqual(1);
      });
    }
  }
});

test.describe('set, by touch', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('a field and the text beside it never go below 16px', async ({ page }) => {
    await open(page, 'small', 390);
    const drawn = await read(page);
    for (const key of [
      'input-md .cinder-input 0',
      'input-md .cinder-input-group__leading 0',
      'input-md .cinder-input-group__trailing 0',
      'input-units-md .cinder-input-group__unit 0',
      'date-range .cinder-date-range-field__date-input 0',
    ]) {
      expect.soft(sizeOf(drawn[key]), key).toBe('16px');
    }
  });

  test('a size above the floor reaches the text beside a field', async ({ page }) => {
    await open(page, 'large', 390);
    const drawn = await read(page);
    expect(sizeOf(drawn['input-md .cinder-input 0'])).toBe('20px');
    expect(sizeOf(drawn['input-md .cinder-input-group__leading 0'])).toBe('20px');
  });
});

/** Where a joined field's painted box and its button sit. */
async function pair(page: Page, testId: string) {
  const box = async (part: string) =>
    (await page.getByTestId(testId).locator(part).first().boundingBox())!;
  const field = await box('.cinder-input-group, input.cinder-input');
  const button = await box('.cinder-button');
  return { field, button };
}

for (const touch of [false, true]) {
  test.describe(`joined buttons, ${touch ? 'by touch' : 'with a mouse'}`, () => {
    if (touch) test.use({ hasTouch: true, isMobile: true });

    for (const size of [undefined, '1.125rem']) {
      const at = size === undefined ? 'nothing set' : size;
      const openJoined = async (page: Page) => {
        await open(page, undefined, touch ? 390 : 1280, '&joined');
        if (size !== undefined)
          await page.evaluate(
            (value) =>
              document.documentElement.style.setProperty('--cinder-input-font-size', value),
            size,
          );
      };

      test(`a button in a Tooltip is as tall as the field, ${at}`, async ({ page }) => {
        await openJoined(page);
        const { field, button } = await pair(page, 'joined-tooltip');
        expect(button.height).toBe(field.height);
        expect(button.y).toBe(field.y);
      });

      test(`an icon-only button in a Tooltip is as tall as the field, ${at}`, async ({ page }) => {
        await openJoined(page);
        const { field, button } = await pair(page, 'joined-tooltip-icon');
        expect(button.height).toBe(field.height);
        expect(button.y).toBe(field.y);
      });

      test(`a button keeps off what a NumberInput draws around itself, ${at}`, async ({ page }) => {
        await openJoined(page);
        for (const testId of ['joined-number', 'joined-hidden']) {
          const { field, button } = await pair(page, testId);
          expect(button.height, testId).toBe(field.height);
        }
        const input = page.getByTestId('joined-number').locator('input').first();
        await input.fill('abc');
        await input.press('Tab');
        await expect(
          page.getByTestId('joined-number').locator('.cinder-input-field__error:not(:empty)'),
        ).toBeVisible();
        for (const testId of ['joined-number', 'joined-described']) {
          const { field, button } = await pair(page, testId);
          expect(button.height, testId).toBeLessThanOrEqual(field.height);
        }
      });
    }
  });
}
