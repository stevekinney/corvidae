/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { mount, tick, unmount } from 'svelte';

import { computeSourceDigest } from '@lostgradient/cinder/tokens/runtime';
import { setupHappyDom } from '@lostgradient/testing';

import { cinderThemeBase, isShippedBase } from './theme-builder-base.ts';
import { tab } from './theme-builder-test-support.ts';
import { memoryThemeStore } from './theme-draft-test-support.ts';
import type { JsonObject, ThemeBase, ThemeEnvelope } from './theme-draft-types.ts';
import { createEnvelope, envelopeFromValue } from './theme-envelope.ts';
import { planExports } from './theme-export-plan.ts';
import { takeExportSnapshot } from './theme-export-snapshot.ts';
import ThemeInterchange from './theme-interchange.svelte';
import ThemeOlderNotice from './theme-older-notice.svelte';
import { paletteDraftState } from './theme-palette-from-color.ts';
import { memoEvaluator, oklchColor } from './theme-remediation-test-support.ts';

setupHappyDom();

/** Cinder as an earlier release had it: a spacing step and a token this one does not have. */
async function olderBase(): Promise<ThemeBase> {
  const { resolver, documents } = structuredClone(cinderThemeBase());
  const foundation = documents['sets/foundation.tokens.json'] as Record<string, JsonObject>;
  const step = foundation['space']!['6'] as JsonObject;
  step['$value'] = { value: 1.625, unit: 'rem' };
  foundation['radius']!['retired'] = structuredClone(foundation['radius']!['medium']!);
  const sourceDigest = await computeSourceDigest({ resolver, documents });
  return { packageVersion: '0.40.0', resolver, documents, sourceDigest };
}

const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });

/** Save a theme made with the older Cinder, then open the builder on it as a new visit does. */
async function reopen(
  edit: (envelope: ThemeEnvelope) => ThemeEnvelope,
  other?: (envelope: ThemeEnvelope) => ThemeEnvelope,
) {
  const store = memoryThemeStore();
  const first = tab(store, null, memoEvaluator);
  await first.controller.start();
  await first.controller.flush();
  const [id, record] = [...store.data.themes][0]! as [string, { envelope: ThemeEnvelope }];
  const envelope = edit({ ...record.envelope, base: await olderBase() });
  store.seed('themes', id, { ...record, envelope });
  if (other !== undefined) {
    const second = other({ ...envelope, id: 'second', name: 'Second' });
    store.seed('themes', 'second', { ...record, id: 'second', envelope: second });
  }
  first.controller.stop();
  const { controller, workbench } = tab(store, null, memoEvaluator);
  await controller.start();
  return { controller, workbench, envelope, store, id };
}

const valueOf = async (envelope: ThemeEnvelope, property: string) => {
  const evaluation = await memoEvaluator.evaluate(envelope, 1, 'light/default');
  if (!evaluation.ok) throw new Error(evaluation.diagnostics[0]?.message);
  return evaluation.properties.find(({ name }) => name === property)?.value;
};

describe('opening a theme made with an older Cinder', () => {
  test('keeps its changes, takes the current values for the rest, and can be exported', async () => {
    const { controller, envelope, store, id } = await reopen((old) => ({
      ...old,
      overrides: { ...old.overrides, shared: { radius: { medium: px(7) } } },
    }));
    const { draft } = controller;
    expect(isShippedBase(draft!.envelope.base)).toBe(true);
    expect(draft!.envelope.overrides).toEqual(envelope.overrides);
    expect(controller.draftValues.get('--cinder-radius-md')).toBe('7px');
    expect(controller.draftValues.get('--cinder-space-6')).toBe('1.5rem');
    expect(controller.baseNotice).toMatchObject({ kind: 'updated', themeId: id });
    // The old version is the one the notice offers to download.
    const { baseNotice } = controller;
    expect(baseNotice?.kind === 'updated' && baseNotice.previous.base.sourceDigest).toBe(
      envelope.base.sourceDigest,
    );

    const snapshot = await takeExportSnapshot(draft!, memoEvaluator);
    expect(snapshot.baseIsCurrent).toBe(true);
    const css = planExports(snapshot, true).artifacts.find(({ kind }) => kind === 'css')!;
    expect(css.files[0]?.text).toContain('--cinder-radius-md: 7px');

    // It is saved, so the next visit opens it without updating it again.
    await controller.flush();
    const saved = envelopeFromValue((store.data.themes.get(id) as { envelope: unknown }).envelope);
    expect(isShippedBase(saved!.base)).toBe(true);
    const next = tab(store, null, memoEvaluator);
    await next.controller.start();
    expect(next.controller.baseNotice).toBeNull();
  });

  // Its hover and pressed colors were formulas of a Cinder this build does not trust, so they
  // stayed the old purple while the main color changed.
  test('a new palette carries its hover and pressed colors along', async () => {
    const { controller, envelope: old } = await reopen((envelope) => envelope);
    const accent = {
      color: { colorSpace: 'srgb', components: [0.8, 0.1, 0.1] } as const,
      family: 'accent' as const,
      locked: new Set<string>(),
    };
    const recolored = (envelope: ThemeEnvelope) => ({
      ...envelope,
      ...paletteDraftState({
        ...accent,
        color: { ...accent.color, components: [0.8, 0.1, 0.1] },
        envelope,
      })!,
    });
    const hover = '--cinder-accent-solid-hover';
    expect(await valueOf(recolored(old), hover)).not.toContain('--cinder-accent-solid');
    expect(await valueOf(recolored(controller.draft!.envelope), hover)).toContain(
      'var(--cinder-accent-solid)',
    );
  });

  test('a change to a token Cinder no longer has is named, and nothing moves until it is removed', async () => {
    const { controller, envelope } = await reopen((old) => ({
      ...old,
      overrides: { ...old.overrides, shared: { radius: { medium: px(7), retired: px(3) } } },
    }));
    expect(controller.baseNotice).toMatchObject({
      kind: 'blocked',
      changes: [{ path: 'radius.retired', reason: 'gone' }],
    });
    expect(controller.draft!.envelope.base.sourceDigest).toBe(envelope.base.sourceDigest);

    await controller.dropUnfitChanges();
    expect(controller.baseNotice?.kind).toBe('updated');
    expect(isShippedBase(controller.draft!.envelope.base)).toBe(true);
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(7) } });
    expect(controller.draftValues.get('--cinder-radius-md')).toBe('7px');
  });

  test('removing a change at a group’s own token keeps the changes beneath it', async () => {
    const strong = oklchColor(0.4, 0.2, 272);
    const { controller } = await reopen((old) => ({
      ...old,
      overrides: {
        ...old.overrides,
        shared: { accent: { solid: { $root: px(3), hover: strong } } },
      },
    }));
    expect(controller.baseNotice).toMatchObject({
      kind: 'blocked',
      changes: [{ path: 'accent.solid', reason: 'value' }],
    });
    await controller.dropUnfitChanges();
    expect(controller.baseNotice?.kind).toBe('updated');
    expect(controller.draft!.envelope.overrides.shared).toEqual({
      accent: { solid: { hover: strong } },
    });
  });

  test('a change that points at a token Cinder dropped is the one named and removed', async () => {
    const { controller } = await reopen((old) => ({
      ...old,
      overrides: {
        ...old.overrides,
        shared: {
          radius: { medium: { $type: 'dimension', $value: '{radius.retired}' }, small: px(2) },
        },
      },
    }));
    expect(controller.baseNotice).toMatchObject({
      kind: 'blocked',
      changes: [{ path: 'radius.medium', reason: 'value' }],
    });
    await controller.dropUnfitChanges();
    expect(controller.baseNotice?.kind).toBe('updated');
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { small: px(2) } });
  });

  // Cinder's button radius points at `radius.full`, so `full` alone would be a loop.
  test('a change that only works beside another one is kept with it', async () => {
    const alias = (path: string) => ({ $type: 'dimension', $value: `{${path}}` });
    const full = alias('button.radius.xs');
    const button = { radius: { xs: px(5) } };
    const { controller } = await reopen((old) => ({
      ...old,
      overrides: {
        ...old.overrides,
        shared: { radius: { full, small: alias('radius.retired') }, button },
      },
    }));
    expect(controller.baseNotice).toMatchObject({
      kind: 'blocked',
      changes: [{ path: 'radius.small', reason: 'value' }],
    });
    await controller.dropUnfitChanges();
    expect(controller.baseNotice?.kind).toBe('updated');
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { full }, button });
  });

  test('a removal asked for in one theme never reaches the theme opened next', async () => {
    const solid = { $type: 'color', $value: '{accent.text}' };
    const withSolid = (node: JsonObject) => (old: ThemeEnvelope) => ({
      ...old,
      overrides: { ...old.overrides, shared: { accent: { solid: { $root: node } } } },
    });
    const { controller, id } = await reopen(withSolid(px(3)), withSolid(solid));
    expect(controller.library.activeId).toBe(id);
    expect(controller.baseNotice).toMatchObject({
      kind: 'blocked',
      changes: [{ path: 'accent.solid', reason: 'value' }],
    });
    const removal = controller.dropUnfitChanges();
    await controller.switchTheme('second');
    await removal;
    expect(controller.draft!.envelope.id).toBe('second');
    expect(controller.draft!.envelope.overrides.shared).toEqual({
      accent: { solid: { $root: solid } },
    });
  });

  test('Export is off while the theme can’t be exported, and on again once it can', async () => {
    const { controller } = await reopen((old) => ({
      ...old,
      overrides: { ...old.overrides, shared: { radius: { retired: px(3) } } },
    }));
    const bar = mount(ThemeInterchange, { target: document.body, props: { controller } });
    await tick();
    const button = document.querySelector<HTMLButtonElement>('[data-testid="open-export"]')!;
    expect(button.disabled).toBe(true);
    await controller.dropUnfitChanges();
    await tick();
    expect(button.disabled).toBe(false);
    await unmount(bar);
  });

  test('switching to an older theme updates it; a current one says nothing', async () => {
    const { controller, id } = await reopen((old) => old);
    controller.dismissBaseNotice();
    const created = await controller.createTheme('Harbor');
    expect(created.ok).toBe(true);
    expect(controller.baseNotice).toBeNull();
    const older = createEnvelope('older', 'Older', await olderBase());
    const copied = await controller.importAsCopy(older);
    expect(controller.baseNotice).toMatchObject({
      kind: 'updated',
      themeId: copied.ok && copied.id,
    });
    await controller.switchTheme(id);
    expect(controller.baseNotice).toBeNull();
  });
});

describe('the notice of a theme that cannot update', () => {
  const context = { colorMode: 'light', motion: 'default' } as const;
  const shared = (radius: JsonObject) => (old: ThemeEnvelope) => ({
    ...old,
    overrides: { ...old.overrides, shared: { radius } },
  });

  /** Mount the notice for a reopened theme, and open its review. */
  async function review(edit: (envelope: ThemeEnvelope) => ThemeEnvelope) {
    const opened = await reopen(edit);
    const target = document.body.appendChild(document.createElement('div'));
    const mounted = mount(ThemeOlderNotice, {
      target,
      props: { controller: opened.controller, context },
    });
    await tick();
    const button = (name: string) =>
      [...document.querySelectorAll('button')].find(
        (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name,
      );
    return {
      ...opened,
      button,
      notice: () => target.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      open: async () => {
        button('Review')!.click();
        await tick();
        return document.querySelector('dialog')!.textContent.replace(/\s+/g, ' ');
      },
      close: async () => {
        await unmount(mounted);
        target.remove();
      },
    };
  }

  test('one change is named with its value, and nothing is said of others when there are none', async () => {
    const page = await review(shared({ retired: px(3) }));
    expect(page.notice()).toContain('1 change doesn’t fit today’s Cinder');
    const text = await page.open();
    expect(text).toContain('Radius retired');
    expect(text).toContain('No longer in Cinder');
    expect(text).toContain('3px');
    expect(text).not.toContain('Your other');
    expect(page.button('Remove it')).toBeDefined();
    await page.close();
  });

  test('two changes are removed together, and the one that fits is said to stay', async () => {
    const page = await review((old) => ({
      ...old,
      overrides: {
        ...old.overrides,
        shared: {
          radius: { medium: px(7), retired: px(3) },
          accent: { solid: { $root: px(3) } },
        },
      },
    }));
    const text = await page.open();
    expect(text).toContain('Cinder can’t use this value now');
    expect(text).toContain('Your other change stays.');
    page.button('Remove both')!.click();
    await page.controller.flush();
    await tick();
    expect(page.controller.baseNotice?.kind).toBe('updated');
    expect(page.controller.changedPaths).toEqual(new Set(['radius.medium']));
    expect(page.notice()).toContain('Updated to the current Cinder');
    await page.close();
  });

  test('once the change is reset by hand the theme is ready to update', async () => {
    const page = await review(shared({ medium: px(7), small: { $type: 'number', $value: 3 } }));
    await page.controller.reset({ kind: 'field', path: 'radius.small' }, 'Reset radius.small');
    await tick();
    expect(page.notice()).toContain('Your theme is ready to update');
    expect(page.button('Review')).toBeUndefined();
    expect(page.button('Update')).toBeDefined();
    await page.close();
  });

  test('a palette left open closes, since an older theme makes none', async () => {
    const { controller, workbench, id } = await reopen(shared({ retired: px(3) }));
    await controller.createTheme('Harbor');
    expect(controller.unfitChanges).toBeNull();
    workbench.paletteOpen = true;
    await controller.switchTheme(id);
    expect(controller.unfitChanges).toEqual([{ path: 'radius.retired', reason: 'gone' }]);
    expect(workbench.paletteOpen).toBe(false);
  });
});
