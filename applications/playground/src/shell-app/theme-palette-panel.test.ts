/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { buildThemeSources, evaluateThemeProperties } from '@lostgradient/cinder/tokens/runtime';
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

import { cinderThemeBase } from './theme-builder-base.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import { createEnvelope } from './theme-envelope.ts';
import ThemePalettePanel from './theme-palette-panel.svelte';
import {
  anchoredFamily,
  applyPaletteState,
  buildPaletteProposal,
  PALETTE_FAMILY_OPTIONS,
} from './theme-palette-proposal.ts';
import { sourcePathOf } from './theme-token-edit.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

// Every family's proposal, applied to both modes, must be a theme the real runtime accepts.
const applied = PALETTE_FAMILY_OPTIONS.map((option) => {
  const envelope = createEnvelope('t', 'T', cinderThemeBase());
  const result = buildPaletteProposal({
    seed: 'oklch(0.62 0.19 260)',
    family: option.id,
    gamut: 'srgb',
    envelope,
    locked: new Set(),
  });
  if (!result.ok) throw new Error(result.message);
  const state = applyPaletteState(envelope, result.proposal, {
    modes: new Set(['light', 'dark']),
    includeOverrides: new Set(),
  });
  const sources = buildThemeSources({ ...envelope, overrides: state.overrides }, 1);
  return { family: option.id, evaluation: evaluateThemeProperties(sources) };
});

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

const settle = async () => {
  // load-proof: the editors flush through Svelte and the in-memory evaluator, so the update settles inside the microtask queue
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
  await tick();
};

async function open(
  start: ThemeWorkbenchState['paletteStart'] = null,
  selected: string | null = null,
) {
  const workbench = new ThemeWorkbenchState();
  if (selected !== null) workbench.selectedTokenPath = selected;
  if (start !== null) workbench.openPalette(start);
  const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
  await controller.start();
  let closed = 0;
  mounted = mount(ThemePalettePanel, {
    target,
    props: { controller, workbench, onClose: () => (closed += 1) },
  });
  await settle();
  return { controller, workbench, closed: () => closed };
}

async function type(id: string, value: string): Promise<void> {
  const input = target.querySelector<HTMLInputElement>(`[id="${id}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

/** Wait for the contrast fit, which previews and applies nothing until it is done. */
async function fitted(): Promise<void> {
  await waitUntil(
    () => target.querySelector('[data-testid="palette-fit"][data-state="fitted"]') !== null,
    { message: 'the palette to be fitted to the contrast checks' },
  );
  await settle();
}

/** Type a seed and wait for its fitted proposal. */
async function seedWith(value: string): Promise<void> {
  await type('palette-seed', value);
  await fitted();
}

/** Open Review each color, where every color of the proposal is listed with its controls. */
async function review(): Promise<void> {
  if (target.querySelector('[data-testid="palette-roles-light"]') !== null) return;
  await press('Review each color');
}

async function toggle(id: string): Promise<void> {
  target.querySelector<HTMLInputElement>(`[id="${id}"]`)!.click();
  await settle();
}

/** A button, or the `summary` of a disclosure, by its words. */
const button = (label: string) =>
  [...target.querySelectorAll<HTMLButtonElement>('button, summary')].find(
    (node) => node.textContent?.trim() === label,
  );
async function press(label: string): Promise<void> {
  button(label)!.click();
  await settle();
}
const proposed = (mode: 'light' | 'dark') =>
  [
    ...target.querySelectorAll(
      `[data-testid="palette-roles-${mode}"] [data-testid="palette-proposed"]`,
    ),
  ].map((node) => node.textContent);

describe('every family applies cleanly', () => {
  test.each(applied)('the $family proposal is a theme the runtime accepts', ({ evaluation }) => {
    expect(evaluation.ok).toBe(true);
  });
});

describe('the Create palette panel', () => {
  test("opened from a family's main color, it starts from that family and the typed color", async () => {
    await open({ family: 'success', seed: '#0ea5e9' });
    expect(target.querySelector<HTMLInputElement>('[id="palette-seed"]')!.value).toBe('#0ea5e9');
    await review();
    expect(target.querySelector('[data-testid="palette-roles-light"]')).not.toBeNull();
    expect(target.textContent).toContain('success.solid');
  });

  test('only a family main color anchors a family', () => {
    expect(anchoredFamily('accent.solid')).toBe('accent');
    expect(anchoredFamily('accent.text')).toBeUndefined();
    expect(anchoredFamily('space.0')).toBeUndefined();
  });

  test('opens on the selected family and the color it has now, so there is somewhere to start', async () => {
    await open(null, 'status.success.text');
    expect(target.querySelector<HTMLSelectElement>('[id="palette-family"]')!.value).toBe('success');
    const seed = target.querySelector<HTMLInputElement>('[id="palette-seed"]')!;
    expect(seed.value).toMatch(/^(#|oklch\()/);
    expect(target.querySelector('[data-testid="palette-picker"]')).not.toBeNull();
    // Another family, before anything is typed, starts from that family's color instead.
    const before = seed.value;
    const family = target.querySelector<HTMLSelectElement>('[id="palette-family"]')!;
    family.value = 'danger';
    family.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(seed.value).not.toBe(before);
    // Once typed, the seed stays when the family changes.
    await type('palette-seed', '#0ea5e9');
    family.value = 'accent';
    family.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(seed.value).toBe('#0ea5e9');
  });

  test('a commit landing while the seed field has focus does not rewrite it under the person', async () => {
    const { controller } = await open();
    const seed = target.querySelector<HTMLInputElement>('[id="palette-seed"]')!;
    const before = seed.value;
    seed.focus();
    await settle();

    // An edit made just before the panel opened lands now, between selecting and typing.
    const outcome = await controller.commit({
      kind: 'edit',
      label: 'Edit accent',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: sourcePathOf(controller.draft!.envelope, 'accent.solid'),
        node: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.6, 0.1, 250] } },
      },
    });
    expect(outcome.ok).toBe(true);
    await settle();
    expect(seed.value).toBe(before);

    // Left untyped, it goes back to following the family's color.
    seed.blur();
    await settle();
    expect(seed.value).not.toBe(before);
  });

  test('Apply comes before the per-color list, which is folded away', async () => {
    await open();
    await fitted();
    const order = [...target.querySelectorAll('button, summary')].map((node) =>
      node.textContent?.trim(),
    );
    expect(order.indexOf('Apply palette')).toBeLessThan(order.indexOf('Review each color'));
    expect(target.querySelector('[data-testid="palette-roles-light"]')).toBeNull();
    expect(button('Preview Application')).toBeUndefined();
  });

  test('shows nothing without a seed, then both modes separately, labeled OKLCH', async () => {
    await open();
    await type('palette-seed', '');
    expect(button('Review each color')).toBeUndefined();
    await type('palette-seed', '#0ea5e9');
    await review();
    expect(proposed('light')).toEqual([
      'oklch(0.68469 0.14787 237.322)',
      'oklch(0.61469 0.13419 237.322)',
    ]);
    expect(proposed('dark')).toHaveLength(2);
    expect(target.textContent).toContain('Original (oklch)');
    expect(target.textContent).toContain('Proposed (OKLCH)');
    // Apply can be pressed at once: a press during the fit to the contrast checks waits for it.
    // Then the roles it moved say so.
    expect(button('Apply palette')!.disabled).toBe(false);
    await fitted();
    expect(button('Apply palette')!.disabled).toBe(false);
    expect(target.querySelector('[data-testid="palette-fit"]')!.textContent).toMatch(
      /stays readable|Checked for readable text/,
    );
  });

  test('an invalid seed is reported on the field and proposes nothing', async () => {
    await open();
    await type('palette-seed', 'not a color');
    expect(target.querySelector('[id="palette-seed"]')!.getAttribute('aria-invalid')).toBe('true');
    expect(button('Review each color')).toBeUndefined();
  });

  test('Apply commits the selected modes as one undoable transaction, and undo restores it', async () => {
    const { controller, closed } = await open();
    await seedWith('#0ea5e9');
    await toggle('palette-apply-dark');
    expect(
      target.querySelector('[data-testid="palette-count"]')!.textContent?.replaceAll(/\s+/g, ' '),
    ).toContain('2 colors will change');
    const before = controller.draft!.envelope.overrides;
    await press('Apply palette');
    expect(controller.history!.entries).toHaveLength(1);
    expect(controller.history!.entries[0]!.label).toBe('Apply Accent palette (light)');
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
    expect(Object.keys(controller.draft!.envelope.overrides.light)).toEqual(['accent']);
    expect(controller.announcement).toContain('The contrast checks run again now.');
    // Counted before the commit: afterwards every applied role already holds its value.
    expect(controller.announcement).toContain('to 2 roles in light mode');
    expect(closed()).toBe(1);
    await controller.undo();
    expect(controller.draft!.envelope.overrides).toEqual(before);
  });

  test('applying a palette says so in the app bar, where its Undo is', async () => {
    const { controller } = await open();
    await seedWith('#0ea5e9');
    await press('Apply palette');
    expect(controller.historyNotice?.text).toBe('Applied the Accent palette. Undo brings it back.');
    await controller.undo();
    expect(controller.history!.cursor).toBe(0);
  });

  test('locked roles are preserved and not written', async () => {
    const { controller } = await open();
    await seedWith('#0ea5e9');
    await review();
    await toggle('palette-lock-light:accent.solid');
    // The lock is a committed, undoable transaction; the proposal rebuilds from its revision.
    await fitted();
    expect(controller.lockedPaths.has('accent.solid')).toBe(true);
    await press('Apply palette');
    expect(controller.draft!.envelope.locked).toEqual(['accent.solid']);
    const light = controller.draft!.envelope.overrides.light as { accent: Record<string, unknown> };
    expect(Object.keys(light.accent)).toEqual(['text']);
    const dark = controller.draft!.envelope.overrides.dark as { accent: Record<string, unknown> };
    expect(Object.keys(dark.accent)).toEqual(['text']);
  });

  test('an existing override is listed and replaced only when explicitly included', async () => {
    const { controller } = await open();
    await controller.commit({
      kind: 'edit',
      label: 'existing',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.text.$root',
        node: { $type: 'color', $value: { colorSpace: 'srgb', components: [1, 0, 0] } },
      },
    });
    await seedWith('#0ea5e9');
    expect(target.textContent).toContain('1 color you set by hand is left alone');
    await review();
    expect(target.textContent).toContain('Replace the existing override of accent.text');
    await press('Apply palette');
    const light = controller.draft!.envelope.overrides.light as {
      accent: { text: { $root: { $value: unknown } } };
    };
    expect(light.accent.text.$root.$value).toEqual({ colorSpace: 'srgb', components: [1, 0, 0] });
  });

  // Every role was set by the first palette, so a new color changed nothing and Apply stayed off.
  test('a new color replaces what was set by hand when nothing else would change', async () => {
    const { controller, workbench } = await open();
    await seedWith('#0ea5e9');
    await press('Apply palette');
    const applied = controller.draft!.envelope.overrides.light;
    // Applying closes the panel; open it again over the same theme.
    void unmount(mounted!);
    mounted = mount(ThemePalettePanel, {
      target,
      props: { controller, workbench, onClose: () => undefined },
    });
    await settle();
    await fitted();
    // Nothing is picked yet, so there is nothing to warn about and nothing to apply.
    expect(button('Apply palette')!.disabled).toBe(true);
    expect(target.textContent).toContain('Pick a new color.');
    expect(target.textContent).not.toContain('left alone');
    await seedWith('#e11d48');
    expect(button('Apply palette')!.disabled).toBe(false);
    await press('Apply palette');
    expect(controller.draft!.envelope.overrides.light).not.toEqual(applied);
  });

  test('Replace them includes every existing override, so a second palette can replace the first', async () => {
    const { controller } = await open();
    await controller.commit({
      kind: 'edit',
      label: 'existing',
      edit: {
        kind: 'set-override',
        scope: 'light',
        path: 'accent.text.$root',
        node: { $type: 'color', $value: { colorSpace: 'srgb', components: [1, 0, 0] } },
      },
    });
    await seedWith('#0ea5e9');
    await press('Replace them');
    // Including a role fits the palette again before it can be applied.
    await fitted();
    expect(target.textContent.replace(/\s+/g, ' ')).toContain(
      'Untick one under Review each color to keep it',
    );
    await press('Apply palette');
    const light = controller.draft!.envelope.overrides.light as {
      accent: { text: { $root: { $value: unknown } } };
    };
    expect(light.accent.text.$root.$value).not.toEqual({
      colorSpace: 'srgb',
      components: [1, 0, 0],
    });
  });

  test('Cancel discards the proposal without touching the draft', async () => {
    const { controller, closed } = await open();
    await seedWith('#0ea5e9');
    await press('Cancel');
    expect(closed()).toBe(1);
    expect(controller.history!.entries).toHaveLength(0);
    expect(controller.draft!.envelope.overrides.light).toEqual({});
  });

  test('previews the proposal in the preview frame before Apply, and ends the preview on Cancel', async () => {
    const { workbench } = await open();
    await seedWith('#0ea5e9');
    await settle();
    expect(workbench.proposalPreview).toBe(true);
    await press('Cancel');
    await settle();
    expect(workbench.proposalPreview).toBe(false);
  });
});
