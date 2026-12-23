/**
 * Starting looks for a new theme (UX audit C7: the theme menu offered no starting presets, so
 * every theme began as Cinder's own). A look is a brand color and a corner style, built with
 * the same operations a person would use: the brand color's Apply (the whole accent family,
 * fitted to the contrast checks in light and dark mode) and a corner preset at the shared
 * scope, with buttons following the corners where the look says so. The result is one
 * editable state, committed as the new theme's first edit, so Undo takes it back to Cinder's.
 */

import { parseColorText } from './theme-color-model.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import type { EditableState, ThemeEnvelope } from './theme-draft-types.ts';
import { fittedPaletteState } from './theme-palette-from-color.ts';
import { applyProposal, buildProposal, withButtonCorners } from './theme-scale-presets.ts';

export type StartingLook = {
  id: string;
  name: string;
  /** The brand color, as a person would type it. */
  color: string;
  /** The corner scale's multiplier: 1 is Cinder's own. */
  corners: number;
  /** Whether buttons follow the corners instead of staying pill-shaped. */
  buttonsFollow: boolean;
  /** What the look is, in a few words, for the New theme dialog. */
  description: string;
};

export const STARTING_LOOKS: readonly StartingLook[] = [
  {
    id: 'lagoon',
    name: 'Lagoon',
    color: '#0891b2',
    corners: 1,
    buttonsFollow: false,
    description: 'Teal, with Cinder’s corners.',
  },
  {
    id: 'grape',
    name: 'Grape',
    color: '#7c3aed',
    corners: 1.25,
    buttonsFollow: false,
    description: 'Violet, with rounder corners.',
  },
  {
    id: 'ember',
    name: 'Ember',
    color: '#ea580c',
    corners: 0.75,
    buttonsFollow: true,
    description: 'Orange, with sharper corners on everything, buttons too.',
  },
  {
    id: 'fern',
    name: 'Fern',
    color: '#16a34a',
    corners: 1,
    buttonsFollow: false,
    description: 'Green, with Cinder’s corners.',
  },
  {
    id: 'lost-gradient',
    name: 'Lost Gradient',
    color: '#58cef8',
    corners: 1,
    buttonsFollow: true,
    description: 'Cyan, with buttons that take Cinder’s corners.',
  },
];

export function startingLookById(id: string): StartingLook | undefined {
  return STARTING_LOOKS.find((look) => look.id === id);
}

export type StartingLookResult =
  { ok: true; state: EditableState } | { ok: false; message: string };

/** The editable state a look gives a theme, from the theme's own (untouched) envelope. */
export async function startingLookState(input: {
  look: StartingLook;
  envelope: ThemeEnvelope;
  evaluator: ThemeEvaluator;
  revision: number;
  isCurrent?: () => boolean;
}): Promise<StartingLookResult> {
  const { look, envelope, evaluator, revision } = input;
  const parsed = parseColorText(look.color);
  if (!parsed.ok) return parsed;
  const fitted = await fittedPaletteState({
    color: parsed.color,
    family: 'accent',
    envelope,
    locked: new Set(envelope.locked ?? []),
    evaluator,
    revision,
    ...(input.isCurrent === undefined ? {} : { isCurrent: input.isCurrent }),
  });
  if (!fitted.ok) return fitted;
  let state = fitted.state;
  if (look.corners !== 1) {
    const withPalette: ThemeEnvelope = { ...envelope, ...state };
    const proposal = buildProposal({
      envelope: withPalette,
      draftRevision: revision,
      context: { colorMode: 'light', motion: 'default' },
      scope: 'shared',
      scale: 'radius',
      factor: look.corners,
    });
    const rows = proposal.rows.filter((row) => row.selectedByDefault).map((row) => row.path);
    state = applyProposal(withPalette, proposal, rows);
  }
  if (look.buttonsFollow)
    state = withButtonCorners({ ...envelope, ...state }, state, 'shared', true);
  return { ok: true, state };
}
