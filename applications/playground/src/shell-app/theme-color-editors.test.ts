/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

import { buildThemeSources, evaluateThemeProperties } from '@lostgradient/cinder/tokens/runtime';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cinderThemeBase } from './theme-builder-base.ts';
import {
  catalogueRowByPath,
  catalogueRows,
  filtersFromSearch,
  rowsForView,
} from './theme-builder-catalogue.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import {
  alphaStepsOf,
  colorFromPicker,
  colorsByMode,
  effectiveBackground,
  pickerBinding,
} from './theme-color-editing.ts';
import ColorTokenEditor from './theme-color-editor.svelte';
import {
  authoredOklch,
  authoredText,
  convertTo,
  gamutInfo,
  parseColorText,
  readDtcgColor,
  withChannel,
  type DtcgColor,
} from './theme-color-model.ts';
import ThemeColorSummary from './theme-color-summary.svelte';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import { createEnvelope } from './theme-envelope.ts';
import { dependentsOf } from './theme-token-dependents.ts';
import { overrideValue } from './theme-token-edit.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

beforeEach(() => {
  target = document.createElement('div');
  document.body.append(target);
});

afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  target.remove();
});

// Dependents trace the whole theme, so the index is built once at module scope.
const summaryEnvelope = createEnvelope('summary', 'Summary', cinderThemeBase());
const summaryRow = catalogueRowByPath('accent.solid')!;
const accentDependents = dependentsOf(summaryEnvelope, 'light/default', 'accent.solid');

// A Display P3 or out-of-sRGB source reaches CSS in the space it is authored in.
const wideEvaluation = (() => {
  const envelope = createEnvelope('wide', 'Wide', cinderThemeBase());
  const sources = buildThemeSources(
    {
      ...envelope,
      overrides: {
        ...envelope.overrides,
        light: {
          accent: {
            solid: {
              $root: {
                $type: 'color',
                $value: { colorSpace: 'display-p3', components: [0.2, 0.3, 0.9] },
              },
            },
            text: {
              $root: {
                $type: 'color',
                $value: { colorSpace: 'oklch', components: [0.6, 0.35, 150] },
              },
            },
          },
        },
      },
    },
    1,
  );
  return evaluateThemeProperties(sources, { contexts: ['light/default'] });
})();

const settle = async () => {
  // load-proof: the editors flush through Svelte and the in-memory evaluator, so the update settles inside the microtask queue
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
  await tick();
};

/** Poll a condition the app settles asynchronously; the 5 s test budget bounds the wait. */
async function until(done: () => boolean): Promise<void> {
  await waitUntil(done, { message: 'until' });
}

/** Mount a token's editor; `advanced` opens its Advanced section, closed by default. */
async function open(
  path: string,
  {
    advanced = false,
    themeEvaluator = evaluator,
  }: { advanced?: boolean; themeEvaluator?: ThemeEvaluator } = {},
) {
  const workbench = new ThemeWorkbenchState();
  workbench.advancedOpen = advanced;
  const controller = new ThemeBuilderController({
    workbench,
    evaluator: themeEvaluator,
    persistence: null,
  });
  await controller.start();
  const row = catalogueRowByPath(path);
  if (row === undefined) throw new Error(`no row ${path}`);
  const props = { controller, workbench, row };
  mounted = mount(ColorTokenEditor, { target, props });
  await settle();
  return { controller, workbench, row };
}

const byId = <T extends HTMLElement>(id: string) => target.querySelector<T>(`[id="${id}"]`);
const button = (label: string) =>
  // A button, or the `summary` of a disclosure.
  [...target.querySelectorAll<HTMLButtonElement>('button, summary')].find(
    (node) => node.textContent?.trim() === label,
  );
const text = (testId: string) =>
  target.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();

async function type(id: string, value: string): Promise<void> {
  const input = byId<HTMLInputElement>(id);
  if (input === null) throw new Error(`no field ${id}`);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

/** The Apply inside the revision-bound impact list, not the editor's own Apply. */
const impactApply = () =>
  [...target.querySelectorAll('[data-testid="impact-list"] button')].find((candidate) =>
    /^Apply( to \d+ tokens?)?$/.test(candidate.textContent?.trim() ?? ''),
  ) as HTMLButtonElement | undefined;

async function applyImpact(): Promise<void> {
  impactApply()!.click();
  await settle();
}

async function press(label: string): Promise<void> {
  const node = button(label);
  if (node === undefined) throw new Error(`no ${label} button`);
  node.click();
  await settle();
}

const ACCENT = 'theme-builder-color-accent-solid';

async function choose(id: string, value: string): Promise<void> {
  const select = byId<HTMLSelectElement>(id);
  if (select === null) throw new Error(`no select ${id}`);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

const lightOverride = (controller: ThemeBuilderController, path: string) =>
  overrideValue(controller.draft!.envelope, 'light', path);

describe('the color editor', () => {
  test('shows rendered color, authored space, alpha, gamut, background, and both modes', async () => {
    await open('accent.solid', { advanced: true });
    expect(text('color-space')).toBe('OKLCH');
    expect(text('color-alpha')).toBe('1');
    expect(text('color-gamut')).toBe('Inside sRGB and Display P3');
    expect(text('color-authored-text')).toBe('oklch(0.52 0.24 272)');
    expect(text('color-background')).toContain('surface.base');
    expect(text('compare-light')).toContain('oklch(0.52 0.24 272)');
    expect(text('compare-dark')).toContain('oklch(0.72 0.14 270)');
    const labels = [...target.querySelectorAll('dt')].map((node) => node.textContent);
    expect(labels).toContain('Cinder’s value');
    expect(labels).toContain('Your value');
    expect(
      target.querySelector('[role="img"][aria-label^="Rendered color of accent.solid"]'),
    ).not.toBeNull();
  });

  test("a family's main color sets its whole palette in light and dark mode as one step", async () => {
    const { controller } = await open('accent.solid');
    expect(byId<HTMLSelectElement>(`${ACCENT}-scope`)!.value).toBe('palette');
    expect(text('palette-suggestion')).toContain('light and dark mode');
    await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
    await press('Apply');
    await until(() => controller.history!.entries.length === 1);
    const typed = { colorSpace: 'oklch', components: [0.6, 0.1, 250] };
    expect(lightOverride(controller, 'accent.solid')).toEqual(typed);
    expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toEqual(typed);
    // The colors drawn from it move with it, so text on the new color stays readable.
    expect(lightOverride(controller, 'accent.text')).not.toBeUndefined();
    expect(controller.draft!.inputBuffer).toEqual({});
    await controller.undo();
    expect(controller.draft!.envelope.overrides.light).toEqual({});
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
  });

  test('a hex typed as the main color stays the hex in both modes', async () => {
    const { controller } = await open('accent.solid');
    await type(`${ACCENT}-text`, '#e11d48');
    await press('Apply');
    await until(() => controller.history!.entries.length === 1);
    for (const mode of ['light', 'dark'] as const) {
      expect(overrideValue(controller.draft!.envelope, mode, 'accent.solid')).toMatchObject({
        colorSpace: 'srgb',
        hex: '#e11d48',
      });
    }
    expect(byId<HTMLInputElement>(`${ACCENT}-text`)!.value).toBe('#e11d48');
  });

  test('a palette drawn while the theme changed underneath it is dropped, not committed', async () => {
    const { controller } = await open('accent.solid');
    await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
    button('Apply')!.click();
    // Another change lands while the palette is still being fitted to the checks.
    await controller.commit({
      kind: 'edit',
      label: 'other',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.text',
        node: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.3, 0.1, 30] } },
      },
    });
    await until(() => text('palette-drawing') === undefined);
    expect(controller.history!.entries).toHaveLength(1);
    expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toBeUndefined();
  });

  // Typing on or discarding changed only the typed text, not the revision, so a fit still running
  // committed the color the person had moved past.
  test('a palette still being fitted when the person types on is dropped, and the new text stays', async () => {
    const { controller } = await open('accent.solid');
    await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
    button('Apply')!.click();
    await type(`${ACCENT}-text`, 'oklch(0.5 0.2 30)');
    await until(() => text('palette-drawing') === undefined);
    expect(controller.history!.entries).toHaveLength(0);
    expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toBeUndefined();
    expect(byId<HTMLInputElement>(`${ACCENT}-text`)!.value).toBe('oklch(0.5 0.2 30)');
  });

  test('a newer palette can be applied while the previous fit is still evaluating', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold = false;
    let waiting = false;
    const delayed: ThemeEvaluator = {
      async evaluate(...arguments_) {
        if (hold && !waiting) {
          waiting = true;
          await blocked;
        }
        return evaluator.evaluate(...arguments_);
      },
    };
    const { controller } = await open('accent.solid', { themeEvaluator: delayed });
    try {
      await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
      hold = true;
      button('Apply')!.click();
      await until(() => waiting);
      await type(`${ACCENT}-text`, 'oklch(0.5 0.2 30)');
      expect(button('Apply')!.disabled).toBe(false);
      button('Apply')!.click();
      release();
      await until(() => controller.history!.entries.length === 1);
      const typed = { colorSpace: 'oklch', components: [0.5, 0.2, 30] };
      expect(lightOverride(controller, 'accent.solid')).toEqual(typed);
      expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toEqual(typed);
    } finally {
      release();
    }
  });

  // The fit measured a translucent main color as opaque and then kept it translucent: a
  // see-through primary fill under its label, past the checks it was fitted to.
  test('a translucent main color is refused for the whole palette, with the reason', async () => {
    const { controller } = await open('accent.solid');
    await type(`${ACCENT}-text`, 'oklch(0.52 0.24 272 / 0)');
    await press('Apply');
    await until(() => text('palette-drawing') === undefined);
    expect(controller.history!.entries).toHaveLength(0);
    expect(target.textContent).toContain('A whole palette is drawn from an opaque color');
  });

  test('Adjust each color in the palette opens the palette panel', async () => {
    const { workbench } = await open('accent.solid');
    await press('Adjust each color in the palette');
    expect(workbench.paletteOpen).toBe(true);
  });

  test('a reset in one color mode leaves the other mode alone', async () => {
    const { controller } = await open('accent.solid');
    await choose(`${ACCENT}-scope`, 'color-mode');
    expect(text('palette-suggestion')).toContain('Only accent.solid changes.');
    for (const scope of ['light', 'dark'] as const) {
      await controller.commit({
        kind: 'edit',
        label: scope,
        edit: {
          kind: 'set-override',
          scope,
          path: 'accent.solid.$root',
          node: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.4, 0.1, 30] } },
        },
      });
    }
    await settle();
    await press('Reset');
    expect(lightOverride(controller, 'accent.solid')).toBeUndefined();
    expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toEqual({
      colorSpace: 'oklch',
      components: [0.4, 0.1, 30],
    });
  });

  test('Reset drops what was typed and keeps the saved value; typing the saved value back is no draft', async () => {
    const { controller } = await open('accent.solid');
    expect(button('Reset')!.disabled).toBe(true);
    await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
    expect(Object.keys(controller.draft!.inputBuffer)).toHaveLength(1);
    await press('Reset');
    expect(controller.draft!.inputBuffer).toEqual({});
    expect(byId<HTMLInputElement>(`${ACCENT}-text`)!.value).toBe('oklch(0.52 0.24 272)');
    expect(controller.history!.entries).toHaveLength(0);

    await type(`${ACCENT}-text`, 'oklch(0.6 0.1 250)');
    await type(`${ACCENT}-text`, 'oklch(0.52 0.24 272)');
    expect(controller.draft!.inputBuffer).toEqual({});
    expect(button('Reset')!.disabled).toBe(true);
  });

  // UX audit B4, B5: the value and the picker lead; the color space, its channels and what
  // the color reaches wait under Advanced, closed until asked for.
  test('the value and the picker lead, and Advanced holds the color space and channels', async () => {
    await open('accent.solid');
    const order = [
      ...target.querySelectorAll(
        '[data-testid="color-picker-region"], input[id$="-text"], [data-testid="draft-value"]',
      ),
    ].map((element) => element.getAttribute('data-testid') ?? 'value field');
    expect(order).toEqual(['value field', 'color-picker-region', 'draft-value']);
    expect(target.querySelector('select[id$="-space"]')).toBeNull();
    expect(target.querySelector('[data-testid="color-advanced"]')).toBeNull();
    await press('Advanced');
    expect(target.querySelector('select[id$="-space"]')).not.toBeNull();
  });

  test("a color that is not a family's main color has no palette lead and a primary Apply", async () => {
    await open('accent.text');
    expect(target.querySelector('[data-testid="palette-suggestion"]') === null).toBe(true);
    expect(button('Apply')!.getAttribute('data-variant') ?? button('Apply')!.className).toContain(
      'primary',
    );
  });

  test('the text field, the channel fields, and Apply edit one authored value', async () => {
    const { controller } = await open('accent.solid', { advanced: true });
    const id = 'theme-builder-color-accent-solid';
    await choose(`${id}-scope`, 'color-mode');
    await type(`${id}-l-input`, '0.55');
    expect(byId<HTMLInputElement>(`${id}-text`)!.value).toBe('oklch(0.55 0.24 272)');
    await type(`${id}-alpha-input`, '0.5');
    expect(byId<HTMLInputElement>(`${id}-text`)!.value).toBe('oklch(0.55 0.24 272 / 0.5)');
    await type(`${id}-text`, 'oklch(0.6 0.1 250)');
    expect(byId<HTMLInputElement>(`${id}-l-input`)!.value).toBe('0.6');
    expect(byId<HTMLInputElement>(`${id}-c-input`)!.value).toBe('0.1');
    await press('Apply');
    expect(controller.history!.entries).toHaveLength(1);
    expect(lightOverride(controller, 'accent.solid')).toEqual({
      colorSpace: 'oklch',
      components: [0.6, 0.1, 250],
    });
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    expect(controller.draft!.inputBuffer).toEqual({});
  });

  test('invalid text stays visible with an error and never commits', async () => {
    const { controller } = await open('accent.solid');
    const id = 'theme-builder-color-accent-solid-text';
    await type(id, 'oklch(0.6');
    const field = byId<HTMLInputElement>(id)!;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.value).toBe('oklch(0.6');
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    expect(controller.history!.entries).toHaveLength(0);
  });

  test('light and dark are edited independently and compared without touching the other mode', async () => {
    const { controller, workbench } = await open('accent.solid', { advanced: true });
    await choose(`${ACCENT}-scope`, 'color-mode');
    await type('theme-builder-color-accent-solid-text', 'oklch(0.6 0.1 250)');
    await press('Apply');
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
    expect(controller.draft!.envelope.overrides.shared).toEqual({});
    expect(text('compare-light')).toContain('oklch(0.6 0.1 250)');
    expect(text('compare-dark')).toContain('oklch(0.72 0.14 270)');

    workbench.setContext({ colorMode: 'dark', motion: 'default' });
    await until(() => workbench.context.colorMode === 'dark');
    expect(text('color-authored-text')).toBe('oklch(0.72 0.14 270)');
    await type('theme-builder-color-accent-solid-text', 'oklch(0.8 0.1 200)');
    await press('Apply');
    expect(overrideValue(controller.draft!.envelope, 'dark', 'accent.solid')).toEqual({
      colorSpace: 'oklch',
      components: [0.8, 0.1, 200],
    });
    expect(lightOverride(controller, 'accent.solid')).toEqual({
      colorSpace: 'oklch',
      components: [0.6, 0.1, 250],
    });
    expect(controller.history!.entries).toHaveLength(2);
  });

  test('a Display P3 source is shown as P3 and left alone by the picker', async () => {
    const { controller } = await open('accent.solid', { advanced: true });
    const p3 = { colorSpace: 'display-p3', components: [0.2, 0.3, 0.9] };
    await controller.commit({
      kind: 'edit',
      label: 'p3',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.solid.$root',
        node: { $type: 'color', $value: p3 },
      },
    });
    await settle();
    expect(text('color-space')).toBe('Display P3');
    expect(text('color-authored-text')).toBe('color(display-p3 0.2 0.3 0.9)');
    expect(text('picker-preview-note')).toContain('authored in display-p3');
    expect(text('picker-preview-note')).toContain('leaves the source unchanged');
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    expect(lightOverride(controller, 'accent.solid')).toEqual(p3);
    expect(controller.history!.entries).toHaveLength(1);
  });

  test('an out-of-sRGB source is reported, not clamped', async () => {
    const { controller } = await open('accent.solid', { advanced: true });
    const wide = { colorSpace: 'oklch', components: [0.6, 0.35, 150] };
    await controller.commit({
      kind: 'edit',
      label: 'wide',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.solid.$root',
        node: { $type: 'color', $value: wide },
      },
    });
    await settle();
    expect(text('color-gamut')).toContain('Outside sRGB');
    expect(text('picker-preview-note')).toContain('outside sRGB');
    expect(lightOverride(controller, 'accent.solid')).toEqual(wide);
  });

  test('an alias stays linked until it is explicitly detached, and undo restores the link', async () => {
    const { controller } = await open('status.neutral.text');
    // The same target in both modes is named once.
    expect(text('alias-note')).toContain('linked to text.default.');
    expect(byId('theme-builder-color-status-neutral-text-text')).toBeNull();
    await press('Unlink');
    // Unlinking proposes first: the impact list is shown and nothing has changed.
    expect(target.querySelector('[data-testid="impact-list"]')).not.toBeNull();
    expect(controller.history!.entries).toHaveLength(0);
    await applyImpact();
    expect(controller.history!.entries).toHaveLength(1);
    expect(byId('theme-builder-color-status-neutral-text-text')).not.toBeNull();
    expect(readDtcgColor(lightOverride(controller, 'status.neutral.text'))).not.toBeNull();
    await controller.undo();
    expect(lightOverride(controller, 'status.neutral.text')).toBeUndefined();
  });

  test('a stale detach proposal cannot be applied', async () => {
    const { controller } = await open('status.neutral.text');
    await press('Unlink');
    expect(impactApply()!.disabled).toBe(false);
    await controller.commit({
      kind: 'edit',
      label: 'Elsewhere',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.solid',
        node: { $type: 'color', $value: { colorSpace: 'srgb', components: [1, 0, 0] } },
      },
    });
    await settle();
    expect(target.querySelector('[data-testid="impact-stale"]')).not.toBeNull();
    expect(impactApply()!.disabled).toBe(true);
  });

  // The stored value of a calculated token is Cinder's own, so its swatch stayed blue after the
  // brand color changed.
  test('a calculated color is shown as it is calculated now, not as Cinder shipped it', async () => {
    const mixed =
      'color-mix(in oklch, var(--cinder-accent-solid), var(--cinder-surface) 50%)' as const;
    const themeEvaluator: ThemeEvaluator = {
      async evaluate(source, revision, context) {
        return {
          revision,
          context,
          ok: true,
          properties: [
            {
              name: '--cinder-accent-solid',
              value: source.overrides.light['accent'] === undefined ? '#0000ff' : '#ff0000',
            },
            { name: '--cinder-surface', value: '#ffffff' },
            { name: '--cinder-accent-background', value: mixed },
          ],
        };
      },
    };
    const { controller } = await open('accent.background', { advanced: true, themeEvaluator });
    const before = text('color-authored-text');
    await controller.commit({
      kind: 'edit',
      label: 'brand',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.solid.$root',
        node: { $type: 'color', $value: { colorSpace: 'srgb', components: [1, 0, 0] } },
      },
    });
    await settle();
    expect(text('color-authored-text')).not.toBe(before);
    // Its stored light and dark values are Cinder's too, so they are not offered as a comparison.
    expect(target.querySelector('[data-testid="compare-light"]')).toBeNull();
    // The same goes for the surface a color is judged on.
    const surface = effectiveBackground(
      catalogueRowByPath('accent.border')!,
      controller.draft!.envelope,
      { colorMode: 'light', motion: 'default' },
      controller.draftValues,
    );
    expect(surface?.path).toBe('accent.background');
    expect(authoredOklch(surface!.color).h).toBeCloseTo(29.2, 0);
  });

  test('a recipe color is replaced by a literal only on request', async () => {
    await open('surface.hover');
    expect(text('recipe-note')).toContain('A CSS formula calculates this color');
    expect(button('Unlink')).toBeDefined();
  });

  test('a CSS-only color falls back to the plain CSS editor', async () => {
    const cssOnly = catalogueRows.find((row) => row.type === 'color' && row.edit === 'css-only');
    expect(cssOnly).toBeDefined();
    await open(cssOnly!.path);
    expect(target.querySelector('[data-testid="generic-token-editor"]')).not.toBeNull();
  });
});

describe('wide-gamut sources', () => {
  test('the runtime projects a Display P3 and an out-of-sRGB source unconverted and unclamped', () => {
    expect(wideEvaluation.ok).toBe(true);
    const properties = wideEvaluation.ok ? wideEvaluation.properties['light/default']! : {};
    expect(properties['--cinder-accent-solid']).toBe('color(display-p3 0.2 0.3 0.9)');
    expect(properties['--cinder-accent-text']).toBe('oklch(60% 0.35 150)');
  });
});

describe('dependent roles', () => {
  test('come from the runtime provenance for the active context', () => {
    expect(accentDependents.ok).toBe(true);
    const paths = accentDependents.ok ? accentDependents.paths : [];
    expect(paths).toContain('accent.solid.hover');
    expect(paths).toContain('accent.border');
    expect(paths).toContain('ring.color');
    expect(dependentsOf(summaryEnvelope, 'dark/default', 'accent.solid').ok).toBe(true);
  });

  test('the summary lists them, and following one selects it', async () => {
    const followed: string[] = [];
    const color = readDtcgColor({ colorSpace: 'oklch', components: [0.5, 0.22, 270] })!;
    mounted = mount(ThemeColorSummary, {
      target,
      props: {
        row: summaryRow,
        envelope: summaryEnvelope,
        context: { colorMode: 'light', motion: 'default' },
        color,
        values: new Map(),
        linked: false,
        onFollow: (path: string) => followed.push(path),
      },
    });
    flushSync();
    await press('Colors that follow this one');
    await until(() => target.querySelector('[data-testid="color-dependents"] button') !== null);
    const links = [
      ...target.querySelectorAll<HTMLButtonElement>('[data-testid="color-dependents"] button'),
    ];
    expect(links.map((link) => link.textContent)).toContain('accent.solid.hover');
    links.find((link) => link.textContent === 'accent.border')!.click();
    expect(followed).toEqual(['accent.border']);
  });
});

describe('the border-ink editor previews every tier it drives', () => {
  // The skeleton fill is a 16% step of the same ink (light sweep L#2), so the ink editor
  // previews it with the border tiers.
  test('alphaStepsOf finds every step of the border ink, lightest first', () => {
    // The light tiers Cinder ships since light mode stopped reading faded (owner, 2026-11-19).
    // The Modal edge is a step of the ink in dark only (COR-2985).
    expect(alphaStepsOf(summaryEnvelope, 'border.ink')).toEqual([
      { path: 'modal.edge', alpha: 0.05 },
      { path: 'border.muted', alpha: 0.09 },
      { path: 'border', alpha: 0.16 },
      { path: 'skeleton.background', alpha: 0.16 },
      { path: 'border.strong', alpha: 0.24 },
      // The disabled control edge rose from 16% to 28% (Loupe audit round three, 2026-12-16).
      { path: 'control.border.disabled', alpha: 0.28 },
      { path: 'border.control.quiet', alpha: 0.48 },
      { path: 'border.control', alpha: 0.5 },
      { path: 'border.control.hover', alpha: 0.6 },
      { path: 'border.contrast', alpha: 0.66 },
      { path: 'border.contrast.hover', alpha: 0.76 },
    ]);
    // Not border-specific: any alpha step over the edited color is previewed.
    // The soft accent fills are steps of the solid accent too (Loupe audit round two, 2026-12-16).
    expect(alphaStepsOf(summaryEnvelope, 'accent.solid')).toEqual([
      { path: 'accent.soft.background', alpha: 0.16 },
      { path: 'accent.soft.background.hover', alpha: 0.2 },
      { path: 'accent.soft.background.active', alpha: 0.26 },
      { path: 'accent.border', alpha: 0.4 },
    ]);
    expect(alphaStepsOf(summaryEnvelope, 'surface.raised')).toEqual([]);
  });

  test("each step is drawn over its own role's backdrop", () => {
    mounted = mount(ThemeColorSummary, {
      target,
      props: {
        row: catalogueRowByPath('accent.solid')!,
        envelope: summaryEnvelope,
        context: { colorMode: 'light', motion: 'default' },
        color: readDtcgColor({ colorSpace: 'oklch', components: [0.5, 0.22, 270] })!,
        values: new Map(),
        linked: false,
        onFollow: () => {},
      },
    });
    flushSync();
    const sample = target.querySelector('[data-testid="alpha-step-accent.border"] .steps__sample');
    expect(sample?.getAttribute('aria-label')).toBe('accent.border over accent.background');
  });

  test('the summary draws each tier from the color being edited', async () => {
    const inkRow = catalogueRowByPath('border.ink')!;
    const render = (components: number[]) => {
      if (mounted !== null) void unmount(mounted);
      mounted = mount(ThemeColorSummary, {
        target,
        props: {
          row: inkRow,
          envelope: summaryEnvelope,
          context: { colorMode: 'light', motion: 'default' },
          color: readDtcgColor({ colorSpace: 'oklch', components })!,
          values: new Map(),
          linked: false,
          onFollow: () => {},
        },
      });
      flushSync();
      return [...target.querySelectorAll('li[data-testid^="alpha-step-"]')].map((item) => ({
        path: item.querySelector('button')?.textContent,
        edge: item.querySelector<HTMLElement>('.steps__edge')?.dataset['composited'],
        ratio: Number.parseFloat(
          item.querySelector('[data-testid="alpha-step-ratio"]')?.textContent ?? 'NaN',
        ),
      }));
    };
    const shipped = render([0.2, 0.02, 255]);
    expect(shipped.map((step) => step.path)).toEqual([
      'modal.edge',
      'border.muted',
      'border',
      'skeleton.background',
      'border.strong',
      'control.border.disabled',
      'border.control.quiet',
      'border.control',
      'border.control.hover',
      'border.contrast',
      'border.contrast.hover',
    ]);
    // The ladder reads heavier at every step, and a control's edge and the contrast tiers clear
    // 3:1 (owner, 2026-11-19: light mode read faded).
    const ratios = shipped.map((step) => step.ratio);
    expect(ratios).toEqual(ratios.toSorted((left, right) => left - right));
    expect(ratios.map((ratio) => ratio >= 3)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    // A different ink retints every tier at once.
    const retinted = render([0.5, 0.2, 30]);
    expect(retinted.map((step) => step.edge)).not.toEqual(shipped.map((step) => step.edge));
  });
});

describe('the color model keeps the source', () => {
  const oklch = (l: number, c: number, h: number): DtcgColor => ({
    colorSpace: 'oklch',
    components: [l, c, h],
  });

  test('the picker edits an in-gamut sRGB or OKLCH color directly and previews everything else', () => {
    expect(pickerBinding(oklch(0.6, 0.1, 250))).toMatchObject({
      direct: true,
      writeSpace: 'oklch',
    });
    expect(pickerBinding({ colorSpace: 'srgb', components: [0.2, 0.4, 0.6] })).toMatchObject({
      direct: true,
      writeSpace: 'srgb',
    });
    expect(pickerBinding({ colorSpace: 'display-p3', components: [0.2, 0.4, 0.6] }).direct).toBe(
      false,
    );
    expect(pickerBinding(oklch(0.6, 0.35, 150)).direct).toBe(false);
  });

  test('the picker and the numeric controls reach the same authored value', () => {
    const start = oklch(0.6, 0.1, 250);
    const binding = pickerBinding(start);
    const viaPicker = colorFromPicker(binding.value, 'oklch')!;
    expect(viaPicker.colorSpace).toBe('oklch');
    for (const [index, part] of viaPicker.components.entries()) {
      expect(Number(part)).toBeCloseTo(Number(start.components[index]), 2);
    }
    const viaChannel = withChannel(start, 0, 0.6);
    const viaText = parseColorText('oklch(0.6 0.1 250)');
    expect(viaText.ok && viaText.color).toEqual(viaChannel);
    const picked = colorFromPicker('oklch(60% 0.1 250)', 'oklch');
    expect(picked).toEqual(viaChannel);
  });

  // Rounding pushed vivid colors just outside sRGB, and the picker gave way to channel fields.
  test.each(['oklch', 'srgb'] as const)(
    'every color the picker can show is one it can hold, written as %s',
    (space) => {
      const lost: string[] = [];
      for (let hue = 0; hue < 360; hue += 1) {
        for (const [saturation, lightness] of [
          [100, 50],
          [100, 25],
          [100, 75],
          [50, 50],
          [0, 100],
          [0, 0],
        ]) {
          const shown = parseColorText(`hsl(${hue} ${saturation}% ${lightness}%)`);
          if (!shown.ok) throw new Error(shown.message);
          const written = colorFromPicker(pickerBinding(shown.color).value, space)!;
          const read = parseColorText(authoredText(written));
          if (!read.ok || !pickerBinding(read.color).direct) lost.push(authoredText(written));
        }
      }
      expect(lost).toEqual([]);
    },
  );

  test('an sRGB source stays sRGB through the picker and alpha is kept', () => {
    const picked = colorFromPicker('oklch(0.6 0.15 250 / 0.4)', 'srgb')!;
    expect(picked.colorSpace).toBe('srgb');
    expect(picked.alpha).toBe(0.4);
    expect(picked.components.every((part) => typeof part === 'number')).toBe(true);
  });

  test('a conversion is explicit and the source is never rewritten', () => {
    const p3: DtcgColor = { colorSpace: 'display-p3', components: [1, 0, 0] };
    expect(gamutInfo(p3)).toEqual({ srgb: false, displayP3: true });
    const asOklch = convertTo(p3, 'oklch')!;
    expect(asOklch.colorSpace).toBe('oklch');
    expect(p3).toEqual({ colorSpace: 'display-p3', components: [1, 0, 0] });
    expect(authoredOklch(p3).c).toBeGreaterThan(0.29);
  });

  test('light and dark are read independently and the background follows the pairing', async () => {
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
    await controller.start();
    const envelope = controller.draft!.envelope;
    const modes = colorsByMode(envelope, 'text.default');
    expect(modes.light?.components[0]).toBe(0.17);
    expect(modes.dark?.components[0]).toBe(0.95);
    const row = catalogueRowByPath('text.default')!;
    const background = effectiveBackground(row, envelope, workbench.context);
    expect(background?.path).toBe('surface.base');
  });
});

describe('the color-filtered catalogue', () => {
  test('?filter=color lists every color token across all groups', () => {
    const filters = filtersFromSearch('?filter=color');
    expect(filters.color).toBe(true);
    const rows = rowsForView('foundations', filters);
    expect(rows.length).toBe(catalogueRows.filter((row) => row.type === 'color').length);
    expect(rows.every((row) => row.type === 'color')).toBe(true);
    expect(new Set(rows.map((row) => row.group)).size).toBeGreaterThan(1);
    expect(filtersFromSearch('?filter=other').color).toBe(false);
    expect(filtersFromSearch('').color).toBe(false);
  });
});
