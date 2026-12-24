/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

import { cinderThemeBase } from './theme-builder-base.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { createEnvelope } from './theme-envelope.ts';
import { createRuntimeEvaluator } from './theme-runtime-evaluator.ts';
import ThemeScalePresets from './theme-scale-presets.svelte';
import { overrideValue } from './theme-token-edit.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

const evaluator = createRuntimeEvaluator();
await evaluator.evaluate(
  createEnvelope('warmup', 'Warm-up', cinderThemeBase()),
  0,
  'light/default',
);

async function controllerFor() {
  const workbench = new ThemeWorkbenchState();
  const controller = new ThemeBuilderController({ workbench, evaluator, persistence: null });
  await controller.start();
  return { controller, workbench };
}

describe('the preset controls', () => {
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
  // A disclosure's trigger is its `summary`, and is pressed like the buttons around it.
  const button = (label: string) =>
    [...target.querySelectorAll<HTMLElement>('button, summary')].find(
      (candidate) => candidate.textContent?.trim() === label,
    )!;
  /** The proposal's confirmation, which names how many tokens it changes. */
  const applyButton = () =>
    [...target.querySelectorAll('button')].find((candidate) =>
      /^Apply( to \d+ tokens?)?$/.test(candidate.textContent?.trim() ?? ''),
    )!;
  /** Mount one scale's presets; with `review`, a preset lists its values before applying. */
  async function open({
    scale = 'spacing',
    review = true,
  }: { scale?: 'spacing' | 'radius'; review?: boolean } = {}) {
    const { controller, workbench } = await controllerFor();
    mounted = mount(ThemeScalePresets, {
      target,
      props: { controller, workbench, scale, label: scale === 'radius' ? 'Radius' : 'Spacing' },
    });
    await settle();
    if (review) {
      button('Review each value').click();
      await settle();
    }
    return { controller, workbench };
  }

  test('a proposal shows scope, every value, dependents and skipped; Cancel changes nothing', async () => {
    const { controller } = await open();
    button('Comfortable (1.25)').click();
    await settle();
    const region = target.querySelector('[data-testid="proposal-spacing"]')!;
    expect(region.textContent).toContain('Shared (all modes)');
    expect(region.querySelectorAll('tbody tr')).toHaveLength(19);
    // Numbered steps read in number order, on screen as in the catalogue's numbers.
    const steps = [...region.querySelectorAll('tbody tr[data-path^="space."]')]
      .map((row) => Number(row.getAttribute('data-path')!.slice('space.'.length).replace('-', '.')))
      .filter((step) => !Number.isNaN(step));
    expect(steps.length).toBeGreaterThan(10);
    expect(steps).toEqual(steps.toSorted((first, second) => first - second));
    // One review, one Apply: the review's own.
    expect(
      [...target.querySelectorAll('button')].filter((candidate) =>
        /^Apply( to \d+ tokens?)?$/.test(candidate.textContent?.trim() ?? ''),
      ),
    ).toHaveLength(1);
    expect(region.textContent).toContain('1.25rem');
    // The sentence counts the followers; their names wait behind it.
    button('Which values follow').click();
    await settle();
    expect(
      target.querySelector('[data-testid="proposal-spacing-dependents"]')?.textContent,
    ).toContain('stacked-sections.gap');
    expect(controller.history!.entries).toHaveLength(0);
    button('Cancel').click();
    await settle();
    expect(target.querySelector('[data-testid="proposal-spacing"]')).toBeNull();
    expect(controller.history!.entries).toHaveLength(0);
    expect(controller.draft!.envelope.overrides.shared).toEqual({});
  });

  // The radius proposal once named radius.control and radius.surface both as followers that
  // "are not changed" and as skipped, so a person could not tell whether they would change.
  test('every alias a proposal mentions is named once, as following or as left alone', async () => {
    await open({ scale: 'radius' });
    button('Rounder (1.25)').click();
    await settle();
    button('Which values follow').click();
    button('Which values are left')?.click();
    await settle();
    const following = target.querySelector('[data-testid="proposal-radius-dependents"]');
    const leftAlone = target.querySelector('[data-testid="proposal-radius-skipped"]');
    expect(following?.textContent).toContain('without being written');
    const named = (node: Element | null) =>
      (node?.textContent ?? '').match(/[a-z]+(?:\.[a-z0-9-]+)+/g) ?? [];
    const followers = new Set(named(following));
    expect(followers.size).toBeGreaterThan(0);
    for (const path of named(leftAlone)) expect(followers.has(path)).toBe(false);
  });

  // A value an earlier preset wrote read as one the person typed, so the next preset kept it and
  // said it was already applied: Rounder, then Sharper, left Rounder's corners in place.
  test('one preset after another replaces what the earlier one wrote', async () => {
    const { controller } = await open({ scale: 'radius', review: false });
    const medium = () => overrideValue(controller.draft!.envelope, 'shared', 'radius.medium');
    button('Rounder (1.25)').click();
    await settle();
    const rounder = JSON.stringify(medium());
    button('Sharper (0.75)').click();
    await settle();
    const sharper = JSON.stringify(medium());
    expect(sharper).not.toBe(rounder);
    expect(target.textContent).not.toContain('already applied');
    expect(target.textContent).not.toContain('you set yourself');
    expect(target.querySelector('[data-testid="presets-radius-active"]')?.textContent).toContain(
      'Sharper',
    );
    button('Standard (1)').click();
    await settle();
    expect(target.querySelector('[data-testid="presets-radius-active"]')?.textContent).toContain(
      'Standard',
    );
  });

  test('Apply is one undoable transaction, reapplying says so, and a stale proposal cannot apply', async () => {
    const { controller } = await open();
    button('Compact (0.75)').click();
    await settle();
    expect(applyButton().textContent?.trim()).toMatch(/^Apply to \d+ tokens$/);
    applyButton().click();
    await settle();
    expect(controller.history!.entries).toHaveLength(1);
    expect(target.querySelector('[data-testid="presets-spacing-active"]')?.textContent).toContain(
      'Compact',
    );
    // The active preset is marked on its own button, not only in the line above the buttons.
    expect(button('Compact (0.75)').getAttribute('aria-label')).toBe('Compact (0.75), active');
    expect(button('Compact (0.75)').querySelector('svg')).not.toBeNull();
    expect(button('Standard (1)').getAttribute('aria-label')).toBe('Standard (1)');
    button('Compact (0.75)').click();
    await settle();
    applyButton().click();
    await settle();
    expect(controller.history!.entries).toHaveLength(1);
    expect(target.querySelector('[data-testid="presets-spacing-result"]')?.textContent).toContain(
      'No change',
    );

    button('Comfortable (1.25)').click();
    await settle();
    await controller.setLocked('space.4', true);
    await settle();
    expect(target.querySelector('[data-testid="proposal-spacing-stale"]')).not.toBeNull();
    expect(applyButton().disabled).toBe(true);
    expect(controller.history!.entries).toHaveLength(2);
  });

  test('locked rows have a disabled checkbox and overridden rows start unselected', async () => {
    const { controller } = await open();
    await controller.setLocked('space.4', true);
    await controller.commit({
      kind: 'edit',
      label: 'override',
      edit: {
        kind: 'set-override',
        scope: 'shared',
        path: 'space.3',
        node: { $type: 'dimension', $value: { value: 9, unit: 'px' } },
      },
    });
    button('Compact (0.75)').click();
    await settle();
    const box = (path: string) =>
      target.querySelector<HTMLInputElement>(`tr[data-path="${path}"] input[type="checkbox"]`)!;
    expect(box('space.4').disabled).toBe(true);
    expect(box('space.4').checked).toBe(false);
    expect(box('space.3').disabled).toBe(false);
    expect(box('space.3').checked).toBe(false);
    expect(box('space.2').checked).toBe(true);
    expect(box('space.2').labels?.[0]?.textContent ?? '').toContain('Spacing 2');
  });

  test('an invalid custom multiplier is refused in the field', async () => {
    await open();
    const field = target.querySelector<HTMLInputElement>('input[id$="-custom"]')!;
    field.value = '5';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    button('Apply multiplier').click();
    await settle();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(target.querySelector('[data-testid="proposal-spacing"]')).toBeNull();
  });

  test('a preset applies at once as one undoable step, and says so beside Undo', async () => {
    const { controller } = await open({ review: false });
    button('Compact (0.75)').click();
    await settle();
    expect(target.querySelector('[data-testid="proposal-spacing"]')).toBeNull();
    expect(controller.history!.entries).toHaveLength(1);
    expect(controller.historyNotice?.text).toBe('Applied Compact spacing. Undo brings it back.');
    expect(target.querySelector('[data-testid="presets-spacing-active"]')?.textContent).toContain(
      'Compact',
    );
    await controller.undo();
    expect(controller.draft!.envelope.overrides.shared).toEqual({});
  });

  test('a preset leaves a value you set yourself and says how to replace it', async () => {
    const { controller } = await open({ review: false });
    await controller.commit({
      kind: 'edit',
      label: 'own',
      edit: {
        kind: 'set-override',
        scope: 'shared',
        path: 'space.4',
        node: { $type: 'dimension', $value: { value: 3, unit: 'rem' } },
      },
    });
    await settle();
    button('Comfortable (1.25)').click();
    await settle();
    const space = controller.draft!.envelope.overrides.shared['space'] as Record<string, unknown>;
    expect(space['4']).toEqual({ $type: 'dimension', $value: { value: 3, unit: 'rem' } });
    expect(target.querySelector('[data-testid="presets-spacing-result"]')?.textContent).toContain(
      'Kept 1 value you set yourself',
    );
  });

  test('corners read as Sharper, Standard and Rounder, and Standard is active untouched', async () => {
    await open({ scale: 'radius', review: false });
    expect(button('Sharper (0.75)')).toBeDefined();
    expect(button('Rounder (1.25)')).toBeDefined();
    expect(button('Standard (1)').getAttribute('aria-label')).toBe('Standard (1), active');
    expect(target.querySelector('[data-testid="presets-radius-active"]')?.textContent).toContain(
      'Active: Standard',
    );
  });

  test('Buttons follow these corners links every button corner to a radius step, and back', async () => {
    const { controller } = await open({ scale: 'radius', review: false });
    const follow = target.querySelector<HTMLInputElement>('input[id$="-buttons"]')!;
    expect(follow.checked).toBe(false);
    follow.click();
    await settle();
    const corners = (
      controller.draft!.envelope.overrides.shared['button'] as {
        radius: Record<string, { $value: string }>;
      }
    ).radius;
    expect(
      Object.fromEntries(Object.entries(corners).map(([key, node]) => [key, node.$value])),
    ).toEqual({
      $root: '{radius.medium}',
      xs: '{radius.small}',
      sm: '{radius.small}',
      md: '{radius.medium}',
      lg: '{radius.large}',
    });
    expect(follow.checked).toBe(true);
    expect(controller.historyNotice?.text).toBe(
      'Buttons now follow the corners. Undo brings it back.',
    );
    follow.click();
    await settle();
    expect(controller.draft!.envelope.overrides.shared['button']).toBeUndefined();
    expect(follow.checked).toBe(false);
  });
});
