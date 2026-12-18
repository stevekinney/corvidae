/**
 * A family's main color, set in one step: the brand color's Apply (UX audit A5). Setting
 * `accent.solid` alone changed one color mode and left the colors drawn from it behind, so
 * the label on a selected tab stayed blue under a red underline and dark mode stayed on
 * Cinder's blue. The main color's editor now proposes the whole family from the typed color,
 * in light and dark mode, fits it to the contrast checks, and commits it as one transaction,
 * as the Create palette panel does with every role selected.
 *
 * Every role is replaced, including ones an earlier palette set: a second brand color must not
 * leave the first one's roles behind. Locked roles are never written.
 */

import type { PaletteFamily } from '@lostgradient/cinder/tokens/runtime';

import { authoredOklch, authoredText, colorToJson, type DtcgColor } from './theme-color-model.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import type { EditableState, ThemeEnvelope } from './theme-draft-types.ts';
import { getNode, setNode } from './theme-override-tree.ts';
import { fitPaletteToContrast } from './theme-palette-contrast.ts';
import {
  applyPaletteState,
  buildPaletteProposal,
  PALETTE_COLOR_MODES,
  selectedRoles,
  type PaletteProposal,
  type PaletteSelection,
} from './theme-palette-proposal.ts';
import { sourcePathOf } from './theme-token-edit.ts';

type FromColor = {
  color: DtcgColor;
  family: PaletteFamily;
  envelope: ThemeEnvelope;
  locked: ReadonlySet<string>;
};

/**
 * A family is drawn from an opaque color: its roles keep their own opacity and the contrast fit
 * measures them opaque, so a translucent main color would be fitted as one color and kept as
 * another, a see-through fill under its label. Said rather than dropped.
 */
export const TRANSLUCENT_PALETTE_MESSAGE =
  'A whole palette is drawn from an opaque color. Remove the transparency, or choose Current color mode in Apply to.';

const isTranslucent = (color: DtcgColor): boolean => (color.alpha ?? 1) < 1;

/** Both color modes, every role: what setting a family's main color writes. */
function wholeFamily(proposal: PaletteProposal): PaletteSelection {
  const keys = PALETTE_COLOR_MODES.flatMap((mode) => proposal.modes[mode].map((role) => role.key));
  return { modes: new Set(PALETTE_COLOR_MODES), includeOverrides: new Set(keys) };
}

/** Whether a proposed role still is the typed color, to the precision the palette writes. */
function isTyped(proposed: DtcgColor, typed: DtcgColor): boolean {
  const a = authoredOklch(proposed);
  const b = authoredOklch(typed);
  const hue = Math.abs(a.h - b.h) % 360;
  return (
    Math.abs(a.l - b.l) < 0.001 &&
    Math.abs(a.c - b.c) < 0.001 &&
    (b.c < 0.001 || Math.min(hue, 360 - hue) < 0.1)
  );
}

/**
 * The main color as it was typed (UX audit A8): a hex stays a hex and a Display P3 value stays
 * P3, wherever the palette kept the anchor at the typed color. A mode whose anchor the
 * contrast fit moved keeps the fitted value.
 */
function keepTyped(
  state: EditableState,
  envelope: ThemeEnvelope,
  proposal: PaletteProposal,
  typed: DtcgColor,
): EditableState {
  const overrides = { ...state.overrides };
  for (const mode of PALETTE_COLOR_MODES) {
    const anchor = proposal.modes[mode].find((role) => role.anchor);
    if (anchor === undefined || anchor.skipped !== null || !isTyped(anchor.proposed, typed)) {
      continue;
    }
    const path = sourcePathOf(envelope, anchor.path);
    const node = getNode(overrides[mode], path);
    if (typeof node !== 'object' || node === null || Array.isArray(node)) continue;
    overrides[mode] = setNode(overrides[mode], path, { ...node, $value: colorToJson(typed) });
  }
  return { ...state, overrides };
}

/**
 * The family drawn from the typed color before the contrast fit, for the preview while a color is being
 * typed or dragged: it is quick, and Apply fits it before anything is kept.
 */
export function paletteDraftState(input: FromColor): EditableState | null {
  if (isTranslucent(input.color)) return null;
  const result = buildPaletteProposal({ ...input, seed: authoredText(input.color), gamut: 'srgb' });
  if (!result.ok) return null;
  const state = applyPaletteState(input.envelope, result.proposal, wholeFamily(result.proposal));
  return keepTyped(state, input.envelope, result.proposal, input.color);
}

/** A color mode where the contrast fit had to move the typed color, and where it went. */
type MovedAnchor = { colorMode: (typeof PALETTE_COLOR_MODES)[number]; color: DtcgColor };

export type FittedPalette =
  | { ok: true; state: EditableState; roles: number; moved: MovedAnchor[] }
  | { ok: false; message: string };

/** The family drawn from the typed color, fitted to the contrast checks in both modes, ready to commit. */
export async function fittedPaletteState(
  input: FromColor & {
    evaluator: ThemeEvaluator;
    revision: number;
    isCurrent?: () => boolean;
  },
): Promise<FittedPalette> {
  if (isTranslucent(input.color)) return { ok: false, message: TRANSLUCENT_PALETTE_MESSAGE };
  const result = buildPaletteProposal({ ...input, seed: authoredText(input.color), gamut: 'srgb' });
  if (!result.ok) return result;
  const selection = wholeFamily(result.proposal);
  const fitted = await fitPaletteToContrast({
    proposal: result.proposal,
    envelope: input.envelope,
    includeOverrides: selection.includeOverrides,
    locked: input.locked,
    evaluator: input.evaluator,
    revision: input.revision,
    ...(input.isCurrent === undefined ? {} : { isCurrent: input.isCurrent }),
  });
  // The fit adds the roles it needed, such as a label on the color; an earlier main color may
  // have set them, so the whole fitted family is selected, not only the roles proposed before it.
  const fittedSelection = wholeFamily(fitted);
  return {
    ok: true,
    state: keepTyped(
      applyPaletteState(input.envelope, fitted, fittedSelection),
      input.envelope,
      fitted,
      input.color,
    ),
    roles: selectedRoles(fitted, fittedSelection).length,
    moved: PALETTE_COLOR_MODES.flatMap((colorMode) => {
      const anchor = fitted.modes[colorMode].find((role) => role.anchor);
      if (anchor === undefined || anchor.skipped !== null) return [];
      return isTyped(anchor.proposed, input.color) ? [] : [{ colorMode, color: anchor.proposed }];
    }),
  };
}
