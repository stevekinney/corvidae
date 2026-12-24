/**
 * The ready-made themes in the theme menu, also offered as a start in the New theme dialog. A look
 * is a brand color and a corner style, and may add its own surfaces and typeface. It is built with
 * the same operations a person would use: the brand color's Apply (the whole accent family,
 * fitted to the contrast checks in light and dark mode) and a corner preset at the shared
 * scope, with buttons following the corners where the look says so. The result is one
 * editable state, committed as the new theme's first edit, so Undo takes it back to Cinder's.
 */

import { colorToJson, parseColorText } from './theme-color-model.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import { editableState, type EditableState, type ThemeEnvelope } from './theme-draft-types.ts';
import { setNode } from './theme-override-tree.ts';
import { fittedPaletteState } from './theme-palette-from-color.ts';
import { applyProposal, buildProposal, withButtonCorners } from './theme-scale-presets.ts';
import { sourcePathOf } from './theme-token-edit.ts';

type LookSurfaces = Readonly<Record<'canvas' | 'base' | 'raised' | 'inset', string>>;

export type StartingLook = {
  id: string;
  name: string;
  /** The brand color, as a person would type it. */
  color: string;
  /** The corner scale's multiplier: 1 is Cinder's own. */
  corners: number;
  /** Whether buttons follow the corners instead of staying pill-shaped. */
  buttonsFollow: boolean;
  /** The page and panel colors, when the look has its own. Cinder's text is kept, and reads on them. */
  surfaces?: Readonly<Record<'light' | 'dark', LookSurfaces>>;
  /**
   * Dark mode's accent, where the one fitted from the brand color would not do: a middle gray
   * button on a dark page reads as disabled.
   */
  darkAccent?: Readonly<Record<'solid' | 'contrast' | 'text', string>>;
  /** The typeface, from fonts already on the device, so a look never waits for a download. */
  font?: readonly string[];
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
  {
    id: 'paperback',
    name: 'Paperback',
    color: '#9f3a1d',
    corners: 0.5,
    buttonsFollow: true,
    surfaces: {
      light: {
        canvas: 'oklch(0.97 0.012 85)',
        base: 'oklch(0.985 0.009 85)',
        raised: 'oklch(0.985 0.009 85)',
        inset: 'oklch(0.96 0.014 85)',
      },
      dark: {
        canvas: 'oklch(0.155 0.01 60)',
        base: 'oklch(0.195 0.012 60)',
        raised: 'oklch(0.24 0.014 60)',
        inset: 'oklch(0.18 0.011 60)',
      },
    },
    font: ['Iowan Old Style', 'Palatino Linotype', 'Palatino', 'Georgia', 'serif'],
    description: 'Brick red on warm paper, set in a book serif.',
  },
  {
    id: 'phosphor',
    name: 'Phosphor',
    color: '#15803d',
    corners: 0.25,
    buttonsFollow: true,
    surfaces: {
      light: {
        canvas: 'oklch(0.97 0.012 150)',
        base: 'oklch(0.985 0.007 150)',
        raised: 'oklch(0.985 0.007 150)',
        inset: 'oklch(0.96 0.012 150)',
      },
      dark: {
        canvas: 'oklch(0.13 0.012 155)',
        base: 'oklch(0.165 0.014 155)',
        raised: 'oklch(0.21 0.017 155)',
        inset: 'oklch(0.15 0.013 155)',
      },
    },
    font: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
    description: 'Terminal green in monospace, with nearly square corners.',
  },
  {
    id: 'sherbet',
    name: 'Sherbet',
    color: '#db2777',
    corners: 1.5,
    buttonsFollow: false,
    surfaces: {
      light: {
        canvas: 'oklch(0.97 0.014 350)',
        base: 'oklch(0.99 0.006 350)',
        raised: 'oklch(0.99 0.006 350)',
        inset: 'oklch(0.963 0.014 350)',
      },
      dark: {
        canvas: 'oklch(0.155 0.025 345)',
        base: 'oklch(0.195 0.028 345)',
        raised: 'oklch(0.24 0.032 345)',
        inset: 'oklch(0.18 0.026 345)',
      },
    },
    font: [
      'ui-rounded',
      'Hiragino Maru Gothic ProN',
      'Quicksand',
      'Nunito',
      'system-ui',
      'sans-serif',
    ],
    description: 'Pink on blush, with a rounded typeface and very round corners.',
  },
  {
    id: 'graphite',
    name: 'Graphite',
    color: '#525252',
    corners: 0.5,
    buttonsFollow: true,
    surfaces: {
      light: {
        canvas: 'oklch(0.972 0 0)',
        base: 'oklch(1 0 0)',
        raised: 'oklch(1 0 0)',
        inset: 'oklch(0.96 0 0)',
      },
      dark: {
        canvas: 'oklch(0.145 0 0)',
        base: 'oklch(0.185 0 0)',
        raised: 'oklch(0.235 0 0)',
        inset: 'oklch(0.17 0 0)',
      },
    },
    darkAccent: {
      solid: 'oklch(0.92 0 0)',
      contrast: 'oklch(0.185 0 0)',
      text: 'oklch(0.92 0 0)',
    },
    description: 'Grays in place of a brand color, with sharper corners.',
  },
];

export function startingLookById(id: string): StartingLook | undefined {
  return STARTING_LOOKS.find((look) => look.id === id);
}

export type StartingLookResult =
  { ok: true; state: EditableState } | { ok: false; message: string };

/** One mode's overrides with the look's own colors for a family, such as `surface`, set. */
function withColors(
  look: StartingLook,
  envelope: ThemeEnvelope,
  overrides: ThemeEnvelope['overrides'],
  mode: 'light' | 'dark',
  family: string,
  colors: Readonly<Record<string, string>>,
): ThemeEnvelope['overrides'] {
  let tree = overrides[mode];
  for (const [name, text] of Object.entries(colors)) {
    const parsed = parseColorText(text);
    if (!parsed.ok) throw new Error(`${look.name}: ${parsed.message}`);
    const node = { $type: 'color', $value: colorToJson(parsed.color) };
    tree = setNode(tree, sourcePathOf(envelope, `${family}.${name}`), node);
  }
  return { ...overrides, [mode]: tree };
}

/** The theme with the look's surfaces and typeface, before its brand color is fitted to them. */
function withSurfacesAndFont(look: StartingLook, envelope: ThemeEnvelope): ThemeEnvelope {
  let overrides = { ...envelope.overrides };
  for (const mode of ['light', 'dark'] as const) {
    overrides = withColors(look, envelope, overrides, mode, 'surface', look.surfaces?.[mode] ?? {});
  }
  if (look.font !== undefined) {
    const path = sourcePathOf(envelope, 'font.sans');
    const node = { $type: 'fontFamily', $value: [...look.font] };
    overrides.shared = setNode(overrides.shared, path, node);
  }
  return { ...envelope, ...editableState(envelope), overrides };
}

/** The editable state a look gives a theme, from the theme's own (untouched) envelope. */
export async function startingLookState(input: {
  look: StartingLook;
  envelope: ThemeEnvelope;
  evaluator: ThemeEvaluator;
  revision: number;
  isCurrent?: () => boolean;
}): Promise<StartingLookResult> {
  const { look, evaluator, revision } = input;
  const envelope = withSurfacesAndFont(look, input.envelope);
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
  let state: EditableState = {
    ...fitted.state,
    overrides: withColors(
      look,
      envelope,
      fitted.state.overrides,
      'dark',
      'accent',
      look.darkAccent ?? {},
    ),
  };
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
