/// <reference lib="dom" />
/**
 * COR-3672: what a `SchemaForm` shows is what it sends, for every control it draws, in every state
 * the script can find it in:
 *
 * - untouched: sends the served value;
 * - changed and left: shows and sends the change;
 * - changed, focus still on it (menus, boxes and switches by keyboard): the same, focus stays;
 * - half typed with focus: the text and cursor stay, the next key continues them, Enter sends
 *   what shows, and so does leaving and pressing Submit;
 * - text selected with focus: the selection stays and the next key replaces it;
 * - filled again by the browser on a reload or a Back: sends what it shows.
 *
 * Buttons (tri-state, chips, secret) take nothing until mount. Nothing may make up focus or blur.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { SCHEMA_FORM_FIELD_KINDS } from '../../../schema-form/src/components/schema-form/schema-form-model.ts';
import {
  CONTROL_CASES,
  formValue,
  type ControlCaseId,
} from './server-rendered/schema-form-controls-cases.ts';

const SOURCE = new URL('./server-rendered/schema-form-controls.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/schema-form-controls';
const URL_OF_PAGE = new URL(PATH, FIXTURE_ORIGIN).href;
const ENTRY = '/hydrate-schema-form-controls.js';

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-controls-'));
  try {
    const entry = new URL('./server-rendered/hydrate-schema-form-controls.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    clientOutputs = await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/**
 * Serves the page with its script at the end, as an application does, holding the script back until
 * `release` is called.
 */
async function serve(page: Page): Promise<{ posts: string[]; release: () => void }> {
  const posts: string[] = [];
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await page.addInitScript(() => {
    const invented: string[] = [];
    Object.assign(window, { invented });
    for (const type of ['focus', 'blur', 'focusin', 'focusout']) {
      window.addEventListener(
        type,
        (event) => {
          if (!event.isTrusted) invented.push(type);
        },
        true,
      );
    }
  });
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route(new URL(ENTRY, FIXTURE_ORIGIN).href, async (route) => {
    await held;
    await route.fallback();
  });
  const links = styles.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
  const document = rendered
    .document()
    .replace('</body>', () => `${links}<script type="module" src="${ENTRY}"></script></body>`);
  await page.route(URL_OF_PAGE, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: document }),
  );
  await page.route(`${URL_OF_PAGE}/save`, (route) => {
    posts.push(route.request().postData() ?? '');
    return route.fulfill({ status: 204 });
  });
  await page.route(`${URL_OF_PAGE}/elsewhere`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Elsewhere</title>' }),
  );
  return { posts, release };
}

const submitOf = (form: Locator) => form.getByRole('button', { name: 'Submit' });

async function ready(page: Page, form: Locator): Promise<void> {
  await page.waitForLoadState('load');
  await expect(page.locator('body[data-hydrated]')).toBeVisible();
  await expect(submitOf(form)).toBeEnabled();
}

const firstInput = (form: Locator) => form.locator('input:not([type="hidden"])').first();
const numberOf = (form: Locator) => form.getByRole('spinbutton').first();
const unitOf = (form: Locator) => form.locator('select');
const UNIT_MILLISECONDS: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

const orNothing = (key: string, entry: unknown) =>
  entry === '' || entry === undefined ? {} : { [key]: entry };

async function textShown(form: Locator) {
  return orNothing('v', await firstInput(form).inputValue());
}

async function numberShown(form: Locator) {
  const text = await numberOf(form).inputValue();
  return orNothing('v', text === '' ? undefined : Number(text));
}

async function durationShown(form: Locator) {
  const text = await numberOf(form).inputValue();
  const unit = await unitOf(form).inputValue();
  return orNothing(
    'timeoutMs',
    text === '' ? undefined : Number(text) * (UNIT_MILLISECONDS[unit] ?? Number.NaN),
  );
}

async function tagsShown(form: Locator) {
  const chips = await form.locator('.cinder-tag-input__chip-label').allTextContents();
  const draft = await form.locator('.cinder-tag-input__input').inputValue();
  return { v: draft === '' ? chips : [...chips, draft] };
}

type Control = {
  /** What a person does to the control, before the script or after. */
  change: (form: Locator) => Promise<unknown>;
  /** The payload the form's controls now show. */
  shown: (form: Locator) => Promise<unknown>;
  /** The payload after `change` made before the script; the served value when it can do nothing. */
  changed: unknown;
};

const typed = (text: string) => (form: Locator) => firstInput(form).fill(text);
/** A button does nothing until the script runs, so there is nothing to carry over. */
const pressed = (name: string) => (form: Locator) =>
  form.getByText(name, { exact: true }).first().click({ force: true });

const CONTROLS: Record<ControlCaseId, Control> = {
  text: { change: typed('typed'), shown: textShown, changed: { v: 'typed' } },
  lines: {
    change: typed('typed'),
    // A one-line input shows a value without its break, and the value is still sent whole.
    shown: async (form) => {
      const text = await firstInput(form).inputValue();
      return { v: text === 'line oneline two' ? 'line one\nline two' : text };
    },
    changed: { v: 'typed' },
  },
  password: { change: typed('typed'), shown: textShown, changed: { v: 'typed' } },
  date: { change: typed('2026-03-04'), shown: textShown, changed: { v: '2026-03-04' } },
  number: {
    change: (form) => numberOf(form).fill('7.25'),
    shown: numberShown,
    changed: { v: 7.25 },
  },
  integer: { change: (form) => numberOf(form).fill('7'), shown: numberShown, changed: { v: 7 } },
  duration: {
    change: async (form) => {
      await numberOf(form).fill('30');
      await unitOf(form).selectOption('s');
    },
    shown: durationShown,
    changed: { timeoutMs: 30_000 },
  },
  'duration-unit': {
    change: (form) => unitOf(form).selectOption('s'),
    shown: durationShown,
    changed: { timeoutMs: 1000 },
  },
  'duration-seconds': {
    change: (form) => numberOf(form).fill('45'),
    shown: durationShown,
    changed: { timeoutMs: 45_000 },
  },
  checkbox: {
    change: (form) => form.getByRole('checkbox').check(),
    shown: async (form) => ({ v: await form.getByRole('checkbox').isChecked() }),
    changed: { v: true },
  },
  switch: {
    change: (form) => form.getByRole('switch').uncheck(),
    shown: async (form) => ({ v: await form.getByRole('switch').isChecked() }),
    changed: { v: false },
  },
  'tri-state': {
    change: pressed('Yes'),
    shown: async (form) => {
      const chosen = await form.locator('[aria-checked="true"]').textContent();
      return { v: { 'Not set': null, Yes: true, No: false }[chosen?.trim() ?? ''] };
    },
    changed: { v: null },
  },
  enum: {
    change: (form) => form.locator('select').selectOption({ label: 'medium' }),
    shown: async (form) => ({
      v: JSON.parse(await form.locator('select').inputValue()) as unknown,
    }),
    changed: { v: 'medium' },
  },
  chips: {
    change: pressed('b'),
    shown: async (form) => {
      const chosen = await form.locator('[aria-pressed="true"]').allTextContents();
      return { v: chosen.map((text) => text.trim()) };
    },
    changed: { v: ['a'] },
  },
  tags: { change: typed('three'), shown: tagsShown, changed: { v: ['one', 'three'] } },
  'tags-row': { change: typed('three'), shown: tagsShown, changed: { v: ['one', 'three'] } },
  record: {
    change: (form) => form.locator('input:not([type="hidden"])').nth(1).fill('new'),
    shown: async (form) => {
      const inputs = form.locator('input:not([type="hidden"])');
      return {
        v: { [await inputs.nth(0).inputValue()]: await inputs.nth(1).inputValue() },
      };
    },
    changed: { v: { k: 'new' } },
  },
  choice: {
    change: (form) => numberOf(form).fill('7'),
    shown: async (form) => ({ v: { days: Number(await numberOf(form).inputValue()) } }),
    changed: { v: { days: 7 } },
  },
  array: {
    change: typed('typed'),
    shown: async (form) => ({ v: [orNothing('n', await firstInput(form).inputValue())] }),
    changed: { v: [{ n: 'typed' }] },
  },
  object: {
    change: typed('typed'),
    shown: async (form) => ({ v: orNothing('n', await firstInput(form).inputValue()) }),
    changed: { v: { n: 'typed' } },
  },
  json: {
    change: (form) => form.locator('textarea, .cm-content').first().fill('{"a": 1}'),
    shown: async (form) => {
      // The editor replaces the served textarea once its own script arrives.
      const editor = form.locator('.cm-content');
      await expect(editor).toBeVisible();
      return { v: JSON.parse((await editor.textContent()) ?? '') as unknown };
    },
    changed: { v: { a: 1 } },
  },
  secret: {
    change: pressed('token'),
    shown: async (form) => {
      await expect(form.getByRole('combobox')).toContainText('token');
      return { v: { $secret: 'token' } };
    },
    changed: { v: { $secret: 'token' } },
  },
};

/** The JSON the form posts when its Submit is pressed. */
async function send(form: Locator, posts: string[]): Promise<unknown> {
  await submitOf(form).click();
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  expect(posts).toHaveLength(1);
  return JSON.parse(new URLSearchParams(posts[0]).get('payload') ?? 'null') as unknown;
}

test.afterEach(async ({ page }) => {
  const invented = await page.evaluate(() => (window as { invented?: string[] }).invented ?? []);
  expect(invented).toEqual([]);
});

/** A field typed in as the script arrives: what is there, what is typed after, what is sent. */
type Typing = {
  target: (form: Locator) => Locator;
  before: string;
  after: string;
  sent: unknown;
  /** What was sent had nothing more been typed. */
  early: unknown;
  /** Keys that put the cursor where typing goes on, when `before` is added to the served text. */
  append?: boolean;
  /** Enter adds a tag or a line here, so Submit is pressed after it. */
  enterStays?: boolean;
};

const lastSpinbutton = (form: Locator) => numberOf(form);
const nameOfRecord = (form: Locator) => form.locator('input:not([type="hidden"])').nth(1);
const jsonText = (form: Locator) => form.locator('textarea, .cm-content').first();
const minutes = (before: string, after: string): Typing => ({
  target: lastSpinbutton,
  before,
  after,
  sent: { timeoutMs: Number(`${before}${after}`) * 60_000 },
  early: { timeoutMs: Number(before) * 60_000 },
});
const amount = (before: string, after: string): Typing => ({
  target: numberOf,
  before,
  after,
  sent: { v: Number(`${before}${after}`) },
  early: { v: Number(before) },
});
const word = (target: Typing['target'], wrap: (entry: string) => unknown): Typing => ({
  target,
  before: 'ha',
  after: 'lf',
  sent: wrap('half'),
  early: wrap('ha'),
});

/** `null` where nothing is typed. */
const TYPING: Record<ControlCaseId, Typing | null> = {
  text: word(firstInput, (v) => ({ v })),
  lines: {
    target: firstInput,
    before: '!',
    after: '?',
    append: true,
    sent: { v: 'line oneline two!?' },
    early: { v: 'line oneline two!' },
  },
  password: word(firstInput, (v) => ({ v })),
  // Typed segment by segment, in its own test.
  date: null,
  number: amount('1.', '5'),
  integer: amount('1', '2'),
  duration: minutes('1.', '5'),
  'duration-unit': minutes('1.0', '5'),
  'duration-seconds': {
    target: numberOf,
    before: '1.',
    after: '5',
    sent: { timeoutMs: 1500 },
    early: { timeoutMs: 1000 },
  },
  checkbox: null,
  switch: null,
  'tri-state': null,
  enum: null,
  chips: null,
  tags: {
    target: (form) => form.locator('.cinder-tag-input__input'),
    before: 'thr',
    after: 'ee',
    sent: { v: ['one', 'three'] },
    early: { v: ['one', 'thr'] },
    enterStays: true,
  },
  'tags-row': {
    target: (form) => form.locator('.cinder-tag-input__input'),
    before: 'thr',
    after: 'ee',
    sent: { v: ['one', 'three'] },
    early: { v: ['one', 'thr'] },
    enterStays: true,
  },
  record: word(nameOfRecord, (v) => ({ v: { k: v } })),
  choice: {
    target: numberOf,
    before: '7',
    after: '5',
    sent: { v: { days: 75 } },
    early: { v: { days: 7 } },
  },
  array: word(firstInput, (n) => ({ v: [{ n }] })),
  object: word(firstInput, (n) => ({ v: { n } })),
  json: {
    target: jsonText,
    before: '{"a": 1',
    after: '2}',
    sent: { v: { a: 12 } },
    early: null,
    enterStays: true,
  },
  secret: null,
};

/** The other decimals a number passes through as it is typed. */
const DECIMALS = [
  ['1.0', '5'],
  ['0.000', '4'],
  ['-0.', '5'],
  ['0.0004', ''],
] as const;

/** Menus, boxes and switches, answered by keyboard so focus stays on them. */
const KEYED: Partial<Record<ControlCaseId, (form: Locator) => Promise<Locator>>> = {
  enum: async (form) => {
    const menu = form.locator('select');
    await menu.focus();
    await menu.selectOption({ label: 'medium' });
    return menu;
  },
  'duration-unit': async (form) => {
    const menu = unitOf(form);
    await menu.focus();
    await menu.selectOption('s');
    return menu;
  },
  checkbox: async (form) => {
    const box = form.getByRole('checkbox');
    await box.press('Space');
    return box;
  },
  switch: async (form) => {
    const toggle = form.getByRole('switch');
    await toggle.press('Space');
    return toggle;
  },
};

/** The page with the script held back, and the case's form in it. */
async function open(page: Page, id: string) {
  const served = await serve(page);
  await page.goto(URL_OF_PAGE, { waitUntil: 'commit' });
  const form = page.locator(`form#${id}`);
  await expect(submitOf(form)).toBeDisabled();
  return { ...served, form };
}

const textOf = (target: Locator) =>
  target.evaluate((element) =>
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? element.value
      : (element.textContent ?? ''),
  );

const sentOf = (posts: string[]) =>
  JSON.parse(new URLSearchParams(posts[0]).get('payload') ?? 'null') as unknown;

/** Types `typing.before` before the script, and starts the script with the field focused. */
/**
 * Submits twice: the first click leaves a focused field, whose own message can move Submit from
 * under the pointer, and the second once sent the form without the refused field. Which message the
 * second leaves is as for the same text typed after mount, so only its arrival is awaited.
 */
async function refusedTwice(form: Locator, field: Locator, posts: string[]): Promise<void> {
  await submitOf(form).click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  const first = (await form.textContent()) ?? '';
  expect(first).toMatch(/valid number|must be (number|integer)/u);
  await submitOf(form).click();
  await expect(form).not.toHaveText(first, { useInnerText: false });
  expect(posts).toEqual([]);
}

async function halfType(page: Page, id: string, typing: Typing, select = false) {
  const opened = await open(page, id);
  const target = typing.target(opened.form);
  if (typing.append) {
    await target.focus();
    await page.keyboard.press('End');
    await page.keyboard.type(typing.before);
  } else await target.fill(typing.before);
  if (select) await page.keyboard.press('Shift+ArrowLeft');
  const text = await textOf(target);
  opened.release();
  await ready(page, opened.form);
  // The JSON editor replaces the textarea once its own script arrives, and takes the focus along.
  if (id === 'json') await expect(opened.form.locator('.cm-content')).toBeFocused();
  else {
    await expect(target).toBeFocused();
    expect(await textOf(target)).toBe(text);
  }
  return { ...opened, target, text };
}

for (const entry of CONTROL_CASES) {
  const typing = TYPING[entry.id];
  if (!typing) continue;

  test.describe(`${entry.id}, half typed with focus`, () => {
    for (const way of ['Enter', 'leaving and Submit'] as const) {
      test(`goes on being typed, then ${way}`, async ({ page }) => {
        const { posts, form, target, text } = await halfType(page, entry.id, typing);
        await page.keyboard.type(typing.after);
        if (entry.id !== 'json') await expect(target).toHaveValue(`${text}${typing.after}`);
        if (way === 'Enter') {
          await page.keyboard.press(entry.id === 'json' ? 'Tab' : 'Enter');
          if (typing.enterStays) await submitOf(form).click();
        } else {
          await target.evaluate(() => (document.activeElement as HTMLElement).blur());
          await submitOf(form).click();
        }
        await expect.poll(() => posts.length).toBe(1);
        expect(sentOf(posts)).toEqual(typing.sent);
      });
    }

    if (typing.early !== null) {
      test('Enter right after sends what it shows', async ({ page }) => {
        const { posts, form } = await halfType(page, entry.id, typing);
        await page.keyboard.press('Enter');
        if (typing.enterStays) await submitOf(form).click();
        await expect.poll(() => posts.length).toBe(1);
        expect(sentOf(posts)).toEqual(typing.early);
      });

      test('a selection stays, and the next key replaces it', async ({ page }) => {
        const { target, text } = await halfType(page, entry.id, typing, true);
        await page.keyboard.type('3');
        await expect(target).toHaveValue(`${text.slice(0, -1)}3`);
      });
    }
  });
}

for (const [before, after] of DECIMALS) {
  for (const [id, typing] of [
    ['number', amount(before, after)],
    ['duration', minutes(before, after)],
  ] as const) {
    test(`${id}: ${before} then "${after}" sends what was typed`, async ({ page }) => {
      const { posts } = await halfType(page, id, typing);
      await page.keyboard.type(after);
      await page.keyboard.press('Enter');
      await expect.poll(() => posts.length).toBe(1);
      expect(sentOf(posts)).toEqual(typing.sent);
    });
  }
}

for (const finish of ['Enter', 'a click on Submit'] as const) {
  test(`a date typed segment by segment goes on where it was, then ${finish}`, async ({ page }) => {
    // What these keys give where no script ever arrives. WebKit here takes none of them.
    const untouched = await page.context().newPage();
    const reference = await open(untouched, 'date');
    await firstInput(reference.form).focus();
    await untouched.keyboard.type('03042026');
    const typed = await firstInput(reference.form).inputValue();
    reference.release();
    await untouched.close();

    const { posts, form, release } = await open(page, 'date');
    const date = firstInput(form);
    await date.focus();
    await page.keyboard.type('030420');
    release();
    await ready(page, form);
    await expect(date).toBeFocused();
    await page.keyboard.type('26');
    await expect(date).toHaveValue(typed);
    if (finish === 'Enter') await page.keyboard.press('Enter');
    else await submitOf(form).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(sentOf(posts)).toEqual({ v: typed });
  });
}

// An unfinished date has no value, only what its segments show, and WebKit here takes no keys. What
// the same keys give once the page is ready is what they give when typed before it.
for (const [id, typedEarly, typedLater, what] of [
  ['date-empty', '12', '', 'only the month'],
  ['date-empty', '12', '252026', 'only the month, then the rest'],
  ['date', 'Backspace', '', 'with its month taken out'],
] as const) {
  test(`a date typed ${what} keeps what was typed`, async ({ page }) => {
    const run = async (tab: Page, early: boolean) => {
      const { posts, form, release } = await open(tab, id);
      const date = firstInput(form);
      if (!early) {
        release();
        await ready(tab, form);
      }
      await date.focus();
      if (typedEarly === 'Backspace') await tab.keyboard.press(typedEarly);
      else await tab.keyboard.type(typedEarly);
      if (early) {
        release();
        await ready(tab, form);
        await expect(date).toBeFocused();
      }
      await tab.keyboard.type(typedLater);
      const state = await date.evaluate((element: HTMLInputElement) => ({
        value: element.value,
        unfinished: element.validity.badInput,
      }));
      // Pressed from the keyboard: the page is long enough that WebKit can still be scrolling to the
      // field when a pointer lands, and the click then misses the button.
      await submitOf(form).press('Enter');
      // A served date with a segment out is refused; a blank one half typed is sent without it, as
      // after mount. The form is not read while a sent one is being answered, which WebKit holds up.
      if (id === 'date' && state.unfinished) await expect(form).toContainText(/complete date/iu);
      else await expect.poll(() => posts.length).toBe(1);
      return { ...state, sent: posts.length ? sentOf(posts) : 'nothing' };
    };
    const after = await page.context().newPage();
    const reference = await run(after, false);
    await after.close();
    expect(await run(page, true)).toEqual(reference);
  });
}

// A served date with one part taken out before the script keeps the other two: typed back, the date
// sent is the one typing the same keys after mount gives.
for (const [part, steps, typed] of [
  ['month', 0, '07'],
  ['day', 1, '09'],
  ['year', 2, '2027'],
] as const) {
  test(`a served date keeps its other parts when the ${part} is taken out early`, async ({
    page,
  }) => {
    const run = async (tab: Page, early: boolean) => {
      const { posts, form, release } = await open(tab, 'date');
      const date = firstInput(form);
      if (!early) {
        release();
        await ready(tab, form);
      }
      await date.focus();
      for (let step = 0; step < steps; step += 1) await tab.keyboard.press('ArrowRight');
      await tab.keyboard.press('Backspace');
      if (early) {
        release();
        await ready(tab, form);
        await expect(date).toBeFocused();
      }
      await tab.keyboard.type(typed);
      const value = await date.inputValue();
      await submitOf(form).press('Enter');
      await expect.poll(() => posts.length).toBe(1);
      return { value, sent: sentOf(posts) };
    };
    const after = await page.context().newPage();
    const reference = await run(after, false);
    await after.close();
    expect(await run(page, true)).toEqual(reference);
  });
}

// The same with the field left before the script: a date missing a part is not dropped without a word.
for (const id of ['date', 'date-row', 'date-list'] as const) {
  for (const [part, steps, typed] of [
    ['month', 0, '07'],
    ['day', 1, '09'],
    ['year', 2, '2027'],
  ] as const) {
    test(`${id}: left with the ${part} taken out, it says the date is unfinished`, async ({
      page,
    }) => {
      const run = async (tab: Page, early: boolean) => {
        const { posts, form, release } = await open(tab, id);
        const date = form.locator('input[type="date"]').first();
        if (!early) {
          release();
          await ready(tab, form);
        }
        const toPart = async () => {
          await date.focus();
          for (let step = 0; step < steps; step += 1) await tab.keyboard.press('ArrowRight');
        };
        await toPart();
        await tab.keyboard.press('Backspace');
        await date.blur();
        if (early) {
          release();
          await ready(tab, form);
        }
        await submitOf(form).press('Enter');
        await expect(form).toContainText(/complete date/u);
        expect(posts).toEqual([]);
        // The other two parts are still there: the missing one typed back makes a date.
        await date.blur();
        await toPart();
        await tab.keyboard.type(typed);
        const value = await date.inputValue();
        await submitOf(form).press('Enter');
        await expect.poll(() => posts.length).toBe(1);
        return { value, sent: sentOf(posts) };
      };
      // Playwright's WebKit takes no part out of a date, so there is nothing to lose.
      test.skip(test.info().project.name === 'webkit', 'WebKit types nothing into a date field');
      const after = await page.context().newPage();
      const reference = await run(after, false);
      await after.close();
      expect(await run(page, true)).toEqual(reference);
    });
  }
}

// A whole date typed into a blank field before the script reaches whoever holds the value.
for (const [name, field, shows] of [
  ['bound', '#bound-date', (date: string) => date],
  ['controlled', '#controlled-date', (date: string) => date],
  ['hosted', '#hosted-date input[type="date"]', (date: string) => JSON.stringify({ v: date })],
] as const) {
  test(`a whole date typed early into a ${name} field is its value, said once`, async ({
    page,
    browserName,
  }) => {
    const { form, release } = await open(page, 'date');
    const date = page.locator(field);
    await date.focus();
    await page.keyboard.type('12252026');
    const typed = await date.inputValue();
    expect(typed).toBe(browserName === 'webkit' ? '' : '2026-12-25');
    release();
    await ready(page, form);
    await expect(date).toHaveValue(typed);
    // WebKit here takes no keys, so there nothing was typed and nothing is said.
    await expect(page.getByTestId(name)).toHaveText(typed ? shows(typed) : '');
  });
}

test('a half-typed date stays half typed, and a controlled date wins over an early one', async ({
  page,
}) => {
  const { form, release } = await open(page, 'date');
  await page.locator('#kept-date').focus();
  await page.keyboard.type('12252026');
  const bound = page.locator('#bound-date');
  await bound.focus();
  await page.keyboard.type('12');
  const half = () => bound.evaluate((input: HTMLInputElement) => input.validity.badInput);
  const before = await half();
  release();
  await ready(page, form);
  expect(await half()).toBe(before);
  await expect(page.getByTestId('bound')).toHaveText('');
  await expect(page.locator('#kept-date')).toHaveValue('2026-01-02');
});

/** Leaves the page and comes back to it, where the browser fills the form in again. */
async function goBackTo(page: Page, form: Locator): Promise<void> {
  await page.goto(`${URL_OF_PAGE}/elsewhere`);
  await page.goBack({ waitUntil: 'load' });
  await ready(page, form);
}

test('a duration whose unit was changed is sent after Back', async ({ page }) => {
  const { posts, form, release } = await open(page, 'duration');
  release();
  await ready(page, form);
  await unitOf(form).selectOption('s');
  await expect(numberOf(form)).toHaveValue('60');
  await goBackTo(page, form);
  const shown = await durationShown(form);
  expect(await send(form, posts)).toEqual(shown);
  expect(shown).toEqual({ timeoutMs: 60_000 });
});

test('an empty duration is sent empty after Back', async ({ page }) => {
  const { posts, form, release } = await open(page, 'duration-empty');
  release();
  await ready(page, form);
  await unitOf(form).selectOption('s');
  await goBackTo(page, form);
  await submitOf(form).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(sentOf(posts)).toEqual({});
});

for (const when of ['before', 'after'] as const) {
  test(`1 typed over "1 minute" ${when} the script is sent`, async ({ page }) => {
    const { posts, form, release } = await open(page, 'duration');
    const field = numberOf(form);
    if (when === 'before') await field.fill('1');
    release();
    await ready(page, form);
    if (when === 'after') await field.fill('1');
    await field.blur();
    await submitOf(form).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(sentOf(posts)).toEqual({ timeoutMs: 60_000 });
  });
}

for (const [id, answer] of Object.entries(KEYED) as [
  ControlCaseId,
  NonNullable<(typeof KEYED)[ControlCaseId]>,
][]) {
  test(`${id}: answered by keyboard, keeps the focus and sends the answer`, async ({ page }) => {
    const { posts, form, release } = await open(page, id);
    const target = await answer(form);
    const shown = await CONTROLS[id].shown(form);
    release();
    await ready(page, form);
    await expect(target).toBeFocused();
    expect(await CONTROLS[id].shown(form)).toEqual(shown);
    expect(await send(form, posts)).toEqual(shown);
  });
}

test.describe('in a German browser', () => {
  test.use({ locale: 'de-DE' });

  const decimal = (text: string) => Number(text.replace(',', '.'));

  for (const id of ['number', 'duration'] as const) {
    for (const where of ['still focused', 'left'] as const) {
      const entered = async (page: Page, typed: string) => {
        const opened = await open(page, id);
        const field = numberOf(opened.form);
        await field.fill(typed);
        if (where === 'left') await field.blur();
        opened.release();
        await ready(page, opened.form);
        return { ...opened, field };
      };

      test(`${id}: an early 1.5, ${where}, sends what shows`, async ({ page }) => {
        const { posts, form, field } = await entered(page, '1.5');
        const shown = decimal(await field.inputValue());
        await submitOf(form).click();
        await expect.poll(() => posts.length).toBe(1);
        expect(sentOf(posts)).toEqual(
          id === 'number' ? { v: shown } : { timeoutMs: shown * 60_000 },
        );
      });

      // The server showed an English number, so a decimal comma cannot be read.
      test(`${id}: an early 1,5, ${where}, is refused and nothing old is sent`, async ({
        page,
      }) => {
        const { posts, form, field } = await entered(page, '1,5');
        await expect(field).toHaveValue('1,5');
        // A field still being typed in is judged when it is left.
        if (where === 'left') await expect(field).toHaveAttribute('aria-invalid', 'true');
        await refusedTwice(form, field, posts);
      });
    }
  }
});

for (const id of ['number', 'duration'] as const) {
  for (const where of ['still focused', 'left'] as const) {
    test(`${id}: a text that is no number, ${where}, is refused and nothing is sent`, async ({
      page,
    }) => {
      const { posts, form, release } = await open(page, id);
      const field = numberOf(form);
      await field.fill('abc');
      if (where === 'left') await field.blur();
      release();
      await ready(page, form);
      await expect(field).toHaveValue('abc');
      if (where === 'left') await expect(field).toHaveAttribute('aria-invalid', 'true');
      await refusedTwice(form, field, posts);
    });
  }
}

test('every kind of field has a control here', () => {
  const covered = new Set<string>(CONTROL_CASES.map((entry) => entry.kind));
  expect([...covered].toSorted()).toEqual([...SCHEMA_FORM_FIELD_KINDS].toSorted());
});

for (const entry of CONTROL_CASES) {
  const control = CONTROLS[entry.id];

  test.describe(entry.id, () => {
    test('left alone, sends the served value', async ({ page }) => {
      const { posts, release } = await serve(page);
      await page.goto(URL_OF_PAGE, { waitUntil: 'commit' });
      const form = page.locator(`form#${entry.id}`);
      await expect(submitOf(form)).toBeDisabled();
      release();
      await ready(page, form);
      const shown = await control.shown(form);
      expect(shown).toEqual(formValue(entry));
      expect(await send(form, posts)).toEqual(formValue(entry));
    });

    test('answered before the script, shows and sends the answer', async ({ page }) => {
      const { posts, release } = await serve(page);
      await page.goto(URL_OF_PAGE, { waitUntil: 'commit' });
      const form = page.locator(`form#${entry.id}`);
      await expect(submitOf(form)).toBeDisabled();
      await control.change(form);
      release();
      await ready(page, form);
      expect(await control.shown(form)).toEqual(control.changed);
      expect(await send(form, posts)).toEqual(control.changed);
    });

    test('changed and left before the script, shows and sends the change', async ({ page }) => {
      const { posts, form, release } = await open(page, entry.id);
      await control.change(form);
      await form.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      release();
      await ready(page, form);
      expect(await control.shown(form)).toEqual(control.changed);
      expect(await send(form, posts)).toEqual(control.changed);
    });

    for (const way of ['a reload', 'Back'] as const) {
      test(`after ${way}, sends what it shows`, async ({ page }) => {
        const { posts, release } = await serve(page);
        await page.goto(URL_OF_PAGE, { waitUntil: 'commit' });
        const form = page.locator(`form#${entry.id}`);
        await expect(submitOf(form)).toBeDisabled();
        await control.change(form);
        release();
        await ready(page, form);
        if (way === 'a reload') await page.reload();
        else {
          await page.goto(`${URL_OF_PAGE}/elsewhere`);
          await page.goBack({ waitUntil: 'load' });
        }
        await ready(page, form);
        const shown = await control.shown(form);
        // A browser brings the answer back or serves the field afresh, and nothing else.
        expect([control.changed, formValue(entry)]).toContainEqual(shown);
        expect(await send(form, posts)).toEqual(shown);
      });
    }
  });
}
