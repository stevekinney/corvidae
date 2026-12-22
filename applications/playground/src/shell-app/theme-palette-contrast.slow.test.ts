/**
 * A palette from any seed passes the contrast checks once it is fitted (owner decisions,
 * 2026-12-15). Slow: every seed evaluates the theme and checks all six contexts.
 */

import { describe, expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import { reportFindings } from './theme-check-engine.ts';
import { applyEdit, createDraft } from './theme-draft.ts';
import { createEnvelope } from './theme-envelope.ts';
import { takeExportSnapshot } from './theme-export-snapshot.ts';
import { fitPaletteToContrast, PaletteFitCancelled } from './theme-palette-contrast.ts';
import {
  applyPaletteState,
  buildPaletteProposal,
  PALETTE_COLOR_MODES,
  type PaletteProposal,
} from './theme-palette-proposal.ts';
import { searchForeground } from './theme-remediation.ts';
import { createRuntimeEvaluator, installThemeEvaluator } from './theme-runtime-evaluator.ts';

const evaluator = createRuntimeEvaluator();
const envelope = createEnvelope('fit', 'Fit', cinderThemeBase());
const both = { modes: new Set(PALETTE_COLOR_MODES), includeOverrides: new Set<string>() };

function generated(seed: string): PaletteProposal {
  const result = buildPaletteProposal({
    seed,
    family: 'accent',
    gamut: 'srgb',
    envelope,
    locked: new Set(),
  });
  if (!result.ok) throw new Error(result.message);
  return result.proposal;
}

const fitToContrast = (proposal: PaletteProposal, from = envelope) =>
  fitPaletteToContrast({
    proposal,
    envelope: from,
    includeOverrides: new Set(),
    locked: new Set(),
    evaluator,
    revision: 1,
  });

async function accessibilityErrors(proposal: PaletteProposal): Promise<string[]> {
  const draft = createDraft({ ...envelope, ...applyPaletteState(envelope, proposal, both) });
  const snapshot = await takeExportSnapshot(draft, evaluator);
  return reportFindings(snapshot.report)
    .filter((record) => record.severity === 'accessibility-error')
    .map((record) => `${record.context} ${record.pairingId}`);
}

describe('a fitted palette passes the contrast checks', () => {
  // A mid-tone green (no label reads on its fill, hover and pressed state at once), a dark
  // green (unreadable labels in dark mode) and a yellow (accent text far too light).
  for (const seed of ['#1f9d55', '#166534', '#facc15']) {
    test(`from ${seed}`, async () => {
      const proposal = generated(seed);
      const generatedErrors = await accessibilityErrors(proposal);
      expect(generatedErrors.length).toBeGreaterThan(0);
      expect(await accessibilityErrors(await fitToContrast(proposal))).toEqual([]);
    });
  }

  test('the anchor keeps its hue and chroma, and says when its lightness moved', async () => {
    const proposal = generated('#1f9d55');
    const fitted = await fitToContrast(proposal);
    const before = proposal.modes.light.find((role) => role.anchor)!;
    const after = fitted.modes.light.find((role) => role.anchor)!;
    const [beforeL, , beforeH] = before.proposed.components as number[];
    const [afterL, , afterH] = after.proposed.components as number[];
    expect(afterH).toBe(beforeH);
    expect(afterL).not.toBe(beforeL);
    expect(after.contrastNote).toContain(before.proposedText);
  });

  test('a seed that already passes keeps the generated anchor', async () => {
    const proposal = generated('oklch(0.52 0.24 272)');
    const fitted = await fitToContrast(proposal);
    expect(fitted.modes.light.find((role) => role.anchor)?.proposedText).toBe(
      proposal.modes.light.find((role) => role.anchor)?.proposedText,
    );
  });

  test("the author's own anchor, kept over the palette, never moves", async () => {
    // A mid-tone green no label reads on: unkept, the fit would nudge it.
    const kept = applyEdit(createDraft(envelope), {
      kind: 'set-override',
      scope: 'light',
      path: 'accent.solid.$root',
      node: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.62, 0.17, 150] } },
    });
    if (!kept.ok) throw new Error('the override was refused');
    const from = kept.draft.envelope;
    const result = buildPaletteProposal({
      seed: '#1f9d55',
      family: 'accent',
      gamut: 'srgb',
      envelope: from,
      locked: new Set(),
    });
    if (!result.ok) throw new Error(result.message);
    const before = result.proposal.modes.light.find((role) => role.anchor)!;
    expect(before.override).not.toBeNull();
    const fitted = await fitToContrast(result.proposal, from);
    const after = fitted.modes.light.find((role) => role.anchor)!;
    expect(after.proposedText).toBe(before.proposedText);
    expect(after.contrastNote).toBeNull();
  });

  test('a superseded fit stops', async () => {
    let current = true;
    const pending = fitPaletteToContrast({
      proposal: generated('#1f9d55'),
      envelope,
      includeOverrides: new Set(),
      locked: new Set(),
      evaluator,
      revision: 1,
      isCurrent: () => current,
    });
    current = false;
    expect(
      await pending.then(
        () => null,
        (error: unknown) => error,
      ),
    ).toBeInstanceOf(PaletteFitCancelled);
  });

  test('background foreground searches produce the same fitted palette as the local fallback', async () => {
    const proposal = generated('#facc15');
    const local = await fitToContrast(proposal);
    let searches = 0;
    installThemeEvaluator({
      evaluate: evaluator.evaluate,
      async searchForeground(input) {
        searches += 1;
        return searchForeground(input);
      },
    });
    try {
      expect(await fitToContrast(proposal)).toEqual(local);
      expect(searches).toBeGreaterThan(0);
    } finally {
      installThemeEvaluator(null);
    }
  });

  test('a fit superseded during a background search discards its result', async () => {
    let current = true;
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let searches = 0;
    installThemeEvaluator({
      evaluate: evaluator.evaluate,
      async searchForeground(input) {
        searches += 1;
        started.resolve();
        await release.promise;
        return searchForeground(input);
      },
    });
    try {
      const pending = fitPaletteToContrast({
        proposal: generated('#facc15'),
        envelope,
        includeOverrides: new Set(),
        locked: new Set(),
        evaluator,
        revision: 1,
        isCurrent: () => current,
      });
      await started.promise;
      current = false;
      release.resolve();
      expect(
        await pending.then(
          () => null,
          (error: unknown) => error,
        ),
      ).toBeInstanceOf(PaletteFitCancelled);
      expect(searches).toBe(1);
    } finally {
      release.resolve();
      installThemeEvaluator(null);
    }
  });
});
