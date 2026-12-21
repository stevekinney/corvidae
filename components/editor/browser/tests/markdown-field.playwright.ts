/// <reference lib="dom" />
/**
 * MarkdownField in a real browser: its control row at phone widths, its toolbar toggle, and what it
 * gives a native form. A browser decides form association, a disabled fieldset and constraint
 * validation by itself, so happy-dom cannot answer any of those.
 */

import {
  prepareSvelteServerSource,
  renderSvelteOnServer,
  type ComponentEntry,
  type Viewport,
} from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { fixtureEntry } from '@lostgradient/testing/playwright/editor-fixture';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';

const fieldSource = resolve(
  import.meta.dirname,
  '../../src/lib/components/markdown-field/markdown-field.svelte',
);

// The server render runs in a child process that compiles Svelte for development unless NODE_ENV
// says otherwise, and a mix of development and production output cannot render.
process.env['NODE_ENV'] ??= 'test';

// Compile the server graph once, outside any timed test.
await prepareSvelteServerSource(fieldSource);

const entry = fixtureEntry('markdown-field');
const VIEWPORT: Viewport = { name: 'desktop', width: 1280, height: 900 };
const SOURCE = '## Title\n\n- first\n- second';
/** Browsers report fractional box metrics. */
const TOLERANCE = 0.5;
/** Longer than Milkdown's listener debounce and the editor's own, together. */
const SETTLED_MILLISECONDS = 600;

type ComponentPage = {
  open(args: {
    entry: ComponentEntry;
    theme: 'light';
    viewport: Viewport;
    fixtureName: string;
  }): Promise<Page>;
};

async function openFixture(componentPage: ComponentPage): Promise<Page> {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORT,
    fixtureName: 'assertion',
  });
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(9);
  return page;
}

const surface = (page: Page, id: string) => page.locator(`#${id} .ProseMirror`);

/** The `notes` entries a form holds right now. */
const entries = (page: Page, form: string) =>
  page.evaluate(
    (id) => new FormData(document.getElementById(id) as HTMLFormElement).getAll('notes'),
    form,
  );

/** Make the whole document bold and read the form in the same task as the last keystroke. */
async function boldThenRead(page: Page, id: string, form: string): Promise<string[]> {
  await surface(page, id).click();
  await page.keyboard.press('ControlOrMeta+A');
  return page.evaluate(
    ([fieldId, formId]) => {
      const button = document
        .getElementById(fieldId!)!
        .closest('.cinder-markdown-field')!
        .querySelector<HTMLButtonElement>('button[aria-label^="Bold"]');
      if (!button) throw new Error('The toolbar has no Bold button.');
      button.click();
      return new FormData(document.getElementById(formId!) as HTMLFormElement)
        .getAll('notes')
        .map(String);
    },
    [id, form],
  );
}

for (const width of [320, 240]) {
  test(`the control row and editor fit ${width}px without horizontal overflow`, async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const metrics = await page.locator(`.fixture-markdown-field-${width}`).evaluate((container) => {
      const field = container.querySelector('.cinder-markdown-field')!;
      const bar = field.querySelector('.cinder-markdown-field__bar')!;
      const editor = field.querySelector('.markdown-editor-wrapper')!;
      const probe = document.createElement('span');
      probe.style.display = 'block';
      probe.style.blockSize = 'var(--cinder-space-2)';
      container.append(probe);
      const gap = probe.getBoundingClientRect().height;
      probe.remove();
      const box = container.getBoundingClientRect();
      return {
        width: box.width,
        gap,
        between: editor.getBoundingClientRect().top - bar.getBoundingClientRect().bottom,
        overflow: container.scrollWidth - container.clientWidth,
        right: Math.max(
          ...Array.from(bar.querySelectorAll('button'), (b) => b.getBoundingClientRect().right),
          editor.getBoundingClientRect().right,
        ),
        containerRight: box.right,
      };
    });
    expect(metrics.width).toBeCloseTo(width, 0);
    expect(Math.abs(metrics.between - metrics.gap)).toBeLessThanOrEqual(TOLERANCE);
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.right).toBeLessThanOrEqual(metrics.containerRight + TOLERANCE);
  });
}

test('the toggle hides and shows the toolbar', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const field = page.locator('.fixture-markdown-field-320');
  const hide = field.getByRole('button', { name: 'Hide formatting' });
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await expect(field.getByRole('toolbar')).toBeVisible();
  await hide.click();
  await expect(field.getByRole('toolbar')).toHaveCount(0);
  const show = field.getByRole('button', { name: 'Show formatting' });
  await expect(show).toHaveAttribute('aria-pressed', 'false');
  await show.click();
  await expect(field.getByRole('toolbar')).toBeVisible();
});

test('Tab goes from the toggle through the toolbar into the surface', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  await page.locator('#wide').evaluate((element) => {
    element.closest('.cinder-markdown-field')!.querySelector('button')!.focus();
  });
  const stops: string[] = [];
  for (let press = 0; press < 3; press += 1) {
    await page.keyboard.press('Tab');
    stops.push(
      await page.evaluate(() => {
        const active = document.activeElement!;
        const role = active.getAttribute('role') ?? active.localName;
        return `${role}:${active.getAttribute('aria-label') ?? ''}`;
      }),
    );
  }
  // Two stops name one editor: the editor's host, then its editing surface.
  expect(stops[1]).toBe('application:Release notes');
  expect(stops[2]).toBe('textbox:Release notes');
});

test('server markup submits the value before anything hydrates it', async ({ page }) => {
  const markup = await renderSvelteOnServer(fieldSource, {
    id: 'served',
    name: 'notes',
    value: SOURCE,
  });
  // No script runs, so this is the form as a person could submit it ahead of hydration.
  await page.setContent(`<form id="served-form">${markup}</form>`);
  expect(await entries(page, 'served-form')).toEqual([SOURCE]);
});

test('an untouched field submits value byte for byte', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  await surface(page, 'plain').click();
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  expect(await entries(page, 'plain-form')).toEqual([SOURCE]);
});

test('an edit still inside the debounce is submitted', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const [submitted] = await boldThenRead(page, 'plain', 'plain-form');
  expect(submitted).toContain('**first**');
});

test('reset returns the form and the surface to the initial value', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  await boldThenRead(page, 'plain', 'plain-form');
  await page.locator('#plain-form button[type="reset"]').click();
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  expect(await entries(page, 'plain-form')).toEqual([SOURCE]);
  await expect(surface(page, 'plain').locator('strong')).toHaveCount(0);
});

test('a field tied to a form by the form attribute submits', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  expect(await entries(page, 'attributed-form')).toEqual(['word']);
  const [submitted] = await boldThenRead(page, 'attributed', 'attributed-form');
  expect(submitted?.trim()).toBe('**word**');
});

test('a disabled fieldset omits the field, does not require it and locks the surface', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  const valid = () =>
    page.evaluate(() =>
      (document.getElementById('fieldset-form') as HTMLFormElement).checkValidity(),
    );
  expect(await entries(page, 'fieldset-form')).toEqual([]);
  // The field is required and empty, so only the fieldset can be why the form is valid.
  expect(await valid()).toBe(true);
  await expect(surface(page, 'fenced')).toHaveAttribute('contenteditable', 'false');
  await page.getByTestId('enable').click();
  await expect(surface(page, 'fenced')).toHaveAttribute('contenteditable', 'true');
  expect(await entries(page, 'fieldset-form')).toEqual(['']);
  expect(await valid()).toBe(false);
});

test('another entry with the same name is kept', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  expect(await entries(page, 'doubled-form')).toEqual(['other', 'word']);
});

test('a disabled field is omitted and a read-only one submits', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  expect(await entries(page, 'disabled-form')).toEqual([]);
  expect(await entries(page, 'readonly-form')).toEqual(['word']);
  for (const form of ['disabled-form', 'readonly-form']) {
    expect(
      await page.evaluate(
        (id) => (document.getElementById(id) as HTMLFormElement).checkValidity(),
        form,
      ),
    ).toBe(true);
  }
});

test('an empty required field blocks submission, then submits once it has content', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(surface(page, 'required')).toBeFocused();
  await expect(surface(page, 'required')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#required-required-error')).not.toBeEmpty();
  await expect(page.getByTestId('submissions')).toHaveText('0');
  expect(
    await page.evaluate(() =>
      (document.getElementById('required-form') as HTMLFormElement).checkValidity(),
    ),
  ).toBe(false);

  // Type and submit in one task: the edit is still inside the editor's debounce.
  await page.keyboard.type('done');
  await page.evaluate(() =>
    (document.getElementById('required-form') as HTMLFormElement).requestSubmit(),
  );
  await expect(page.getByTestId('submissions')).toHaveText('1');
  await expect(page.getByTestId('submitted')).toContainText('done');
});

test('novalidate and formnovalidate skip the check', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  await page.evaluate(() => {
    const form = document.getElementById('required-form') as HTMLFormElement;
    form.noValidate = true;
    form.requestSubmit();
    form.noValidate = false;
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    button.formNoValidate = true;
    form.requestSubmit(button);
  });
  await expect(page.getByTestId('submissions')).toHaveText('2');
});
