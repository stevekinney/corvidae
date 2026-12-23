/// <reference lib="dom" />
import * as tokenRuntime from '@lostgradient/cinder/tokens/runtime';
import { describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { catalogueRowByPath } from './theme-builder-catalogue.ts';
import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import {
  editableState,
  THEME_CONTEXT_IDS,
  type JsonObject,
  type JsonValue,
} from './theme-draft-types.ts';
import { resetState, type DraftEdit } from './theme-draft.ts';
import { computeImpact, impactIsCurrent } from './theme-impact.ts';
import {
  aliasCandidates,
  incompatibility,
  proposeCssOverride,
  proposeDetach,
  proposeRebind,
} from './theme-reference-edits.ts';
import { compactProjectionDraft, fixtureDraft } from './theme-reference-fixtures.ts';
import ThemeReferencePanel from './theme-reference-panel.svelte';
import {
  memoEvaluator,
  overlayTokens,
  PROBE_TOKENS,
  useHarness,
  warmStates,
} from './theme-reference-test-support.ts';
import { sourceTokenRow } from './theme-source-token-row.ts';
import { evaluatedThemeOf } from './theme-token-dependents.ts';
import { cssOverrideReach, fieldReset, overrideScopeFor } from './theme-token-edit.ts';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();
const h = useHarness();
const { settle, start, click, typeInto } = h;

const light = { colorMode: 'light', motion: 'default' } as const;
const rowOf = (path: string) => sourceTokenRow(path, 'dimension');

// The shipped corpus is validated once, outside any test's time budget.
const draft = fixtureDraft();
const baseline = evaluatedThemeOf(draft.envelope);
// The states the controller tests start over are evaluated here, outside any test's budget.
await warmStates(PROBE_TOKENS, overlayTokens({}));

describe('the fixture', () => {
  test('evaluates, with Source tokens that have no CSS property', () => {
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    expect(baseline.index.get('light/default')!.has('fx.c')).toBe(true);
    expect(Object.values(baseline.properties['light/default']!)).not.toContain(undefined);
  });
});

describe('alias candidates', () => {
  test('are same-effective-type tokens, searchable, never the token or its readers', () => {
    const { items: found, total } = aliasCandidates(draft, rowOf('fx.b'), '', 500);
    const paths = found.map((candidate) => candidate.path);
    expect(paths).toContain('fx.other');
    expect(paths).toContain('radius.small');
    expect(paths).not.toContain('fx.b');
    expect(paths).not.toContain('fx.c');
    expect(found.every((candidate) => candidate.type === 'dimension')).toBe(true);
    expect(paths).not.toContain('surface.base');
    expect(total).toBe(found.length);
  });

  test('a long list is bounded and says how many there are', () => {
    const { items, total } = aliasCandidates(draft, rowOf('fx.b'), '', 5);
    expect(items).toHaveLength(5);
    expect(total).toBeGreaterThan(5);
  });

  test('search narrows by path', () => {
    const { items: found } = aliasCandidates(draft, rowOf('fx.b'), 'radius.sm');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((candidate) => candidate.path.includes('radius.sm'))).toBe(true);
  });
});

describe('rejections say why', () => {
  test('a type mismatch names both types and the context', () => {
    const message = incompatibility(draft, rowOf('fx.b'), 'surface.base');
    expect(message).toStartWith('Cannot link:');
    expect(message).toContain('surface.base is color');
    expect(message).toContain('this token is dimension');
  });

  test('a missing target', () => {
    expect(incompatibility(draft, rowOf('fx.b'), 'fx.nowhere')).toBe(
      'Cannot link to fx.nowhere: it does not exist.',
    );
  });

  test('a cycle through a dependent, and self', () => {
    expect(incompatibility(draft, rowOf('fx.a'), 'fx.c')).toContain('would be a cycle');
    expect(incompatibility(draft, rowOf('fx.a'), 'fx.a')).toContain('cannot link to itself');
  });

  test('a rejected proposal changes nothing and reports the same path', () => {
    const before = JSON.stringify(draft.envelope);
    const proposal = proposeRebind(draft, rowOf('fx.b'), light, 'shared', 'surface.base');
    expect(proposal.ok).toBe(false);
    expect(proposal.ok ? '' : proposal.path).toBe('fx.b');
    expect(JSON.stringify(draft.envelope)).toBe(before);
  });

  test('the runtime refuses what the pre-checks cannot see', () => {
    const impact = computeImpact(draft, 'fx.b', [
      {
        kind: 'set-override',
        scope: 'shared',
        path: 'fx.b',
        node: { $type: 'dimension', $value: '{fx.c}' },
      },
    ]);
    expect(impact.ok).toBe(false);
    expect(impact.ok ? '' : impact.message).toContain('fx');
  });
});

describe('impact projection reuse', () => {
  test('the compact corpus evaluates real source tokens in six distinct contexts', () => {
    const evaluated = evaluatedThemeOf(compactProjectionDraft().envelope);
    expect(evaluated).toMatchObject({ ok: true });
    if (!evaluated.ok) return;
    expect([...evaluated.index.keys()]).toEqual([...THEME_CONTEXT_IDS]);
    expect(Object.keys(evaluated.properties)).toEqual([...THEME_CONTEXT_IDS]);
    expect(
      [...evaluated.index.values()].every((tokens) => tokens.has('fx.b') && tokens.has('fx.c')),
    ).toBe(true);
    expect(
      new Set(Object.values(evaluated.properties).map((properties) => JSON.stringify(properties)))
        .size,
    ).toBe(6);
  });

  const editFor = (value: number, extra: JsonObject = {}): DraftEdit => ({
    kind: 'set-override',
    scope: 'shared',
    path: 'fx.b',
    node: { $type: 'dimension', $value: { value, unit: 'px' }, ...extra },
  });

  test('reuses detached and repaired projections while rebuilding independent impacts', () => {
    const original = fixtureDraft();
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    try {
      const detached = computeImpact(original, 'fx.b', [editFor(4)]);
      const repaired = computeImpact(original, 'fx.b', [editFor(4), editFor(6)]);
      expect(detached.ok).toBe(true);
      expect(repaired.ok).toBe(true);
      const expected = structuredClone(repaired);
      expect(computeImpact(original, 'fx.b', [editFor(4)])).toEqual(detached);
      if (!repaired.ok) return;
      repaired.changed[0]!.after = 'caller mutation';
      const node = (repaired.state.overrides.shared['fx'] as JsonObject)['b'] as JsonObject;
      node['$value'] = { value: 99, unit: 'px' };
      expect(computeImpact(original, 'fx.b', [editFor(4), editFor(6)])).toEqual(expected);
      expect(projection).toHaveBeenCalledTimes(2);
    } finally {
      projection.mockRestore();
    }
  });

  test('distinguishes changed documents, their order and exact original envelope identity', () => {
    const original = compactProjectionDraft();
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    try {
      const first = computeImpact(original, 'fx.b', [editFor(6)]);
      const changed = computeImpact(original, 'fx.b', [editFor(7)]);
      expect(first.ok).toBe(true);
      expect(changed.ok).toBe(true);
      expect(changed).not.toEqual(first);
      const reordered: DraftEdit = {
        kind: 'set-override',
        scope: 'shared',
        path: 'fx.b',
        node: { $value: { value: 7, unit: 'px' }, $type: 'dimension' },
      };
      expect(computeImpact(original, 'fx.b', [reordered])).toEqual(changed);
      expect(computeImpact(compactProjectionDraft(), 'fx.b', [editFor(6)])).toEqual(first);
      expect(projection).toHaveBeenCalledTimes(4);
    } finally {
      projection.mockRestore();
    }
  });

  test('overlays current CSS values without reusing caller-owned state', () => {
    const original = fixtureDraft();
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    try {
      expect(computeImpact(original, 'fx.b', [editFor(6)]).ok).toBe(true);
      const css: DraftEdit = {
        kind: 'set-css-override',
        path: 'surface.canvas',
        context: 'light/default',
        value: '#123456',
      };
      const changed = computeImpact(original, 'fx.b', [editFor(6), css]);
      expect(changed.ok).toBe(true);
      if (!changed.ok) return;
      expect(changed.changed).toContainEqual(
        expect.objectContaining({
          path: 'surface.canvas',
          context: 'light/default',
          after: '#123456',
        }),
      );
      expect(projection).toHaveBeenCalledTimes(1);
    } finally {
      projection.mockRestore();
    }
  });

  test('retains only the two recent projections per original envelope', () => {
    const original = compactProjectionDraft();
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    try {
      const first = computeImpact(original, 'fx.b', [editFor(6)]);
      computeImpact(original, 'fx.b', [editFor(7)]);
      computeImpact(original, 'fx.b', [editFor(8)]);
      expect(computeImpact(original, 'fx.b', [editFor(6)])).toEqual(first);
      expect(projection).toHaveBeenCalledTimes(4);
    } finally {
      projection.mockRestore();
    }
  });

  test('reruns rejected projections and preserves their diagnostics', () => {
    const original = fixtureDraft();
    const invalid: DraftEdit = {
      kind: 'set-override',
      scope: 'shared',
      path: 'fx.b',
      node: { $type: 'dimension', $value: '{fx.c}' },
    };
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    try {
      const first = computeImpact(original, 'fx.b', [invalid]);
      expect(first.ok).toBe(false);
      expect(computeImpact(original, 'fx.b', [invalid])).toEqual(first);
      expect(projection).toHaveBeenCalledTimes(2);
    } finally {
      projection.mockRestore();
    }
  });

  test('does not equate non-JSON metadata with its lossy serialization', () => {
    const original = compactProjectionDraft();
    const projection = spyOn(tokenRuntime, 'evaluateThemeProperties');
    const metadata = (value: JsonValue) => ({ $extensions: { 'com.example.vendor': { value } } });
    try {
      expect(computeImpact(original, 'fx.b', [editFor(6, metadata(null))]).ok).toBe(true);
      computeImpact(original, 'fx.b', [editFor(6, metadata(Number.NaN))]);
      expect(projection).toHaveBeenCalledTimes(2);
      expect(computeImpact(original, 'fx.b', [editFor(6, metadata([null]))]).ok).toBe(true);
      const sparse: JsonValue[] = [];
      sparse.length = 1;
      computeImpact(original, 'fx.b', [editFor(6, metadata(sparse))]);
      expect(projection).toHaveBeenCalledTimes(4);
    } finally {
      projection.mockRestore();
    }
  });
});

describe('impact preview', () => {
  const chain = PROBE_TOKENS;
  const withProbe = fixtureDraft(chain, 'chain');
  const other = (path: string) => `{${path}}`;

  test('two hops: rebinding the middle of a chain lists each changed dependent once per context', () => {
    const proposal = proposeRebind(withProbe, rowOf('fx.b'), light, 'shared', 'fx.other');
    expect(proposal.ok).toBe(true);
    if (!proposal.ok) return;
    const { changed, unchanged } = proposal.impact;
    const paths = [...new Set(changed.map((row) => row.path))].toSorted();
    expect(paths).toEqual(['fx.b', 'fx.c', 'fx.diamond', 'fx.probe']);
    const keys = changed.map((row) => `${row.path}@${row.context}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const context of THEME_CONTEXT_IDS) {
      const row = changed.find((item) => item.path === 'fx.c' && item.context === context)!;
      expect(row.role).toBe('dependent');
      expect(row.before).not.toBe(row.after);
    }
    expect(unchanged).toBe(0);
    const target = changed.find((row) => row.role === 'target')!;
    expect(target.authored).toEqual({ before: other('fx.a'), after: other('fx.other') });
  });

  test('a diamond lists its sink once per context', () => {
    const proposal = proposeCssOrValue(withProbe, 'fx.a');
    expect(proposal.filter((row) => row.path === 'fx.diamond')).toHaveLength(6);
  });

  test('a token with no dependents still shows its own change', () => {
    const proposal = proposeRebind(withProbe, rowOf('fx.probe'), light, 'shared', 'fx.other');
    expect(proposal.ok && proposal.impact.changed.map((row) => row.path)).toEqual(
      Array(6).fill('fx.probe'),
    );
  });

  test('detaching changes the representation but not a value, and unchanged dependents are counted', () => {
    const proposal = proposeDetach(withProbe, rowOf('fx.b'), light, 'shared');
    expect(proposal.ok).toBe(true);
    if (!proposal.ok) return;
    const { changed, unchanged } = proposal.impact;
    expect(changed.every((row) => row.role === 'target')).toBe(true);
    expect(changed).toHaveLength(6);
    expect(changed[0]!.authored!.before).toBe('{fx.a}');
    expect(changed[0]!.authored!.after).toBe('{"value":4,"unit":"px"}');
    expect(unchanged).toBeGreaterThan(0);
  });

  test('detaching severs only the selected reference', () => {
    const proposal = proposeDetach(withProbe, rowOf('fx.b'), light, 'shared');
    if (!proposal.ok) throw new Error(proposal.message);
    const next = JSON.stringify(proposal.impact.state.overrides.shared);
    expect(next).toContain('"fx.a"'.replace('"fx.a"', '{"value":4'));
    expect(next).toContain('{fx.b}');
    expect(next).toContain('{fx.a}');
  });

  test('a recipe override lists the token and every dependent it changes, deduplicated', () => {
    const proposal = proposeCssOverride(
      fixtureDraft(),
      catalogueRowByPath('accent.solid')!,
      ['light/default'],
      'oklch(55% 0.2 270)',
      null,
    );
    expect(proposal.ok).toBe(true);
    if (!proposal.ok) return;
    const paths = new Set(proposal.impact.changed.map((row) => row.path));
    expect(paths.has('accent.solid')).toBe(true);
    expect(paths.has('accent.solid.hover')).toBe(true);
    expect(proposal.impact.changed.every((row) => row.context === 'light/default')).toBe(true);
  });

  test('successive previews resolve dependent values from their own candidate and context', () => {
    const source = fixtureDraft();
    const row = catalogueRowByPath('accent.solid')!;
    const first = proposeCssOverride(source, row, ['light/default'], 'oklch(55% 0.2 270)', null);
    const second = proposeCssOverride(source, row, ['light/default'], 'oklch(65% 0.2 270)', null);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const firstDependent = first.impact.changed.find((item) => item.path === 'accent.solid.hover');
    const secondDependent = second.impact.changed.find(
      (item) => item.path === 'accent.solid.hover',
    );
    expect(firstDependent?.context).toBe('light/default');
    expect(secondDependent?.context).toBe('light/default');
    expect(firstDependent?.before).toBe(secondDependent?.before);
    expect(firstDependent?.after).not.toBe(secondDependent?.after);
    expect(first.impact.changed.every((item) => item.context === 'light/default')).toBe(true);
    expect(second.impact.changed.every((item) => item.context === 'light/default')).toBe(true);
  });

  test('a rejected CSS value is never previewed', () => {
    for (const text of ['url(https://example.com/x)', 'red; background: blue', '']) {
      const proposal = proposeCssOverride(
        fixtureDraft(),
        catalogueRowByPath('accent.solid')!,
        ['light/default'],
        text,
        null,
      );
      expect(proposal.ok).toBe(false);
    }
  });

  test('an invalid or cyclic result is a diagnostic, not a preview', () => {
    const cyclic = computeImpact(withProbe, 'fx.a', [
      {
        kind: 'set-override',
        scope: 'shared',
        path: 'fx.a',
        node: { $type: 'dimension', $value: '{fx.c}' },
      },
    ]);
    expect(cyclic.ok).toBe(false);
    expect(cyclic.ok ? '' : cyclic.message).toMatch(/cycle|circular/i);
  });

  test('a stale revision is detected', () => {
    const proposal = proposeRebind(withProbe, rowOf('fx.b'), light, 'shared', 'fx.other');
    if (!proposal.ok) throw new Error(proposal.message);
    expect(impactIsCurrent(proposal.impact, withProbe)).toBe(true);
    expect(
      impactIsCurrent(proposal.impact, { ...withProbe, revision: withProbe.revision + 1 }),
    ).toBe(false);
    expect(impactIsCurrent(proposal.impact, null)).toBe(false);
  });
});

function proposeCssOrValue(source: ReturnType<typeof fixtureDraft>, target: string) {
  const impact = computeImpact(source, target, [
    {
      kind: 'set-override',
      scope: 'shared',
      path: target,
      node: { $type: 'dimension', $value: { value: 16, unit: 'px' } },
    },
  ]);
  if (!impact.ok) throw new Error(impact.message);
  return impact.changed;
}

describe('apply and undo through the controller', () => {
  async function start() {
    const workbench = new ThemeWorkbenchState();
    const controller = new ThemeBuilderController({
      workbench,
      evaluator: memoEvaluator,
      persistence: null,
    });
    await controller.start();
    const seeded = await controller.commit({
      kind: 'edit',
      label: 'Seed',
      state: editableState(fixtureDraft(overlayTokens({}), 'seed').envelope),
    });
    expect(seeded.ok).toBe(true);
    return controller;
  }

  test('a failed proposal leaves source, history and preview unchanged', async () => {
    const controller = await start();
    const before = controller.draft!;
    const values = controller.draftValues;
    const entries = controller.history!.entries.length;
    const outcome = await controller.commit({
      kind: 'edit',
      label: 'Bad',
      state: {
        ...editableState(before.envelope),
        overrides: {
          ...before.envelope.overrides,
          shared: {
            ...before.envelope.overrides.shared,
            fx: { a: { $type: 'dimension', $value: '{fx.c}' } },
          },
        },
      },
    });
    expect(outcome.ok).toBe(false);
    expect(controller.draft).toBe(before);
    expect(controller.draftValues).toBe(values);
    expect(controller.history!.entries.length).toBe(entries);
  });
});

const aliasRow = () => ({ ...rowOf('fx.b'), aliases: ['fx.a'], themeAware: true });
const lightFx = (controller: ThemeBuilderController) =>
  controller.draft!.envelope.overrides.light['fx'] as JsonObject | undefined;

async function mountPanel(row: ReturnType<typeof aliasRow>) {
  const { controller, workbench } = await start();
  h.mount(ThemeReferencePanel, { controller, workbench, row });
  await settle();
  return { controller, workbench };
}

// CSS values are stored per context, so one written for "light mode" in one context alone stopped
// applying as soon as motion changed.
describe('a CSS value reaches every context its scope names', () => {
  test.each([
    ['color-mode', light, ['light/default', 'light/reduced', 'light/forced-reduced-motion']],
    ['motion-mode', { colorMode: 'dark', motion: 'reduced' }, ['light/reduced', 'dark/reduced']],
    ['palette', light, [...THEME_CONTEXT_IDS]],
    ['shared', light, [...THEME_CONTEXT_IDS]],
  ] as const)('%s, and its Reset clears them all', (scope, context, contexts) => {
    const source = fixtureDraft();
    const row = catalogueRowByPath('accent.solid')!;
    const reach = cssOverrideReach(scope, context);
    expect(reach.contexts).toEqual(contexts);
    const proposal = proposeCssOverride(source, row, reach.contexts, 'oklch(55% 0.2 270)', null);
    if (!proposal.ok) throw new Error(proposal.message);
    const written = proposal.impact.state;
    expect(Object.keys(written.cssOverrides['accent.solid']!).toSorted()).toEqual(
      [...contexts].toSorted(),
    );
    const document = scope === 'palette' ? 'shared' : overrideScopeFor(scope, context);
    const cleared = resetState(written, fieldReset(source.envelope, row.path, document).scope);
    expect(cleared.cssOverrides).toEqual({});
  });

  test('the panel previews and names the whole color mode', async () => {
    const { controller, workbench } = await start();
    const row = catalogueRowByPath('accent.solid.hover')!;
    h.mount(ThemeReferencePanel, { controller, workbench, row, scopeChoice: 'color-mode' });
    await settle();
    expect(h.target.textContent).toContain('It applies to light mode, at every motion setting.');
    await typeInto('-override', 'oklch(55% 0.2 270)');
    await click('Preview CSS override');
    expect(h.target.querySelector('[data-testid="impact-summary"]')!.textContent).toContain(
      'across 3 contexts',
    );
  });
});

describe('rebinding an alias', () => {
  test('the picker lists compatible tokens, and choosing one previews before anything changes', async () => {
    const { controller } = await mountPanel(aliasRow());
    expect(h.target.querySelector('[data-testid="reference-alias"]')).not.toBeNull();
    await click('Link to another token');
    await typeInto('-search', 'fx.oth');
    expect(h.target.querySelectorAll('[data-testid="alias-candidates"] li')).toHaveLength(1);
    const revision = controller.draft!.revision;
    await click('Link to fx.other');
    // The choice shows as chosen at once.
    expect(
      h.target.querySelector('[aria-label="Link to fx.other"]')!.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(h.target.querySelector('[data-testid="impact-list"]')).not.toBeNull();
    expect(h.target.querySelector('[data-testid="impact-summary"]')!.textContent).toContain(
      'tokens change',
    );
    expect(controller.draft!.revision).toBe(revision);
    expect(lightFx(controller)).toBeUndefined();
  });
});
