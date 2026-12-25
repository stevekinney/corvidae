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
import { paletteDraftState } from './theme-palette-from-color.ts';
import { memoEvaluator } from './theme-remediation-test-support.ts';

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
async function reopen(edit: (envelope: ThemeEnvelope) => ThemeEnvelope) {
  const store = memoryThemeStore();
  const first = tab(store, null, memoEvaluator);
  await first.controller.start();
  await first.controller.flush();
  const [id, record] = [...store.data.themes][0]! as [string, { envelope: ThemeEnvelope }];
  const envelope = edit({ ...record.envelope, base: await olderBase() });
  store.seed('themes', id, { ...record, envelope });
  first.controller.stop();
  const { controller } = tab(store, null, memoEvaluator);
  await controller.start();
  return { controller, envelope, store, id };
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
    expect(controller.baseNotice).toMatchObject({ kind: 'blocked', paths: ['radius.retired'] });
    expect(controller.draft!.envelope.base.sourceDigest).toBe(envelope.base.sourceDigest);

    await controller.dropUnfitChanges();
    expect(controller.baseNotice?.kind).toBe('updated');
    expect(isShippedBase(controller.draft!.envelope.base)).toBe(true);
    expect(controller.draft!.envelope.overrides.shared).toEqual({ radius: { medium: px(7) } });
    expect(controller.draftValues.get('--cinder-radius-md')).toBe('7px');
  });

  test('Export steps back while the theme can’t be exported, and leads again once it can', async () => {
    const { controller } = await reopen((old) => ({
      ...old,
      overrides: { ...old.overrides, shared: { radius: { retired: px(3) } } },
    }));
    const bar = mount(ThemeInterchange, { target: document.body, props: { controller } });
    await tick();
    const button = document.querySelector('[data-testid="open-export"]')!;
    expect(button.classList.contains('button-variant-primary')).toBe(false);
    await controller.dropUnfitChanges();
    await tick();
    expect(button.classList.contains('button-variant-primary')).toBe(true);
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
