/**
 * COR-1552: the values the Interborough retune ships, read from the resolved
 * contexts the runtime and the generated CSS both come from.
 *
 * The light arm asserts every value in the issue's "Theme as it ships" table.
 *
 * COR-2010 (the Interborough redesign's foundations) then moved four dark values on purpose: the
 * inset band, the inverse tooltip chip, the control edge and the skeleton fill. They are pinned
 * in their own block below.
 *
 * COR-2308 retuned both ladders. Light is the app-shell ladder (a near-white canvas above a grey
 * surface and a tinted well, raised still pure white), the text tiers step at 44% and 50%, and
 * the success and warning backgrounds drop to chroma 0.035. Dark is a ladder at hue 265 with a
 * white border ink at 12% and 8%, and its status backgrounds are
 * `color-mix(in oklab, <solid> 20%, <surface>)`. COR-2489 (owner decision 2026-11-16, more
 * colour) tinted the dark ladder indigo (chroma 0.022 to 0.028, from 0.012 to 0.014), raised the
 * dark status mix from 14% to 20%, and the light success ground to chroma 0.055. The derived values below are what that recipe
 * evaluates to in each arm (`scripts/tokens/derived-values.ts`).
 *
 * The owner then found the grey surface made every panel read as a grey slab (2026-11-15) and
 * chose the consumer ladder for the default light arm too: the surface is pure white like raised,
 * the canvas a grey page at 97.1% (the light focus ring is tuned to retain the 3.5:1 floor), and the well
 * 95.5%. The hover, pressed and soft accent washes now mix from white, so they follow.
 *
 * COR-2450 made the light well neutral: chroma 0.005 read as a blue-grey band inside a white
 * panel, so it drops to 0.002 at the same 95.5% (the faint hairline needs the well at 95.2% or
 * lighter). The light overlay backdrop drops to alpha 0.25.
 */

import { describe, expect, test } from 'bun:test';

import { readJsonRecord } from '../styles/token-contrast-test-readers.ts';

type ResolvedColor = { components: number[]; alpha: number | undefined };
type ExpectedColor = readonly [property: string, components: number[], alpha?: number];

const TOKENS_DIRECTORY = import.meta.dirname;

function readContext(arm: 'light' | 'dark'): Map<string, ResolvedColor> {
  const context = readJsonRecord(TOKENS_DIRECTORY, 'resolved', `${arm}.json`);
  const byProperty = new Map<string, ResolvedColor>();
  for (const token of Object.values(context)) {
    const { $value: value, $extensions: extensions } = token as {
      $value?: { components?: number[]; alpha?: number };
      $extensions?: { 'com.lostgradient.cinder'?: { cssProperty?: string } };
    };
    const property = extensions?.['com.lostgradient.cinder']?.cssProperty;
    if (property === undefined || value?.components === undefined) continue;
    byProperty.set(property, { components: value.components, alpha: value.alpha });
  }
  return byProperty;
}

const contexts = { light: readContext('light'), dark: readContext('dark') };

function expectColor(arm: 'light' | 'dark', [property, components, alpha]: ExpectedColor): void {
  const actual = contexts[arm].get(property);
  expect(actual, `${property} is missing from the ${arm} context`).toBeDefined();
  expect(actual?.components, `${property} (${arm}) components`).toEqual(components);
  expect(actual?.alpha, `${property} (${arm}) alpha`).toEqual(alpha);
}

// Raised has chroma 0, so its hue paints nothing. It is 255 rather than 0 because
// `hue-travel.slow.test.ts` fails any OKLCH mix whose operands are more than 40° apart, and the hover
// and pressed washes mix it toward the accent at hue 272.
const LIGHT_VALUES: readonly ExpectedColor[] = [
  ['--cinder-surface-canvas', [1, 0, 255]],
  ['--cinder-surface', [1, 0, 255]],
  ['--cinder-surface-raised', [1, 0, 255]],
  ['--cinder-surface-inset', [0.955, 0.002, 265]],
  ['--cinder-surface-hover', [0.9664, 0.0168, 256.19]],
  ['--cinder-surface-pressed', [0.9424, 0.0288, 257.04]],
  ['--cinder-surface-raised-hover', [0.9664, 0.0168, 256.19]],
  ['--cinder-text-muted', [0.44, 0.01, 265]],
  // Owner, 2026-11-19: 4.5:1 on the selected row's stronger fill too.
  ['--cinder-text-subtle', [0.47, 0.01, 265]],
  ['--cinder-accent-solid', [0.52, 0.24, 272]],
  ['--cinder-accent-background', [0.9424, 0.0288, 257.04]],
  ['--cinder-status-success-solid', [0.6, 0.174, 148]],
  ['--cinder-status-success-contrast', [0.15, 0.03, 148]],
  ['--cinder-status-success-solid-hover', [0.64, 0.174, 148]],
  ['--cinder-status-success-solid-active', [0.68, 0.174, 148]],
  ['--cinder-status-success-text', [0.44, 0.128, 148]],
  // COR-2489: the light success ground is brighter, chroma 0.055 (the in-gamut limit is 0.058);
  // warning, danger and info are already at theirs.
  ['--cinder-status-success-background', [0.965, 0.055, 148]],
  ['--cinder-status-warning-solid', [0.79, 0.167, 75]],
  ['--cinder-status-warning-contrast', [0.22, 0.05, 70]],
  ['--cinder-status-warning-solid-hover', [0.71, 0.15, 75]],
  ['--cinder-status-warning-solid-active', [0.64, 0.135, 75]],
  ['--cinder-status-warning-text', [0.47, 0.109, 62]],
  ['--cinder-status-warning-background', [0.968, 0.035, 88]],
  ['--cinder-status-danger-solid', [0.57, 0.23, 27]],
  ['--cinder-status-danger-contrast', [1, 0, 0]],
  ['--cinder-status-danger-solid-hover', [0.49, 0.201, 27]],
  ['--cinder-status-danger-solid-active', [0.42, 0.173, 27]],
  ['--cinder-status-danger-text', [0.49, 0.201, 27]],
  ['--cinder-status-danger-background', [0.95, 0.025, 25]],
  ['--cinder-status-info-solid', [0.55, 0.122, 238]],
  ['--cinder-status-info-contrast', [1, 0, 0]],
  ['--cinder-status-info-solid-hover', [0.47, 0.105, 238]],
  ['--cinder-status-info-solid-active', [0.4, 0.09, 238]],
  ['--cinder-status-info-text', [0.46, 0.103, 238]],
  ['--cinder-status-info-background', [0.95, 0.028, 235]],
];

/**
 * The structural tiers and the control tiers, as alpha steps over the border ink. COR-2308 gives
 * the dark arm its own structural steps (8% and 12% of a white ink) and keeps the light ones.
 * Loupe audit decisions, 2026-12-15: the dark `border` rose from 12% to 16% (matching light, since
 * eight components lost their edge in dark) and `border.strong` from 15% to 20% to stay heavier.
 * Loupe audit round two, 2026-12-16: four reviewers still read the dark edges as missing, so the
 * dark tiers are now 10% (muted), 20% (border) and 26% (strong): 1.85:1 on the page for `border`
 * (it was 1.60:1), still short of a control edge, which stays 38%.
 * Loupe audit round three, 2026-12-16: reviewers read a default card, a stale region, a pill and a
 * map marker's idle edge as borderless once more, so the tiers are 14%, 24% and 32%: `border` is
 * 2.1:1 and `strong` 2.9:1 on the dark surface (1.85:1 and 2.3:1 before), both still under the
 * 36% control edge.
 */
// Owner, 2026-11-19: light mode read faded, its borders barely showing. The light tiers step up:
// 9%, 16% and 24% structural, 50% and 60% for a control's edge (3:1 on every panel), 66% and 76%
// for the contrast tier above it.
const INK_TIERS = [
  ['--cinder-border-muted', { light: 0.09, dark: 0.14 }],
  ['--cinder-border', { light: 0.16, dark: 0.24 }],
  ['--cinder-border-strong', { light: 0.24, dark: 0.32 }],
  ['--cinder-border-control', { light: 0.5, dark: 0.38 }],
  ['--cinder-border-control-quiet', { light: 0.48, dark: 0.36 }],
  ['--cinder-border-control-hover', { light: 0.6, dark: 0.44 }],
  ['--cinder-border-contrast', { light: 0.66, dark: 0.48 }],
  ['--cinder-border-contrast-hover', { light: 0.76, dark: 0.58 }],
  ['--cinder-button-border', { light: 0.5, dark: 0.38 }],
] as const;

/** The one tier whose dark arm is the opaque literal below, not a step over the ink. */
const OPAQUE_IN_DARK = new Set<string>(['--cinder-border-contrast']);

/** The dark arm as COR-2308 ships it: neutral surfaces, a white border ink, mixed status grounds. */
const DARK_VALUES: readonly ExpectedColor[] = [
  // COR-2489 (owner decision 2026-11-16, more colour): the ladder keeps its lightness steps and
  // carries an indigo tint, chroma 0.022 to 0.028 where it was 0.012 to 0.014.
  ['--cinder-surface', [0.185, 0.024, 265]],
  ['--cinder-surface-raised', [0.235, 0.028, 265]],
  // Loupe audit round two, 2026-12-16: hover rose from a 2.5% to a 5% white mix and pressed from
  // 6% to 9%, because a hovered accordion trigger differed from its rest by four levels of 255.
  // Loupe audit round three, 2026-12-16: five more reviewers could not see a hovered dropdown
  // trigger, calendar day, theme-switch segment or mega-menu row, so the raised washes are 9% and
  // 13% of white and the surface washes 10% and 15% (8% and 12% before). The surface hover stays
  // under the selected row's fill (29.2%), so a hovered row is never read as the current one.
  ['--cinder-surface-raised-hover', [0.30385, 0.02548, 265]],
  ['--cinder-surface-raised-pressed', [0.33445, 0.02436, 265]],
  ['--cinder-surface-hover', [0.2665, 0.0216, 265]],
  ['--cinder-surface-pressed', [0.30725, 0.0204, 265]],
  // Loupe audit round two, 2026-12-16: the upcoming-step disc was the surface (18.5%) and vanished
  // into it; it is the surface mixed 20% toward white, 1.6:1 from the surface, muted text 5.7:1.
  ['--cinder-surface-upcoming-marker', [0.348, 0.0192, 265]],
  ['--cinder-surface-canvas', [0.145, 0.022, 265]],
  ['--cinder-border-ink', [1, 0, 0]],
  ['--cinder-border-control', [1, 0, 0], 0.38],
  ['--cinder-border-control-quiet', [1, 0, 0], 0.36],
  ['--cinder-border-control-hover', [1, 0, 0], 0.44],
  ['--cinder-border-contrast-hover', [1, 0, 0], 0.58],
  ['--cinder-border-faint', [0.33, 0.03, 265]],
  ['--cinder-text-default', [0.95, 0.01, 265]],
  ['--cinder-text-muted', [0.78, 0.01, 265]],
  ['--cinder-text-subtle', [0.68, 0.01, 265]],
  ['--cinder-accent-contrast', [0.15, 0.035, 270]],
  ['--cinder-accent-text', [0.72, 0.14, 270]],
  ['--cinder-accent-text-hover', [0.64, 0.14, 270]],
  ['--cinder-accent-solid', [0.72, 0.14, 270]],
  ['--cinder-accent-solid-active', [0.57, 0.14, 270]],
  ['--cinder-accent-solid-active-on-fill', [0.61, 0.14, 270]],
  ['--cinder-accent-solid-hover', [0.64, 0.14, 270]],
  ['--cinder-accent-background', [0.292, 0.028, 270]],
  ['--cinder-accent-border', [0.72, 0.14, 270], 0.4],
  ['--cinder-status-success-contrast', [0.15, 0.03, 145]],
  ['--cinder-status-success-solid', [0.78, 0.14, 145]],
  ['--cinder-status-success-solid-active', [0.62, 0.14, 145]],
  ['--cinder-status-success-solid-hover', [0.7, 0.14, 145]],
  // COR-2489: the dark status grounds mix 20% of their solid, where they mixed 14%.
  ['--cinder-status-success-background', [0.304, 0.028, 145]],
  ['--cinder-status-success-text', [0.88, 0.11, 145]],
  ['--cinder-status-success-border', [0.45, 0.09, 145]],
  ['--cinder-status-success-subtle', [0.8412, 0.05, 147.034]],
  ['--cinder-status-success-muted', [0.5658, 0.05, 150.014]],
  ['--cinder-status-warning-contrast', [0.2, 0.04, 75]],
  ['--cinder-status-warning-solid', [0.82, 0.156, 75]],
  ['--cinder-status-warning-solid-active', [0.66, 0.13, 75]],
  ['--cinder-status-warning-solid-hover', [0.74, 0.156, 75]],
  ['--cinder-status-warning-background', [0.312, 0.0312, 75]],
  ['--cinder-status-warning-text', [0.9, 0.08, 75]],
  ['--cinder-status-warning-border', [0.5, 0.1, 75]],
  ['--cinder-status-warning-subtle', [0.8668, 0.05, 74.628]],
  ['--cinder-status-warning-muted', [0.5914, 0.05, 74.059]],
  ['--cinder-status-danger-contrast', [0.12, 0.02, 25]],
  ['--cinder-status-danger-solid', [0.67, 0.19, 27]],
  ['--cinder-status-danger-solid-active', [0.59, 0.18, 27]],
  ['--cinder-status-danger-solid-hover', [0.61, 0.19, 27]],
  ['--cinder-status-danger-background', [0.282, 0.038, 27]],
  // COR-2287: the dark danger ink is a red at 76% (chroma 0.14, the in-gamut step below the
  // board's 0.15) and its border a red at 62%, so a danger row reads red instead of pink-white.
  ['--cinder-status-danger-text', [0.76, 0.14, 25]],
  ['--cinder-status-danger-border', [0.62, 0.17, 25]],
  ['--cinder-status-danger-subtle', [0.7708, 0.05, 25.539]],
  ['--cinder-status-danger-muted', [0.4954, 0.05, 23.417]],
  ['--cinder-status-info-contrast', [0.15, 0.03, 230]],
  ['--cinder-status-info-solid', [0.78, 0.13, 230]],
  ['--cinder-status-info-solid-active', [0.62, 0.12, 230]],
  ['--cinder-status-info-solid-hover', [0.7, 0.13, 230]],
  ['--cinder-status-info-background', [0.304, 0.026, 230]],
  ['--cinder-status-info-text', [0.88, 0.071, 230]],
  ['--cinder-status-info-border', [0.45, 0.08, 230]],
  ['--cinder-status-info-subtle', [0.8412, 0.05, 231.373]],
  ['--cinder-status-info-muted', [0.5658, 0.05, 233.142]],
  // Loupe audit round three, 2026-12-16: 26.8% sat 1.1:1 from a raised accordion trigger, so a
  // neutral badge lost its pill shape; 31% is 1.3:1 and the label keeps 11:1.
  ['--cinder-status-neutral-background', [0.31, 0.014, 265]],
  ['--cinder-status-neutral-text', [0.95, 0.01, 265]],
  ['--cinder-status-dot-color', [0.78, 0.01, 265]],
];

describe('COR-1552 and COR-2308: the light arm ships the retuned values', () => {
  for (const expected of LIGHT_VALUES) {
    test(`${expected[0]} resolves to ${JSON.stringify(expected[1])}`, () => {
      expectColor('light', expected);
    });
  }

  test('the status border tokens are unchanged, because the outline is removed in the components', () => {
    expectColor('light', ['--cinder-status-success-border', [0.8, 0.05, 145]]);
    expectColor('light', ['--cinder-status-warning-border', [0.8, 0.06, 75]]);
    expectColor('light', ['--cinder-status-danger-border', [0.8, 0.06, 25]]);
    expectColor('light', ['--cinder-status-info-border', [0.8, 0.05, 230]]);
  });
});

// COR-2450: at half alpha the light scrim greyed the whole page behind a modal. A quarter keeps
// the page readable behind the dialog. The dark scrim is unchanged.
describe('COR-2450: the light overlay backdrop dims the page by a quarter', () => {
  test('the light scrim is oklch(20% 0.03 245) at alpha 0.25', () => {
    expectColor('light', ['--cinder-overlay-backdrop', [0.2, 0.03, 245], 0.25]);
  });

  test('the dark scrim keeps alpha 0.65 and is a neutral at hue 265 (COR-2441)', () => {
    expectColor('dark', ['--cinder-overlay-backdrop', [0.08, 0.02, 265], 0.65]);
  });
});

describe('COR-2450: the light well is neutral', () => {
  test('the light inset keeps 95.5% lightness at chroma 0.004 or less', () => {
    const [lightness, chroma] = contexts.light.get('--cinder-surface-inset')?.components ?? [];
    expect(lightness).toBe(0.955);
    expect(chroma).toBeLessThanOrEqual(0.004);
  });
});

describe('COR-1552 and COR-2308: the structural and control border tiers', () => {
  for (const arm of ['light', 'dark'] as const) {
    for (const [property, alphas] of INK_TIERS) {
      if (arm === 'dark' && OPAQUE_IN_DARK.has(property)) continue;
      test(`${property} is ${alphas[arm] * 100}% of the border ink in the ${arm} arm`, () => {
        const tier = contexts[arm].get(property);
        const ink = contexts[arm].get('--cinder-border-ink');
        expect(tier?.alpha).toBe(alphas[arm]);
        expect(tier?.components).toEqual(ink?.components);
      });
    }
  }
});

describe('COR-2010: the dark arm moves the inset, inverse chip, control edge and skeleton', () => {
  // COR-2308 set the inset at 21%. Loupe audit round 4, 2026-12-17: the filled field appearance
  // drew the inset 1.06:1 from the raised field it replaces and a disabled field the same, so
  // the inset is 19.5% (1.10:1 under raised, still above the 18.5% page).
  test('the inset band sits between the surface and raised (19.5%)', () => {
    expectColor('dark', ['--cinder-surface-inset', [0.195, 0.026, 265]]);
  });

  test('the inverse chip is the light text ink, so a tooltip separates from raised popovers', () => {
    expectColor('dark', ['--cinder-surface-inverse', [0.95, 0.01, 265]]);
    // The light text ink is near-black (owner, 2026-11-19).
    expectColor('light', ['--cinder-surface-inverse', [0.17, 0.018, 245]]);
    expectColor('dark', ['--cinder-text-inverse', [0.185, 0.024, 265]]);
  });

  test('the contrast tier is the opaque oklch(64% .03 265), which clears 3:1 on raised', () => {
    for (const property of OPAQUE_IN_DARK) {
      expectColor('dark', [property, [0.64, 0.03, 265]]);
    }
  });

  // L#3 (light sweep): the disabled field fill aliased `fill.disabled` (86%) in light, darker than
  // the white enabled control beside it. It is now the inset, the fill a disabled Button uses.
  // In dark the fill was `fill.disabled` (30%), lighter than the 23.5% raised field beside it, so a
  // disabled field read as raised and active. It was the inset (21%) there too, which steps below it.
  // Loupe audit round two, 2026-12-16: five reviewers still could not tell a dark disabled field
  // from an enabled one (the inset is 1.1:1 from raised), so the dark fill is the page mixed 19% toward black (oklch(15% .019 265)),
  // 1.2:1 under the raised field and below the page; disabled text keeps 7:1 on it.
  test('the disabled control fill is the inset in light and a step below the page in dark', () => {
    // Loupe audit round three, 2026-12-16: a filled Combobox, Input or Select draws the inset
    // (95.5%), pixel for pixel the disabled fill, so a live field read as disabled. The light
    // disabled fill is the inset mixed 3% toward black (92.6%), a visible step under the filled
    // fill; its text stays 4.8:1.
    expectColor('light', ['--cinder-control-background-disabled', [0.92635, 0.00194, 265]]);
    // Loupe audit round three follow-up, 2026-12-16: 19% toward black (1.06:1 against the page) was
    // still read as no fill, so the dark fill is the page mixed 38% toward black (oklch(11.5% .015
    // 265)), 1.09:1 against the page and 1.22:1 against the raised field.
    // Loupe audit round four, 2026-12-17: two reviewers read every dark disabled field, checkbox
    // and switch track as a black hole darker than the page (the fill was 11.5%). The dark fill is
    // the inset (21%) again, above the page; the dashed edge and the dimmed text carry the cue.
    // Loupe audit round 4 (second wave), 2026-12-17: the inset itself is 19.5%.
    expectColor('dark', ['--cinder-control-background-disabled', [0.195, 0.026, 265]]);
    expectColor('dark', ['--cinder-surface-raised', [0.235, 0.028, 265]]);
  });

  // Loupe audit round three follow-up, 2026-12-16: the sky track of a ThemeSwitch set to Light was
  // 93% lightness in both themes (15:1 against the dark page), so it glared. Dark tones it to 70%
  // (7:1); the unselected sky icon still clears 4.5:1 on it (4.8:1). The sequential chart ramp
  // starts at 92% rather than 96.5% so the low end of a Spectrogram shows on a white page.
  test('the sky track is toned in dark and the chart ramp starts visibly in light', () => {
    expectColor('light', ['--cinder-theme-switch-sky-track', [0.93, 0.04, 235]]);
    expectColor('dark', ['--cinder-theme-switch-sky-track', [0.7, 0.09, 235]]);
    expectColor('dark', ['--cinder-theme-switch-sky-border', [0.6, 0.1, 235]]);
    // COR-3453: the track's edge clears 3:1 against the page it sits on, in both themes.
    expectColor('light', ['--cinder-theme-switch-sky-border', [0.62, 0.1, 235]]);
    expectColor('dark', ['--cinder-theme-switch-night-border', [0.58, 0.05, 265]]);
    expectColor('dark', ['--cinder-theme-switch-sky-thumb', [0.92, 0.01, 245]]);
    expectColor('light', ['--cinder-chart-ramp-low', [0.92, 0.045, 265]]);
  });

  // Dark disabled controls were grey on grey: text 64% (4.0:1 on the fill) and a 12% edge (1.1 to
  // 2.3:1). Text is 72% (5.5:1 on the fill) and the edge a 36% step of the ink (3.1:1 or more on
  // every surface). Light keeps its values. Loupe audit round two, 2026-12-16: 72% was lighter than
  // `text.subtle` (68%), so a disabled label read brighter than a quiet one; it is 62% (5.4:1 on the
  // disabled fill, 4.6:1 on the raised surface), still above the 4.5:1 floor.
  test('the disabled text and edge are lifted in dark and unchanged in light', () => {
    expectColor('dark', ['--cinder-text-disabled', [0.62, 0.02, 265]]);
    expectColor('dark', ['--cinder-control-border-disabled', [1, 0, 0], 0.36]);
    // Loupe audit round three, 2026-12-16: the light text is 50% (it was 52%) because the light
    // disabled fill is now 3% darker than the inset (below), and 50% keeps 4.8:1 on it.
    expectColor('light', ['--cinder-text-disabled', [0.5, 0.01, 245]]);
    // Round three follow-up, 2026-12-16: the light edge is border ink at 28% (it was 16%, 1.4:1), so
    // a disabled field's edge shows as an edge; the fill and the dashed rule carry the rest.
    expectColor('light', ['--cinder-control-border-disabled', [0.2, 0.02, 255], 0.28]);
  });

  // Loupe audit decisions, 2026-12-15: the step rose from 12% to 16% because reviewers read the
  // bars as empty space.
  test('the skeleton fill is a 16% step of the border ink in both arms, never an opaque surface', () => {
    expectColor('light', ['--cinder-skeleton-background', [0.2, 0.02, 255], 0.16]);
    expectColor('dark', ['--cinder-skeleton-background', [1, 0, 0], 0.16]);
  });

  test('the focus ring is the accent hue at 62% lightness in both arms', () => {
    expectColor('light', ['--cinder-ring-color', [0.612, 0.16, 272]]);
    expectColor('dark', ['--cinder-ring-color', [0.62, 0.16, 270]]);
  });
});

describe('COR-2308: the dark arm ships the neutral ladder', () => {
  for (const expected of DARK_VALUES) {
    test(`${expected[0]} resolves to ${JSON.stringify(expected[1])} in the dark arm`, () => {
      expectColor('dark', expected);
    });
  }

  // COR-2489 (owner decision 2026-11-16): the dark page carries colour. Every resting surface is
  // hue 265 with an indigo tint, at least 0.02 and no more than 0.03 chroma, so it never reads grey
  // and never reads as a coloured panel.
  test('every dark resting surface is hue 265 at chroma 0.02 to 0.03', () => {
    for (const property of [
      '--cinder-surface-canvas',
      '--cinder-surface',
      '--cinder-surface-inset',
      '--cinder-surface-raised',
    ]) {
      const [, chroma, hue] = contexts.dark.get(property)?.components ?? [];
      expect(hue, property).toBe(265);
      expect(chroma, property).toBeGreaterThanOrEqual(0.02);
      expect(chroma, property).toBeLessThanOrEqual(0.03);
    }
  });

  // COR-2489 design round: a dark status ground is its solid mixed 20% into a neutral of the
  // surface's lightness, so the indigo page never turns red teal, amber grey or green teal.
  test('every dark status ground keeps its status hue, never the surface hue', () => {
    for (const [property, low, high] of [
      ['--cinder-status-danger-background', 15, 40],
      ['--cinder-status-warning-background', 60, 95],
      ['--cinder-status-success-background', 130, 160],
      ['--cinder-status-info-background', 215, 245],
    ] as const) {
      const [, chroma, hue] = contexts.dark.get(property)?.components ?? [];
      expect(hue, property).toBeGreaterThanOrEqual(low);
      expect(hue, property).toBeLessThanOrEqual(high);
      expect(chroma, property).toBeGreaterThanOrEqual(0.025);
    }
  });

  test('the neutral status border follows the structural border tier in each arm', () => {
    // Dark was 12% under COR-2308; the Loupe audit decisions (2026-12-15) raised it to 16% and
    // the Loupe audit round two (2026-12-16) to 20%, and the Loupe audit round three, 2026-12-16,
    // to 24%, following `border`.
    expect(contexts.dark.get('--cinder-status-neutral-border')?.alpha).toBe(0.24);
    expect(contexts.light.get('--cinder-status-neutral-border')?.alpha).toBe(0.16);
  });
});

// COR-2441 (COR-2308): the dark neutrals were authored at the old navy hue, 245, and read blue
// beside the hue-265 surfaces. Only status colors and the accent keep a chromatic hue.
describe('COR-2441: no dark neutral keeps hue 245', () => {
  const NEUTRALS = [
    '--cinder-border-faint',
    '--cinder-border-control',
    '--cinder-border-control-quiet',
    '--cinder-border-control-hover',
    '--cinder-border-contrast',
    '--cinder-text-disabled',
    '--cinder-fill-disabled',
    '--cinder-control-background-disabled',
    '--cinder-accent-contrast',
    '--cinder-overlay-backdrop',
    '--cinder-toggle-track-off-resting',
    '--cinder-toggle-track-off-hover-resting',
    '--cinder-checker-base',
    '--cinder-checker-tile',
  ];

  for (const property of NEUTRALS) {
    test(`${property} is not hue 245 in the dark arm`, () => {
      const color = contexts.dark.get(property);
      if (color === undefined) return;
      const [, chroma, hue] = color.components;
      // Hue is meaningless at zero chroma.
      if (chroma === 0) return;
      expect(hue, property).not.toBe(245);
    });
  }

  test('the resolved dark neutrals for the tokens the issue names exist', () => {
    for (const property of [
      '--cinder-border-faint',
      '--cinder-fill-disabled',
      '--cinder-accent-contrast',
      '--cinder-overlay-backdrop',
      '--cinder-toggle-track-off-resting',
      '--cinder-checker-base',
    ]) {
      expect(contexts.dark.get(property), `${property} is missing`).toBeDefined();
    }
  });
});

// COR-2440 AC15. Owner decision of 2026-11-17 ("which dark borders reach 3:1": controls only): the
// dark control edges (control, control hover, the button border) clear 3:1
// (check-token-contrast-borders.test.ts), while the structural edges stay quiet at 8%, 12% and
// 15% of the ink. The contrast tier, which `prefers-contrast: more` aliases the control edge to,
// stays heavier than the resting control edge it replaces.
describe('COR-2440 AC15: the retuned dark border ladder and prefers-contrast: more', () => {
  test('the dark structural tiers stay quiet (owner decision, 2026-11-17)', () => {
    const alphas = [
      '--cinder-border-muted',
      '--cinder-border',
      '--cinder-border-strong',
      '--cinder-status-neutral-border',
    ].map((property) => contexts.dark.get(property)?.alpha);
    // Muted 14%, border 24%, strong 32%, neutral status border 24% (the border and strong tiers
    // rose from 12% and 15% in the Loupe audit decisions, 2026-12-15, and again, with muted from
    // 8%, in the Loupe audit round two, 2026-12-16; Loupe audit round three, 2026-12-16, raised
    // them once more from 10%, 20% and 26% because reviewers still saw a card, a stale region, a
    // pill and a well as one fill with no edge. `strong` stays under the 36% control edge and
    // under 3:1, so the owner's rule that only controls reach 3:1 still holds).
    expect(alphas).toEqual([0.14, 0.24, 0.32, 0.24]);
  });

  test('more contrast keeps a stronger border than the resting control edge', async () => {
    const css = await Bun.file(new URL('../styles/tokens-base.css', import.meta.url)).text();
    const block = css.slice(css.indexOf('@media (prefers-contrast: more)'));
    expect(block).toContain('--cinder-border-control: var(--cinder-border-contrast);');
    expect(block).toContain('--cinder-border-control-quiet: var(--cinder-border-contrast);');
    expect(block).toContain('--cinder-border-control-hover: var(--cinder-border-contrast-hover);');
    const contrastLightness = contexts.dark.get('--cinder-border-contrast')?.components[0] ?? 0;
    expect(contrastLightness).toBeGreaterThan(0.6);
    expect(contexts.dark.get('--cinder-border-contrast-hover')?.alpha).toBeGreaterThan(
      contexts.dark.get('--cinder-border-control-hover')?.alpha ?? 1,
    );
  });
});
