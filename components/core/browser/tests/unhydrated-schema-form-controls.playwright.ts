/// <reference lib="dom" />
/**
 * COR-3672: what a `SchemaForm` shows is what it sends, for every control it draws, whether the
 * control was left alone, answered before the script arrived, or filled again by the browser on a
 * reload or a Back.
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
async function send(page: Page, form: Locator, posts: string[]): Promise<unknown> {
  await submitOf(form).click();
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  expect(posts).toHaveLength(1);
  return JSON.parse(new URLSearchParams(posts[0]).get('payload') ?? 'null') as unknown;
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
      expect(await send(page, form, posts)).toEqual(formValue(entry));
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
      expect(await send(page, form, posts)).toEqual(control.changed);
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
        expect(await send(page, form, posts)).toEqual(shown);
      });
    }
  });
}
