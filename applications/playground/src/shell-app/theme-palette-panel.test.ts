/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import type { ToastApi, ToastOptions } from '@lostgradient/cinder';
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

async function open(start: ThemeWorkbenchState['paletteStart'] = null) {
  const workbench = new ThemeWorkbenchState();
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
    () =>
      target.querySelector('[data-testid="palette-fit"]')?.textContent?.includes('Fitted to') ===
      true,
    { message: 'the palette to be fitted to the contrast checks' },
  );
  await settle();
}

/** Type a seed and wait for its fitted proposal. */
async function seedWith(value: string): Promise<void> {
  await type('palette-seed', value);
  await fitted();
}

async function toggle(id: string): Promise<void> {
  target.querySelector<HTMLInputElement>(`[id="${id}"]`)!.click();
  await settle();
}

const button = (label: string) =>
  [...target.querySelectorAll('button')].find((node) => node.textContent?.trim() === label);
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
    expect(target.querySelector('[data-testid="palette-roles-light"]')).not.toBeNull();
    expect(target.textContent).toContain('success.solid');
  });

  test('only a family main color anchors a family', () => {
    expect(anchoredFamily('accent.solid')).toBe('accent');
    expect(anchoredFamily('accent.text')).toBeUndefined();
    expect(anchoredFamily('space.0')).toBeUndefined();
  });

  test('shows nothing until a seed is given, then both modes separately, labeled OKLCH', async () => {
    await open();
    expect(target.querySelector('[data-testid="palette-roles-light"]')).toBeNull();
    await type('palette-seed', '#0ea5e9');
    expect(proposed('light')).toEqual([
      'oklch(0.68469 0.14787 237.322)',
      'oklch(0.61469 0.13419 237.322)',
    ]);
    expect(proposed('dark')).toHaveLength(2);
    expect(target.textContent).toContain('Original (oklch)');
    expect(target.textContent).toContain('Proposed (OKLCH)');
    // Apply waits for the fit to the contrast checks; then the roles it moved say so.
    expect(button('Apply palette')!.disabled).toBe(true);
    await fitted();
    expect(button('Apply palette')!.disabled).toBe(false);
    expect(target.textContent).toContain('Fitted to the contrast checks');
  });

  test('an invalid seed is reported on the field and proposes nothing', async () => {
    await open();
    await type('palette-seed', 'not a color');
    expect(target.querySelector('[id="palette-seed"]')!.getAttribute('aria-invalid')).toBe('true');
    expect(target.querySelector('[data-testid="palette-roles-light"]')).toBeNull();
  });

  test('Apply commits the selected modes as one undoable transaction, and undo restores it', async () => {
    const { controller, closed } = await open();
    await seedWith('#0ea5e9');
    await toggle('palette-apply-dark');
    expect(
      target.querySelector('[data-testid="palette-count"]')!.textContent?.replaceAll(/\s+/g, ' '),
    ).toContain('2 roles will change');
    const before = controller.draft!.envelope.overrides;
    await press('Apply palette');
    expect(controller.history!.entries).toHaveLength(1);
    expect(controller.history!.entries[0]!.label).toBe('Apply Accent palette (light)');
    expect(controller.draft!.envelope.overrides.dark).toEqual({});
    expect(Object.keys(controller.draft!.envelope.overrides.light)).toEqual(['accent']);
    expect(controller.announcement).toContain('fitted to the contrast checks');
    // Counted before the commit: afterwards every applied role already holds its value.
    expect(controller.announcement).toContain('to 2 roles in light mode');
    expect(closed()).toBe(1);
    await controller.undo();
    expect(controller.draft!.envelope.overrides).toEqual(before);
  });

  /*
   * The toast's Undo once called the controller's undo, which acts on whatever theme is active
   * and whatever transaction is latest when it is pressed: switching theme or editing before the
   * toast closed made it revert the wrong change, and that history was saved.
   */
  describe("the toast's Undo belongs to the palette's transaction", () => {
    async function applyWithToast() {
      const opened = await open();
      const actions: Array<() => void> = [];
      opened.workbench.toaster = {
        show: (_message: string, options?: ToastOptions) => {
          if (options?.undo !== undefined) actions.push(options.undo);
          return `toast-${actions.length}`;
        },
        dismiss: () => undefined,
        dismissAll: () => undefined,
        dismissUndo: () => undefined,
      } as unknown as ToastApi;
      await seedWith('#0ea5e9');
      await press('Apply palette');
      expect(actions).toHaveLength(1);
      const palette = opened.controller.history!.entries[0]!.state;
      return { ...opened, undoFromToast: actions[0]!, palette };
    }

    test('pressed at once, it undoes the palette', async () => {
      const { controller, workbench, undoFromToast } = await applyWithToast();
      expect(workbench.undoOffer?.isCurrent()).toBe(true);
      undoFromToast();
      await settle();
      expect(controller.history!.cursor).toBe(0);
    });

    test('after a switch to another theme, it leaves that theme alone', async () => {
      const { controller, workbench, undoFromToast, palette } = await applyWithToast();
      const first = controller.draft!.envelope.id;
      const created = await controller.createTheme('Other');
      expect(created.ok).toBe(true);
      await controller.commit({ kind: 'edit', label: 'Edit the other theme', state: palette });
      const other = controller.draft!.envelope.overrides;
      expect(workbench.undoOffer?.isCurrent()).toBe(false);
      undoFromToast();
      await settle();
      expect(controller.history!.cursor).toBe(1);
      expect(controller.draft!.envelope.overrides).toEqual(other);
      await controller.switchTheme(first);
      expect(controller.history!.cursor).toBe(1);
    });

    test('after a later edit, it undoes nothing', async () => {
      const { controller, workbench, undoFromToast } = await applyWithToast();
      const baseline = controller.history!.baseline;
      await controller.commit({ kind: 'edit', label: 'A later edit', state: baseline });
      expect(controller.history!.cursor).toBe(2);
      expect(workbench.undoOffer?.isCurrent()).toBe(false);
      undoFromToast();
      await settle();
      expect(controller.history!.cursor).toBe(2);
    });
  });

  test('locked roles are preserved and not written', async () => {
    const { controller } = await open();
    await seedWith('#0ea5e9');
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
    expect(target.textContent).toContain('Existing overrides');
    expect(target.textContent).toContain('Replace the existing override of accent.text');
    await press('Apply palette');
    const light = controller.draft!.envelope.overrides.light as {
      accent: { text: { $root: { $value: unknown } } };
    };
    expect(light.accent.text.$root.$value).toEqual({ colorSpace: 'srgb', components: [1, 0, 0] });
  });

  test('Replace all includes every existing override, so a second palette can replace the first', async () => {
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
    await press('Replace all 1');
    // Including a role fits the palette again before it can be applied.
    await fitted();
    expect(target.textContent.replace(/\s+/g, ' ')).toContain('Untick a role above to keep it');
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

  test('offers Components and Application previews', async () => {
    const { workbench } = await open();
    await seedWith('#0ea5e9');
    await press('Preview Application');
    expect(workbench.sceneId.startsWith('application/')).toBe(true);
    await press('Preview Components');
    expect(workbench.sceneId.startsWith('components/')).toBe(true);
  });
});
