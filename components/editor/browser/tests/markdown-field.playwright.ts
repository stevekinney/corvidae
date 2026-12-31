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
import type { Locator, Page } from '@playwright/test';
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
    hasTouch?: boolean;
    onPage?: (page: Page) => Promise<void>;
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

/** Every state at rest, with a Textarea in each of them below the fold to compare against. */
async function openStates(
  componentPage: ComponentPage,
  hasTouch = false,
  viewport = VIEWPORT,
): Promise<Page> {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport,
    fixtureName: 'states',
    hasTouch,
  });
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(5);
  await expect(page.locator('#state-required-required-error')).not.toBeEmpty();
  return page;
}

/** The frame a field draws around its toolbar and surface. */
const frame = (page: Page, id: string) => page.locator(`.markdown-editor-wrapper:has(#${id})`);

/** What a field's box looks like, as the browser computes it. */
const FRAME_PROPERTIES = [
  'border-top-color',
  'border-top-style',
  'border-top-width',
  'border-top-left-radius',
  'background-color',
  'box-shadow',
] as const;

const computed = (page: Page, selector: string, properties: readonly string[]) =>
  page.locator(selector).evaluate((element, names) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
  }, properties);

/** How far the toggle's box stops short of the end edge of the field `id` is in; negative past it. */
const toggleGap = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((surfaceElement) => {
    const field = surfaceElement.closest('.cinder-markdown-field-field')!;
    const toggle = field.querySelector<HTMLElement>('.cinder-markdown-field__toggle')!;
    const box = toggle.getBoundingClientRect();
    const frameBox = field.querySelector('.markdown-editor-wrapper')!.getBoundingClientRect();
    return getComputedStyle(toggle).direction === 'rtl'
      ? box.left - frameBox.left
      : frameBox.right - box.right;
  });

/** Where a field's label and frame start within it, and how tall its toggle is. */
const placement = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((surfaceElement) => {
    const field = surfaceElement.closest('.cinder-markdown-field-field')!;
    const top = field.getBoundingClientRect().top;
    const topOf = (selector: string) =>
      field.querySelector(selector)!.getBoundingClientRect().top - top;
    const toggle = field.querySelector('.cinder-markdown-field__toggle');
    return {
      label: topOf('.cinder-markdown-field-label'),
      frame: topOf('.markdown-editor-wrapper'),
      pageTop: top,
      toggleHeight: toggle?.getBoundingClientRect().height,
    };
  });

/** How much room the focused toggle's ring leaves to what is above and below it. */
const ringRoom = async (page: Page, id: string) => {
  const toggle = page.locator(
    `.cinder-markdown-field-field:has(#${id}) .cinder-markdown-field__toggle`,
  );
  await toggle.focus();
  // Away and back by keyboard, so the ring shows. Forward first: an editor before the toggle would
  // keep the Tab that should return from it.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  return toggle.evaluate((element) => {
    const style = getComputedStyle(element);
    const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const box = element.getBoundingClientRect();
    const field = element.closest('.cinder-markdown-field-field')!;
    const frameTop = field.querySelector('.markdown-editor-wrapper')!.getBoundingClientRect().top;
    const label = field.querySelector('.cinder-markdown-field-label')!.getBoundingClientRect();
    return {
      focused: element.matches(':focus-visible') && style.outlineStyle !== 'none',
      reach,
      toFrame: frameTop - (box.bottom + reach),
      aboveField: field.getBoundingClientRect().top - (box.top - reach),
      toLabel: box.top - reach - label.bottom,
    };
  });
};

// With no coarse pointer the toggle takes no height from its label's row. `state-disabled` is the
// same field without a toggle, and `state-error` has the toggle on a row of its own.
for (const width of [1280, 320]) {
  test(`a field with the toggle lines up with a disabled one at ${width}px`, async ({
    componentPage,
  }) => {
    const page = await openStates(componentPage, false, { ...VIEWPORT, width });
    for (const direction of ['ltr', 'rtl']) {
      await page.evaluate((value) => (document.documentElement.dir = value), direction);
      const disabled = await placement(page, 'state-disabled');
      for (const id of ['state-required', 'state-hidden']) {
        const field = await placement(page, id);
        const name = `${id} ${direction}`;
        expect(Math.abs(field.label - disabled.label), name).toBeLessThanOrEqual(TOLERANCE);
        expect(Math.abs(field.frame - disabled.frame), name).toBeLessThanOrEqual(TOLERANCE);
        // The first row of a wide page holds both, so their tops compare on the page too.
        if (width === 1280 && id === 'state-required')
          expect(Math.abs(field.pageTop - disabled.pageTop)).toBeLessThanOrEqual(TOLERANCE);
        const ring = await ringRoom(page, id);
        expect(ring.focused, name).toBe(true);
        expect(ring.toFrame, name).toBeGreaterThan(0);
        // Fields stacked 12px apart keep the ring off the one above.
        expect(ring.aboveField, name).toBeLessThan(12);
      }
      const ownRow = await page
        .locator('.cinder-markdown-field-field:has(#state-error) .cinder-markdown-field__toggle')
        .boundingBox();
      expect(ownRow!.height, direction).toBeCloseTo(28, 0);
    }
  });
}

test('with a coarse pointer the toggle keeps a 44px target off the first control', async ({
  componentPage,
}) => {
  const page = await openStates(componentPage, true, { ...VIEWPORT, width: 320 });
  const metrics = await page
    .locator('.cinder-markdown-field-field:has(#state-required)')
    .evaluate((field) => {
      field.scrollIntoView({ block: 'center' });
      const toggle = field.querySelector<HTMLElement>('.cinder-markdown-field__toggle')!;
      const target = getComputedStyle(toggle, '::before');
      const border = Number.parseFloat(getComputedStyle(toggle).borderTopWidth);
      const control = field.querySelector('[role="toolbar"] button')!;
      const box = control.getBoundingClientRect();
      const x = box.left + box.width / 2;
      return {
        coarse: matchMedia('(pointer: coarse)').matches,
        face: toggle.getBoundingClientRect().height,
        target:
          toggle.getBoundingClientRect().height -
          2 * border -
          Number.parseFloat(target.top) -
          Number.parseFloat(target.bottom),
        takesOwnHit: [box.top + 1, box.top + box.height / 2].map((y) =>
          control.contains(document.elementFromPoint(x, y)),
        ),
      };
    });
  expect(metrics.coarse).toBe(true);
  expect(metrics.face).toBeCloseTo(28, 0);
  expect(metrics.target).toBeGreaterThanOrEqual(44);
  expect(metrics.takesOwnHit).toEqual([true, true]);
});

/** The surface's height, and the height its `lines` of text plus its padding would take. */
const heightInLines = (page: Page, id: string, lines: number) =>
  page.locator(`#${id}`).evaluate((element, count) => {
    const content = getComputedStyle(element.querySelector('.ProseMirror')!);
    const padding =
      Number.parseFloat(content.paddingTop) + Number.parseFloat(content.paddingBottom);
    return {
      height: element.getBoundingClientRect().height,
      lines: count * Number.parseFloat(getComputedStyle(element).lineHeight) + padding,
    };
  }, lines);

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
  test(`the label row and editor fit ${width}px without horizontal overflow`, async ({
    componentPage,
  }) => {
    const page = await openFixture(componentPage);
    const metrics = await page.locator(`.fixture-markdown-field-${width}`).evaluate((container) => {
      const row = container.querySelector('.cinder-form-field__label-row')!;
      const label = row.firstElementChild!.getBoundingClientRect();
      const toggle = row.querySelector('button')!.getBoundingClientRect();
      const editor = container.querySelector('.markdown-editor-wrapper')!;
      const box = container.getBoundingClientRect();
      return {
        width: box.width,
        sameRow: label.top < toggle.bottom && toggle.top < label.bottom,
        overflow: container.scrollWidth - container.clientWidth,
        right: Math.max(toggle.right, editor.getBoundingClientRect().right),
        containerRight: box.right,
      };
    });
    expect(metrics.width).toBeCloseTo(width, 0);
    expect(metrics.sameRow).toBe(true);
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.right).toBeLessThanOrEqual(metrics.containerRight + TOLERANCE);
  });
}

test('Bold and Italic stay in a narrow toolbar while the rest of their group folds', async ({
  componentPage,
}) => {
  const page = await openFixture(componentPage);
  const toolbar = page.locator('.fixture-markdown-field-320').getByRole('toolbar');
  await expect(toolbar.locator('[data-testid="toolbar-bold"]')).toBeVisible();
  await expect(toolbar.locator('[data-testid="toolbar-italic"]')).toBeVisible();
  await expect(toolbar.locator('[data-testid="toolbar-code"]')).toHaveCount(0);
});

test('the toggle keeps a quiet face in both states', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const toggle = page
    .locator('.fixture-markdown-field-320')
    .getByRole('button', { name: /^(Hide|Show) formatting$/ });
  for (const pressed of ['true', 'false']) {
    await expect(toggle).toHaveAttribute('aria-pressed', pressed);
    await page.mouse.move(0, 0);
    await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(toggle).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    if (pressed === 'true') await toggle.click();
  }
});

// `state-hidden` has the toggle on its label's row, and `state-error`, inside a FormField, on a row
// of its own. A field may sit flush in its container, so nothing of it reaches past its own box.
for (const width of [1280, 390, 320, 240]) {
  test(`the toggle's box ends on the field's end edge at ${width}px`, async ({ componentPage }) => {
    const page = await openStates(componentPage, false, { ...VIEWPORT, width });
    for (const direction of ['ltr', 'rtl']) {
      await page.evaluate((value) => (document.documentElement.dir = value), direction);
      for (const id of ['state-required', 'state-hidden', 'state-error']) {
        const gap = await toggleGap(page, id);
        expect(Math.abs(gap), `${id} ${direction}`).toBeLessThanOrEqual(TOLERANCE);
      }
      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(sideways, direction).toBeLessThanOrEqual(0);
    }
  });
}

test('a toggle wrapped under a long label stays on the end edge', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const row = page.locator('.fixture-markdown-field-320 .cinder-form-field__label-row');
  await row.evaluate((element) => {
    element.firstElementChild!.textContent = 'A label long enough to take the whole of its row';
  });
  for (const direction of ['ltr', 'rtl']) {
    await page.evaluate((value) => (document.documentElement.dir = value), direction);
    const wrapped = await row.evaluate(
      (element) =>
        element.querySelector('button')!.getBoundingClientRect().top >=
        element.firstElementChild!.getBoundingClientRect().bottom,
    );
    expect(wrapped, direction).toBe(true);
    expect(Math.abs(await toggleGap(page, 'wide')), direction).toBeLessThanOrEqual(TOLERANCE);
    const ring = await ringRoom(page, 'wide');
    expect(ring.focused, direction).toBe(true);
    expect(ring.toFrame, `${direction} frame`).toBeGreaterThan(0);
    expect(ring.toLabel, `${direction} label`).toBeGreaterThan(0);
  }
});

for (const [state, id] of [
  ['rest', 'state-hidden'],
  ['invalid', 'state-error'],
  ['invalid', 'state-required'],
  ['disabled', 'state-disabled'],
  ['readonly', 'state-readonly'],
] as const) {
  test(`${id} draws the box a ${state} Textarea draws`, async ({ componentPage }) => {
    const page = await openStates(componentPage);
    const reference = await computed(page, `#reference-${state}`, FRAME_PROPERTIES);
    for (const property of FRAME_PROPERTIES)
      await expect(frame(page, id)).toHaveCSS(property, reference[property]!);
  });
}

for (const [state, id] of [
  ['rest', 'state-hidden'],
  ['invalid', 'state-error'],
] as const) {
  test(`${id} draws one focus ring, the one a ${state} Textarea draws`, async ({
    componentPage,
  }) => {
    const page = await openStates(componentPage);
    await page.locator(`#reference-${state}`).focus();
    await expect(page.locator(`#reference-${state}`)).not.toHaveCSS('box-shadow', 'none');
    // Read it once it has finished easing in.
    await page.waitForTimeout(SETTLED_MILLISECONDS);
    const ring = await computed(page, `#reference-${state}`, ['box-shadow']);
    await surface(page, id).click();
    await expect(frame(page, id)).toHaveCSS('box-shadow', ring['box-shadow']!);
    await expect(page.locator(`#${id}`)).toHaveCSS('box-shadow', 'none');
  });
}

test('a focused toolbar button draws its own ring and no second one', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const field = page.locator('.fixture-markdown-field-320');
  await field.locator('[data-testid="toolbar-bold"]').focus();
  await expect(frame(page, 'wide')).toHaveCSS('box-shadow', 'none');
});

test('the surface reads the touch floor and keeps its heading scale', async ({ componentPage }) => {
  const sizes = async (hasTouch: boolean) => {
    const page = await openStates(componentPage, hasTouch);
    return page.evaluate(() => {
      const size = (selector: string) =>
        Number.parseFloat(getComputedStyle(document.querySelector(selector)!).fontSize);
      return {
        coarse: matchMedia('(pointer: coarse)').matches,
        surface: size('#state-readonly'),
        heading: size('#state-readonly h2'),
        textarea: size('#reference-rest'),
      };
    });
  };
  const fine = await sizes(false);
  const coarse = await sizes(true);
  expect(coarse.coarse).toBe(true);
  expect(coarse.textarea).toBe(16);
  expect(coarse.surface).toBe(16);
  // A heading is sized from the page's type scale, so the floor leaves it where it was.
  expect(coarse.heading).toBe(fine.heading);
  expect(coarse.heading).toBeGreaterThan(coarse.surface);
});

test('rows is the least height of the surface, and content grows past it', async ({
  componentPage,
}) => {
  const page = await openStates(componentPage);
  const one = await heightInLines(page, 'state-required', 1);
  expect(Math.abs(one.height - one.lines)).toBeLessThanOrEqual(TOLERANCE);
  const grown = await heightInLines(page, 'state-readonly', 1);
  expect(grown.height).toBeGreaterThan(grown.lines);
  const empty = await openFixture(componentPage);
  const four = await heightInLines(empty, 'narrow', 4);
  expect(Math.abs(four.height - four.lines)).toBeLessThanOrEqual(TOLERANCE);
});

test('an empty field with no placeholder shows none', async ({ componentPage }) => {
  const page = await openFixture(componentPage);
  const content = await page
    .locator('#narrow .ProseMirror p')
    .evaluate((element) => getComputedStyle(element, '::before').content);
  expect(['""', 'none']).toContain(content);
});

test('the states page shows every state in one viewport', async ({ componentPage }) => {
  const page = await openStates(componentPage);
  await expect(frame(page, 'state-disabled')).toBeInViewport({ ratio: 1 });
  await expect(frame(page, 'state-readonly')).toBeInViewport({ ratio: 1 });
  await expect(frame(page, 'state-hidden')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#state-required-required-error')).toBeInViewport({ ratio: 1 });
  await expect(frame(page, 'state-hidden').getByRole('toolbar')).toHaveCount(0);
});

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
    element
      .closest('.cinder-markdown-field-field')!
      .querySelector<HTMLButtonElement>('.cinder-markdown-field__toggle')!
      .focus();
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

/** A one-pixel PNG, so a request the field does make loads quietly. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Opens the options fixture, collecting every request for a remote image from before it loads. */
async function openOptions(componentPage: ComponentPage, viewport = VIEWPORT) {
  const requested: string[] = [];
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport,
    fixtureName: 'suppressed',
    onPage: async (opened) => {
      await opened.route('https://images.example/**', async (route) => {
        requested.push(new URL(route.request().url()).pathname);
        await route.fulfill({ contentType: 'image/png', body: PIXEL });
      });
    },
  });
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(2);
  return { page, requested };
}

/** Puts `flavors` on the clipboard or in a drag, and delivers it to the second field's surface. */
const deliver = (page: Page, how: 'paste' | 'drop', flavors: Record<string, string>) =>
  page.locator('#received .ProseMirror').evaluate(
    (surface, { kind, data }) => {
      const transfer = new DataTransfer();
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
      const box = surface.getBoundingClientRect();
      (surface as HTMLElement).focus();
      surface.dispatchEvent(
        kind === 'paste'
          ? new ClipboardEvent('paste', {
              clipboardData: transfer,
              bubbles: true,
              cancelable: true,
            })
          : new DragEvent('drop', {
              dataTransfer: transfer,
              clientX: box.left + 4,
              clientY: box.top + 4,
              bubbles: true,
              cancelable: true,
            }),
      );
    },
    { kind: how, data: flavors },
  );

/** Every way an image reaches the field, each with its own address. */
async function sendImages(page: Page): Promise<void> {
  const image = (name: string) => `https://images.example/${name}.png`;
  await deliver(page, 'paste', {
    'text/html':
      `<p><strong>a</strong><img src="${image('html')}" srcset="${image('srcset')} 2x"></p>` +
      `<picture><source srcset="${image('source')}"><img src="${image('picture')}"></picture>` +
      `<p style="background-image:url(${image('background')})"><em>b</em></p>` +
      `<div style="background:url(${image('shorthand')})">c</div>`,
  });
  await deliver(page, 'paste', { 'text/plain': `![Plain](${image('plain')})` });
  await deliver(page, 'paste', { 'text/markdown': `![Flavor](${image('flavor')})` });
  await deliver(page, 'drop', { 'text/html': `<p><img src="${image('dropped')}"></p>` });
  await page.locator('#received .ProseMirror').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(`![Typed](${image('typed')})`);
  await page.getByRole('button', { name: 'Set later' }).click();
}

/** The ways that draw an image. Typed Markdown stays text in this surface, so it draws none. */
const ARRIVING = ['html', 'picture', 'plain', 'flavor', 'dropped'];

test('loads remote images when nothing holds them back', async ({ componentPage }) => {
  const { page, requested } = await openOptions(componentPage);
  await page.getByRole('button', { name: 'Load remote images' }).click();
  await sendImages(page);
  // The control for the test below: each route draws an image, so a count of none means held back.
  await expect
    .poll(() => [...new Set(requested)].toSorted())
    .toEqual(expect.arrayContaining(['value', 'later', ...ARRIVING].map((name) => `/${name}.png`)));
});

test('requests no remote image, however it arrives, and keeps it in the value', async ({
  componentPage,
}) => {
  const { page, requested } = await openOptions(componentPage);
  await sendImages(page);
  await expect(page.locator('#held .markdown-editor-held-image')).toHaveText(
    'Remote image blocked: Later',
  );
  for (const name of [...ARRIVING, 'typed']) {
    await expect(page.getByTestId('received-value')).toContainText(
      `https://images.example/${name}.png`,
    );
  }
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  expect(requested).toEqual([]);
  await expect(page.locator('img[src*="images.example"]')).toHaveCount(0);
});

test('keeps a dropped picture when Enter arrives before the click is reported', async ({
  componentPage,
}) => {
  const { page } = await openOptions(componentPage);
  await deliver(page, 'paste', { 'text/html': '<p>first</p><p>second</p>' });
  // The drop leaves the new picture selected.
  await deliver(page, 'drop', {
    'text/html': '<p><img src="https://images.example/dropped.png"></p>',
  });
  // On a busy page the keys queued behind a click run before the browser reports the caret it
  // moved (`selectionchange`). Holding the report back is that order every time.
  await page.evaluate(() =>
    window.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true),
  );
  await page.locator('#received .ProseMirror p', { hasText: 'second' }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('after');
  // Enter went in where the click put the caret, and the picture is still ahead of it.
  await expect(page.getByTestId('received-value')).toContainText(
    /dropped\.png[\s\S]*first\s+second\s+after/,
  );
});

test('shows the four chosen buttons at 390 pixels, under the chosen name', async ({
  componentPage,
}) => {
  const { page } = await openOptions(componentPage, { ...VIEWPORT, width: 390 });
  const toolbar = page.locator('#held-toolbar');
  await expect(toolbar).toHaveAccessibleName('Formatting');
  const buttons = toolbar.getByRole('button');
  await expect(buttons).toHaveCount(4);
  for (const [index, name] of ['Bold', 'Italic', 'Insert Link', 'Bullet List'].entries()) {
    await expect(buttons.nth(index)).toHaveAccessibleName(new RegExp(`^${name}`));
    await expect(buttons.nth(index)).toBeInViewport({ ratio: 1 });
  }
  await expect(toolbar.getByRole('button', { name: 'More formatting' })).toHaveCount(0);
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

/** The sheet, open, with the caret in its field. */
async function openSheet(componentPage: ComponentPage, width = VIEWPORT.width): Promise<Page> {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: { ...VIEWPORT, width },
    fixtureName: 'sheet',
  });
  await page.getByRole('button', { name: 'Open sheet' }).click();
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(1);
  await surface(page, 'sheet-body').click();
  return page;
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Capture' });
const sheetValue = async (page: Page): Promise<string> =>
  JSON.parse((await page.getByTestId('sheet-value').textContent()) ?? '""') as string;

test('one Escape in the field closes its Modal', async ({ componentPage }) => {
  const page = await openSheet(componentPage);
  await page.keyboard.type('word');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('an Escape in the field leaves a Modal that takes none open', async ({ componentPage }) => {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORT,
    fixtureName: 'sheet',
  });
  await page.getByRole('button', { name: 'Open locked sheet' }).click();
  await surface(page, 'locked-body').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  await expect(page.getByRole('dialog', { name: 'Locked' })).toBeVisible();
});

test('in a Modal that takes no Escape, one still closes the block type menu', async ({
  componentPage,
}) => {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORT,
    fixtureName: 'sheet',
  });
  await page.getByRole('button', { name: 'Open locked sheet' }).click();
  const locked = page.getByRole('dialog', { name: 'Locked' });
  await locked.getByRole('button', { name: /: Paragraph$/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  await expect(locked).toBeVisible();
});

test('Escape closes an open link panel first, then the Modal', async ({ componentPage }) => {
  const page = await openSheet(componentPage);
  const panel = page.getByRole('dialog', { name: 'Insert Link' });
  await sheet(page)
    .getByRole('button', { name: /^Add link/ })
    .click();
  await expect(panel.getByRole('textbox', { name: 'URL' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await surface(page, 'sheet-body').focus();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('with the caret back in the surface, Escape still closes only the link panel', async ({
  componentPage,
}) => {
  const page = await openSheet(componentPage);
  const panel = page.getByRole('dialog', { name: 'Insert Link' });
  await page.keyboard.press('ControlOrMeta+k');
  await expect(panel.getByRole('textbox', { name: 'URL' })).toBeFocused();
  await surface(page, 'sheet-body').focus();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await expect(surface(page, 'sheet-body')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('Escape closes the formatting panel first, then the Modal', async ({ componentPage }) => {
  const page = await openSheet(componentPage, 320);
  await sheet(page).getByRole('button', { name: 'More formatting' }).click();
  const panel = page.getByRole('group', { name: 'Additional formatting' });
  await expect(panel).toBeVisible();
  // A tooltip is a layer of its own, so it takes the first press. Hover the first button, where
  // focus lands: not every browser draws a tooltip for that focus, and which buttons overflow
  // depends on the browser's fonts.
  await panel.getByRole('button').first().hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await surface(page, 'sheet-body').click();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('with text at twice its size, the link panel stays on a 320 pixel screen', async ({
  componentPage,
}) => {
  const viewport = { name: 'mobile', width: 320, height: 640 } as const;
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport,
    fixtureName: 'sheet',
  });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await page.getByRole('button', { name: 'Open sheet' }).click();
  await surface(page, 'sheet-body').click();
  await page.keyboard.press('ControlOrMeta+k');
  const panel = page.getByRole('dialog', { name: 'Insert Link' });
  const url = panel.getByRole('textbox', { name: 'URL' });
  await expect(url).toBeFocused();

  await expect(panel.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await expect(url).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('button', { name: 'Insert' })).toBeInViewport({ ratio: 1 });
  const box = (await panel.boundingBox())!;
  const insert = (await panel.getByRole('button', { name: 'Insert' }).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  expect(insert.x + insert.width).toBeLessThanOrEqual(box.x + box.width);
});

const UNDO = 'ControlOrMeta+z';

/** The stored values, each in a form. */
async function openLoading(componentPage: ComponentPage): Promise<Page> {
  const page = await componentPage.open({
    entry,
    theme: 'light',
    viewport: VIEWPORT,
    fixtureName: 'loading',
  });
  await expect(page.locator('.markdown-editor-wrapper[data-ready="true"]')).toHaveCount(4);
  return page;
}

const loaded = async (page: Page, id: string, what: 'value' | 'reports'): Promise<unknown> =>
  JSON.parse((await page.getByTestId(`${id}-${what}`).textContent()) ?? 'null');

for (const [id, stored] of [
  ['emptied', 'one\n\n<br />\n\ntwo\n'],
  ['ended', 'one\n'],
] as const) {
  test(`loading ${JSON.stringify(stored)} adds nothing to undo`, async ({ componentPage }) => {
    const page = await openLoading(componentPage);
    await expect(frame(page, id).getByRole('button', { name: /^Undo/ })).toBeDisabled();
    await surface(page, id).focus();
    await page.keyboard.press(UNDO);
    await page.waitForTimeout(SETTLED_MILLISECONDS);
    expect(await loaded(page, id, 'value')).toBe(stored);
    expect(await entries(page, `${id}-form`)).toEqual([stored]);
    expect(await loaded(page, id, 'reports')).toEqual([]);
  });
}

test('typing into a stored value focused from script starts at its start', async ({
  componentPage,
}) => {
  const page = await openLoading(componentPage);
  await surface(page, 'ended').focus();
  await page.keyboard.type('X');
  await expect.poll(() => loaded(page, 'ended', 'value')).toBe('Xone');
});

test('another spelling adds nothing to undo, and a new value arrives and undoes', async ({
  componentPage,
}) => {
  const page = await openLoading(componentPage);
  const undo = frame(page, 'spelled').getByRole('button', { name: /^Undo/ });
  await page.getByRole('button', { name: 'Respell' }).click();
  await surface(page, 'spelled').focus();
  await page.keyboard.press(UNDO);
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  await expect(undo).toBeDisabled();
  expect(await entries(page, 'spelled-form')).toEqual(['* a']);
  expect(await loaded(page, 'spelled', 'reports')).toEqual([]);

  await page.getByRole('button', { name: 'Replace' }).click();
  await expect(surface(page, 'spelled')).toHaveText('new');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  await surface(page, 'spelled').focus();
  await page.keyboard.press(UNDO);
  await expect(surface(page, 'spelled')).toHaveText('a');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  const value = await loaded(page, 'spelled', 'value');
  expect(await entries(page, 'spelled-form')).toEqual([value]);
  expect(((await loaded(page, 'spelled', 'reports')) as string[]).at(-1)).toBe(value);
});

test('a page that adds a final newline to each report keeps the caret', async ({
  componentPage,
}) => {
  const page = await openLoading(componentPage);
  await surface(page, 'newlined').getByText('word').click();
  // ProseMirror writes its own caret back 20ms after the surface takes focus, which would undo a
  // Home pressed before then.
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  // At the start, where a caret sent to the end would show.
  await page.keyboard.press('Home');
  await page.keyboard.type('a');
  await expect.poll(() => loaded(page, 'newlined', 'value')).toBe('aword\n');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  await page.keyboard.type('b');
  await expect.poll(() => loaded(page, 'newlined', 'value')).toBe('abword\n');
});

for (const [opener, name] of [
  ['Open kept', 'Kept'],
  ['Open busy', 'Busy'],
] as const) {
  test(`${name}: a dialog that takes no Escape leaves a search input and a select list theirs`, async ({
    componentPage,
    browserName,
  }) => {
    const page = await componentPage.open({
      entry,
      theme: 'light',
      viewport: VIEWPORT,
      fixtureName: 'locked',
    });
    await page.getByRole('button', { name: opener }).click();
    const dialog = page.getByRole('dialog', { name });

    for (const field of ['Native search', 'Find']) {
      const search = dialog.getByRole('searchbox', { name: field });
      await search.fill('words');
      await search.press('Escape');
      // WebKit clears no search input on Escape, in or out of a dialog.
      if (browserName !== 'webkit') await expect(search).toHaveValue('');
      await search.press('Escape');
      await search.press('Escape');
      await page.waitForTimeout(SETTLED_MILLISECONDS);
      await expect(dialog).toBeVisible();
    }

    const select = dialog.getByRole('combobox', { name: 'Choose' });
    // Firefox has no customizable select yet, so it draws its own list, outside the page.
    if (await page.evaluate(() => CSS.supports('appearance', 'base-select'))) {
      await select.click();
      await expect.poll(() => select.evaluate((element) => element.matches(':open'))).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(() => select.evaluate((element) => element.matches(':open'))).toBe(false);
    }
    await select.focus();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(SETTLED_MILLISECONDS);
    await expect(dialog).toBeVisible();
  });
}

/** Keys pressed in a locked dialog's search inputs, where WebKit counts each Escape left to it. */
const PRESSED_AGAIN: readonly (readonly [
  name: string,
  press: (dialog: Locator) => Promise<void>,
])[] = [
  ...['Native search', 'Find'].map(
    (field) =>
      [
        `a letter and Escape, three times, in ${field}`,
        async (dialog: Locator) => {
          const search = dialog.getByRole('searchbox', { name: field });
          const webkit = search.page().context().browser()?.browserType().name() === 'webkit';
          for (let time = 0; time < 3; time += 1) {
            await search.pressSequentially('a');
            await search.press('Escape');
            // WebKit clears no search input; the others clear it every time.
            if (!webkit) await expect(search).toHaveValue('');
          }
        },
      ] as const,
  ),
  ...['State search', 'Timed search'].map(
    (field) =>
      [
        `a letter and Escape, three times, where the page empties ${field}`,
        async (dialog: Locator) => {
          const search = dialog.getByRole('searchbox', { name: field });
          for (let time = 0; time < 3; time += 1) {
            await search.pressSequentially('a');
            // Held as long as a person holds it, so the page has emptied the input by the release.
            await search.press('Escape', { delay: 100 });
          }
        },
      ] as const,
  ),
  [
    'a letter and Escape, three times, where a script empties the input before the release',
    async (dialog) => {
      const search = dialog.getByRole('searchbox', { name: 'Native search' });
      for (let time = 0; time < 3; time += 1) {
        await search.pressSequentially('a');
        await search.page().keyboard.down('Escape');
        await search.evaluate((input: HTMLInputElement) => (input.value = ''));
        await search.page().keyboard.up('Escape');
      }
    },
  ],
  [
    'Escape after each Backspace',
    async (dialog) => {
      const search = dialog.getByRole('searchbox', { name: 'Native search' });
      await search.fill('abc');
      await search.press('Escape');
      for (let time = 0; time < 2; time += 1) {
        await search.press('Backspace');
        await search.press('Escape');
      }
    },
  ],
  [
    'Escape moving between two filled inputs',
    async (dialog) => {
      const fields = ['Native search', 'Find'].map((name) =>
        dialog.getByRole('searchbox', { name }),
      );
      for (const search of fields) await search.fill('words');
      for (const search of [fields[0]!, fields[1]!, fields[0]!]) await search.press('Escape');
    },
  ],
];

for (const [opener, name] of [
  ['Open kept', 'Kept'],
  ['Open busy', 'Busy'],
] as const) {
  for (const [keys, press] of PRESSED_AGAIN) {
    test(`${name} stays open over ${keys}`, async ({ componentPage }) => {
      const page = await componentPage.open({
        entry,
        theme: 'light',
        viewport: VIEWPORT,
        fixtureName: 'locked',
      });
      await page.getByRole('button', { name: opener }).click();
      const dialog = page.getByRole('dialog', { name });
      await press(dialog);
      await page.waitForTimeout(SETTLED_MILLISECONDS);
      await expect(dialog).toBeVisible();
    });
  }
}

test('Escape closes the block type menu first, then the Modal', async ({ componentPage }) => {
  const page = await openSheet(componentPage);
  await sheet(page).getByRole('button', { name: 'Style: Paragraph' }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await surface(page, 'sheet-body').click();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('typed empty lines and list items are not written', async ({ componentPage }) => {
  const page = await openSheet(componentPage);
  await page.keyboard.type('one');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  await expect.poll(() => sheetValue(page)).toBe('one\n\ntwo');
  // A new list item with nothing in it, left at the end.
  await page.keyboard.press('Enter');
  await page.keyboard.type('- item');
  await page.keyboard.press('Enter');
  await expect.poll(() => sheetValue(page)).toBe('one\n\ntwo\n\n* item');
  await page.evaluate(() =>
    (document.getElementById('sheet-form') as HTMLFormElement).requestSubmit(),
  );
  await expect(page.getByTestId('sheet-submitted')).toHaveText(
    JSON.stringify(['one\n\ntwo\n\n* item']),
  );
});

test('an empty line keeps the caret, takes typing and undoes as before', async ({
  componentPage,
}) => {
  const page = await openSheet(componentPage);
  const paragraphs = surface(page, 'sheet-body').locator('p');
  await page.keyboard.type('one');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(SETTLED_MILLISECONDS);
  // The empty lines are still there, with the caret on the last.
  await expect(paragraphs).toHaveCount(3);
  await page.keyboard.type('three');
  await expect(paragraphs).toHaveText(['one', '', 'three']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(paragraphs.first()).toHaveText('one');
  await expect(surface(page, 'sheet-body')).not.toContainText('three');
});

test('a break typed as characters, and one in a block of code, are written', async ({
  componentPage,
}) => {
  const page = await openSheet(componentPage);
  await page.keyboard.type('a <br /> b');
  await expect.poll(() => sheetValue(page)).toMatch(/^a \\?<br \/> b$/);
  await page.keyboard.press('Enter');
  await page.keyboard.type('``` ');
  await page.keyboard.type('<br />');
  await expect.poll(() => sheetValue(page)).toMatch(/\n```\n<br \/>\n```$/);
});

test('onBeforeKeyDown is offered Enter first, and takes it', async ({ componentPage }) => {
  const page = await openSheet(componentPage);
  await page.keyboard.type('save me');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.press('Shift+Enter');
  await expect(page.getByTestId('sheet-submitted')).toHaveText(
    JSON.stringify(['save me', 'save me']),
  );
  await expect(surface(page, 'sheet-body').locator('p')).toHaveCount(1);
});

test('a given name is the button’s name and tooltip, also in the overflow panel', async ({
  componentPage,
}) => {
  const page = await openSheet(componentPage);
  await sheet(page)
    .getByRole('button', { name: /^Heavy/ })
    .hover();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Heavy' })).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: /^Bold/ })).toHaveCount(0);
  await expect(sheet(page).getByRole('button', { name: 'Style: Paragraph' })).toBeVisible();
  // The link panel's own heading keeps its words.
  await sheet(page)
    .getByRole('button', { name: /^Add link/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Insert Link' })).toBeVisible();

  const narrow = await openSheet(componentPage, 320);
  await sheet(narrow).getByRole('button', { name: 'More formatting' }).click();
  const panel = narrow.getByRole('group', { name: 'Additional formatting' });
  await expect(panel.getByRole('button', { name: /^Bulleted/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Bullet List/ })).toHaveCount(0);
});
