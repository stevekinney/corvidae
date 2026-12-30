/**
 * CIN-245: every use of a neutral border tier OUTSIDE a `border`/`outline`
 * declaration is classified, and the classification is checked rather than
 * asserted.
 *
 * The seven tiers -- `--cinder-border-muted`, `--cinder-border`,
 * `--cinder-border-strong`, `--cinder-border-control`,
 * `--cinder-border-control-hover`, `--cinder-border-contrast`, and
 * `--cinder-border-contrast-hover` -- are alpha over one ink (the dark arm of
 * `border.contrast` is the one opaque literal). The control tiers are a
 * control's quiet resting edge; a fill or an indicator that has to be seen on
 * its own uses the contrast tiers, which clear 3:1. Wherever one is used
 * as a border that is exactly the intent. Wherever one is used as something
 * else, it now carries transparency into a place that was previously opaque,
 * and each of those places needs a deliberate answer:
 *
 * - a `hairline` behaves identically to a border, because a 1px rule sits
 *   directly on one surface and composites once;
 * - an `area` covers more than a hairline, so the tier's alpha is visible over
 *   whatever is behind it -- these are the sites whose contrast has to clear
 *   the floor in `documentation/css-audit/translucent-border-seams.md`;
 * - a `mix` feeds the tier into `color-mix()`, where the result inherits a
 *   fraction of the transparency;
 * - an `occlusion` paints a tier across an element that something opaque then
 *   covers, so only a seam survives;
 * - an `alias` redeclares a tier under a component-token name whose consumers
 *   use it as a border, so it inherits the border case unchanged.
 *
 * The audit prose claimed to enumerate these twice and was wrong twice. Both
 * misses were the same mistake -- a sweep narrow enough to only find sites
 * shaped like the ones already found. The first looked for
 * `background: var(--cinder-border*)` in `components/core`, and missed
 * `background-image` gradients, `color:`, inset `box-shadow`, and the
 * component-token alias hop. The second widened the properties but stayed in
 * one package, and missed the `.svelte` `<style>` blocks in Chat, Editor, and
 * the playground.
 *
 * So the enumeration lives here instead, across every workspace that ships or
 * renders cinder styles, where an unclassified site is a failing test rather
 * than a document nobody re-derives. Adding a site is fine; adding one
 * silently is not.
 *
 * This is still a SOURCE-TEXT scan, and CIN-602 exists because a source-text
 * scan cannot see two shapes no matter how far it is widened: a tier
 * reference that only exists once the cascade resolves it ACROSS files (an
 * opacity in one file compounding with a tier border in another), and a
 * non-border use reached through a custom-property alias whose own tier
 * reference lives in a different rule entirely (often the generated
 * `:root` block, which this scan deliberately excludes). Those two shapes are
 * covered instead by
 * `components/core/browser/tests/border-tier-computed-audit.playwright.ts`, which
 * reads the real, rendered cascade via CDP rather than grepping text -- see
 * that file, and `border-tier-audit.ts` next to it, for the mechanism.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { cinderFamilyDirectories } from '../../scripts/lib/component-families.ts';

type Category = 'hairline' | 'area' | 'mix' | 'occlusion' | 'alias';

/**
 * A component-facing token in the DTCG corpus whose value or `cssRecipe`
 * resolves to a structural tier. These never appear in a hand-authored
 * stylesheet -- they reach the page through the generated `tokens-base.css`,
 * which this guard skips because the corpus gates it -- so they have to be
 * classified from the corpus side or they are invisible here. The Toggle track
 * is why that matters: it is an area fill that no `.css` or `.svelte` file
 * mentions.
 */
export const CORPUS_ALIASES: Record<string, Classification> = {
  // Consumed as borders by their own components, so they inherit the border case.
  'button.border': { declaration: 'button.border', category: 'alias' },
  'status.neutral.border': { declaration: 'status.neutral.border', category: 'alias' },
  'border.inverse': { declaration: 'border.inverse', category: 'alias' },
  'file-upload.border-color': { declaration: 'file-upload.border-color', category: 'alias' },
  // The control frame's hover and disabled edges, consumed as borders.
  'control.border.hover': { declaration: 'control.border.hover', category: 'alias' },
  'control.border.disabled': { declaration: 'control.border.disabled', category: 'alias' },
  // The Modal panel's edge: the tier itself in the light arm, consumed as a border.
  'modal.edge': { declaration: 'modal.edge', category: 'alias' },
  // CodeBlock's one edge: a 1px inset hairline in the light arm, transparent in the dark.
  'code-block.edge': { declaration: 'code-block.edge', category: 'hairline' },

  // The Toggle track: the tier fills the whole track in the light arm. The dark
  // arm is an independent literal, held to 3:1 by the `toggle:track-off` pairings.
  'toggle.track.off-resting': {
    declaration: 'toggle.track.off-resting',
    category: 'area',
    audit: 'toggle',
  },
  'toggle.track.off-hover-resting': {
    declaration: 'toggle.track.off-hover-resting',
    category: 'area',
    audit: 'toggle',
  },
};

/** Corpus documents, relative to the tokens workspace, whose entries can alias a tier. */
export const CORPUS_DOCUMENTS = [
  'src/tokens/themes/light.tokens.json',
  'src/tokens/themes/dark.tokens.json',
  'src/tokens/sets/components.tokens.json',
  'src/tokens/sets/colors.tokens.json',
  'src/tokens/sets/semantic.tokens.json',
];

export const CORPUS_TIER =
  /\{border(?:\.(?:muted|strong|control(?:\.hover)?|contrast(?:\.hover)?))?\}|var\(--cinder-border(?:-muted|-strong|-control(?:-hover)?|-contrast(?:-hover)?)?\)/;

/**
 * Tier borders that sit in a rule which also sets `opacity`, so the element
 * opacity compounds with the tier's own alpha. Each one's effective contrast is
 * recorded in the seam audit.
 *
 * CIN-603 removed two former entries here rather than leaving them stale:
 * SortableList's drag placeholder (`outline: 2px dashed var(--cinder-border-muted)`
 * under `opacity: 0.4`) and Slider's tick (`background: var(--cinder-border,
 * currentColor)` under `opacity: 0.6`) both had their same-rule `opacity`
 * dropped, so neither compounds with a tier anymore -- see the seam audit's
 * "Tier borders under an element opacity" section for the retuned values.
 */
const OPACITY_COMPOUNDED: readonly string[] = [
  // COR-2303 removed the last entry: a disabled Button no longer takes an opacity from
  // `foundation.css`, so its `border.muted` is undiluted. A disabled state is never faded now
  // (`disabled-opacity.test.ts`), so nothing new belongs here for a disabled control.
];

type Classification = {
  /** The trimmed declaration, exactly as it appears in the source. */
  readonly declaration: string;
  readonly category: Category;
  /** For an `area`, the name the seam audit has to mention. */
  readonly audit?: string;
  /**
   * How many times this exact declaration appears in this file. Defaults to 1.
   *
   * `(file, declaration)` is not a unique key -- `component-page.svelte` already
   * carries `background: var(--cinder-border-muted);` twice, for two different
   * rules. Both are hairlines today, so the shared entry is correct, but a THIRD
   * occurrence that happened to be an area fill would silently inherit the
   * hairline category. Pinning the count means a new occurrence fails until
   * someone looks at it.
   */
  readonly occurrences?: number;
};

export const REPOSITORY_ROOT = join(import.meta.dirname, '..', '..', '..', '..');

/**
 * Every place cinder styles are authored. `components/core/src/styles`
 * carries the shared partials; the sibling workspaces render with the same
 * tokens, so a tier used as a fill there changed rendering just as much. Each
 * family workspace (COR-2087) holds components that were core's.
 */
const SCAN_ROOTS: ReadonlyArray<readonly [string, string]> = [
  ['components/core/src/components', 'components/core/src/components'],
  ['components/core/src/styles', 'components/core/src/styles'],
  ...cinderFamilyDirectories().map((family) => [`${family}/src`, `${family}/src`] as const),
  ['components/foundation/src/components', 'components/foundation/src/components'],
  ['components/foundation/src/styles', 'components/foundation/src/styles'],
  ['components/chat/src', 'components/chat/src'],
  ['components/editor/src', 'components/editor/src'],
  ['packages/components/src/components', 'components/core/src/components'],
  ['packages/components/src/styles', 'components/core/src/styles'],
  ['packages/chat/src', 'components/chat/src'],
  ['packages/editor/src', 'components/editor/src'],
];

/** `tokens-base.css` is generated from the corpus, where the aliases are already gated. */
const GENERATED = 'tokens-base.css';

const TIER_REFERENCE =
  /var\(--cinder-(?:border(?:-muted|-strong|-control(?:-hover)?|-contrast(?:-hover)?)?|control-border(?:-hover)?|button-border)[\s,)]/;
const BORDER_PROPERTY = /^(?:border|outline)(?:-[a-z-]+)?$/;

/**
 * Every classified site, keyed by FILE and declaration.
 *
 * Keyed by file deliberately. An earlier version matched on declaration text
 * alone, with a per-file map layered on top for the exceptions -- which meant a
 * NEW multi-pixel fill spelled `background: var(--cinder-border);` silently
 * inherited the generic `hairline` entry and sailed through both this test and
 * the area-audit gate without anyone looking at it. The guard defaulted to the
 * permissive answer, which is the one thing a guard must never do. Now an
 * unlisted site is an unlisted site, whatever it is spelled like.
 */
export const CLASSIFIED: Record<string, readonly Classification[]> = {
  'components/approval-card/src/components/approval-card/approval-card.css': [
    // The command's CodeBlock draws a single inset hairline over its viewport.
    { declaration: '--cinder-code-block-edge: var(--cinder-border-strong);', category: 'hairline' },
  ],
  'components/calendar/src/components/calendar/calendar.css': [
    { declaration: '--_calendar-face-border: var(--cinder-border);', category: 'alias' },
  ],
  'components/chat/src/lib/components/chat/chat.css': [
    // CodeBlock draws this token as its one-pixel inset edge on its pseudo-element.
    { declaration: '--cinder-code-block-edge: var(--cinder-border-strong);', category: 'hairline' },
  ],
  'components/chat/src/lib/components/chat/message/chat-date-separator.svelte': [
    { declaration: 'background: var(--cinder-border-muted);', category: 'hairline' },
  ],
  'components/chat/src/lib/components/chat/message/chat-message.svelte': [
    {
      declaration:
        'background: color-mix(in oklch, var(--cinder-surface), var(--cinder-border-muted) 10%);',
      category: 'mix',
    },
  ],
  'components/chat/src/lib/components/chat/message/entry-frame.svelte': [
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'entry-frame',
    },
  ],
  'components/chat/src/lib/components/chat/message/parts/reasoning-part.svelte': [
    { declaration: '--cinder-chat-reasoning-border: var(--cinder-border);', category: 'alias' },
  ],
  'components/chat/src/lib/components/chat/message/parts/suggestion-part.svelte': [
    {
      declaration: '--cinder-chat-suggestion-border: var(--cinder-border-control);',
      category: 'alias',
    },
  ],
  'components/chat/src/lib/components/chat/artifact/artifact-panel.svelte': [
    { declaration: 'box-shadow: inset 0 -1px 0 var(--cinder-border-muted);', category: 'hairline' },
  ],
  'components/button/src/components/button/button.css': [
    // The face each variant hands to the shared `border` and `border-color` rules.
    { declaration: '--_cinder-button-edge: var(--cinder-button-border);', category: 'alias' },
    {
      declaration: '--_cinder-button-edge-disabled: var(--cinder-border-muted);',
      category: 'alias',
    },
  ],
  'components/button/src/components/button-group/button-group.css': [
    // The seam between grouped buttons, in the same control tier as the group's outer edge.
    { declaration: 'background: var(--cinder-border-control);', category: 'hairline' },
  ],
  'components/chart/src/components/matrix-chart/matrix-chart.css': [
    // The 1px outline of a matrix cell with no value, drawn over the page canvas.
    { declaration: 'stroke: var(--cinder-border);', category: 'hairline' },
  ],
  'components/chip/src/components/chip/chip.css': [
    { declaration: 'var(--cinder-border-strong) 65%', category: 'mix' },
  ],
  'components/color-field/src/components/color-field/color-field.css': [
    { declaration: 'var(--cinder-border) 45%,', category: 'area', audit: 'color-field' },
    { declaration: 'var(--cinder-border) 55%,', category: 'area', audit: 'color-field' },
    // The ring drawn over the swatch colour, one border-width wide.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
    // The hovered swatch's inner ring and its outer hover ring, each one border-width wide.
    {
      declaration: 'inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast),',
      category: 'hairline',
    },
    {
      declaration: '0 0 0 var(--cinder-border-width) var(--cinder-border-control-hover);',
      category: 'hairline',
    },
    // The swatch trigger's hover ring, one border-width wide.
    {
      declaration:
        'box-shadow: 0 0 0 var(--cinder-border-width) var(--cinder-border-control-hover);',
      category: 'hairline',
    },
  ],
  'components/color-swatch-picker/src/components/color-swatch-picker/color-swatch-picker.css': [
    // The ring drawn over each swatch colour, one border-width wide.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
  ],
  // The hue and alpha rails' hover edge: a 1px ring outside the rail, drawn where a border would be.
  // The preview swatch's edge: a 1px ring inside it, so a color close to the page still has an outline.
  'components/color-picker/src/components/color-picker/color-picker.css': [
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
    {
      declaration: 'box-shadow: 0 0 0 var(--cinder-border-width) var(--cinder-border-strong);',
      category: 'hairline',
    },
  ],
  'components/data-grid/src/components/data-grid/data-grid.css': [
    {
      declaration: '--_cinder-data-grid-pin-edge-start: inset -1px 0 0 var(--cinder-border);',
      category: 'hairline',
    },
    {
      declaration: '--_cinder-data-grid-pin-edge-end: inset 1px 0 0 var(--cinder-border);',
      category: 'hairline',
    },
  ],
  'components/card/src/components/card/card.css': [
    // The card's edge drawn as a ring one border-width wide, so a shadowed card keeps an edge in dark.
    {
      declaration:
        '--_cinder-card-edge-ring: 0 0 0 var(--cinder-border-width) var(--cinder-border-muted);',
      category: 'hairline',
    },
  ],
  'components/map-marker/src/components/map-marker/map-marker.css': [
    // The ring around a marker and around a cluster, each one border-width wide.
    {
      declaration: '0 0 0 var(--cinder-border-width) var(--cinder-border-contrast),',
      category: 'hairline',
      occurrences: 2,
    },
  ],
  'components/multi-select/src/components/multi-select/multi-select.css': [
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'multi-select sheet grabber',
    },
  ],
  'components/scroll-area/src/components/scroll-area/scroll-area.css': [
    // The viewport's inner edge, one border-width wide.
    {
      declaration: 'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-muted);',
      category: 'hairline',
    },
  ],
  'components/editor/src/lib/components/diff-viewer/diff-viewer.svelte': [
    {
      declaration: 'scrollbar-color: var(--cinder-border-control) transparent;',
      category: 'area',
      audit: 'diff-viewer scrollbar',
    },
  ],
  'components/editor/src/lib/components/diff-viewer/diff-line.svelte': [
    // A line's inner edge, one border-width wide.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control);',
      category: 'hairline',
    },
  ],
  'components/error-state/src/components/error-state/error-state.css': [
    // A neutral bordered row draws its box in the muted hairline a list row uses. The alias feeds
    // `border-color` on the row, a 1px edge, so it is no fill (COR-2534).
    { declaration: '--_cinder-error-state-edge: var(--cinder-border-muted);', category: 'alias' },
  ],
  'components/divider/src/components/divider/divider.css': [
    // The plain divider and each line segment beside a divider's content are both a
    // border-width-tall rule, so both occurrences of each tone are hairlines.
    {
      declaration: 'background-color: var(--cinder-border-muted);',
      category: 'hairline',
      occurrences: 2,
    },
    {
      declaration: 'background-color: var(--cinder-border-strong);',
      category: 'hairline',
      occurrences: 2,
    },
  ],
  'components/command-palette/src/components/command-palette/command-palette.css': [
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'command-palette',
    },
  ],
  'components/inspector/src/components/inspector-row/inspector-row.css': [
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'inspector-row',
    },
  ],
  'components/modal/src/components/modal/modal.css': [
    { declaration: 'background: var(--cinder-border-contrast);', category: 'area', audit: 'modal' },
  ],
  'components/drawer/src/components/drawer/drawer.css': [
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'drawer',
    },
  ],
  'components/feed/src/components/feed-boundary/feed-boundary.css': [
    // The rule's colour is carried in a custom property that a tone can override; the painted
    // line is one border-width tall.
    { declaration: '--_cinder-feed-boundary-rule: var(--cinder-border);', category: 'hairline' },
  ],
  'components/map-legend/src/components/map-legend/map-legend.css': [
    {
      declaration: 'background: var(--cinder-border-control);',
      category: 'area',
      audit: 'map-legend cluster dot',
    },
    // The ring around a legend swatch, one border-width wide.
    {
      declaration: '0 0 0 var(--cinder-border-width) var(--cinder-border-contrast),',
      category: 'hairline',
    },
  ],
  'components/qr-code/src/components/qr-code/qr-code.css': [
    // The tile's outer edge: a ring one border-width wide outside the box.
    {
      declaration: 'box-shadow: 0 0 0 var(--cinder-border-width) var(--cinder-border-strong);',
      category: 'hairline',
    },
  ],
  'components/theme-switch/src/components/theme-switch/theme-switch.css': [
    // The selected system thumb's inner ring, one border-width wide.
    {
      declaration: 'inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
    // The locked thumb's ring, one border-width wide, so a locked selection reads against its track.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
  ],
  'components/carousel/src/components/carousel/carousel.css': [
    {
      declaration: 'background: var(--cinder-border-control);',
      category: 'area',
      audit: 'carousel inactive dot',
    },
  ],
  'components/feed/src/components/feed-event/feed-event.css': [
    // The rail joining one event's dot to the next: one border-width wide.
    { declaration: 'background: var(--cinder-border-strong);', category: 'hairline' },
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'feed-event',
    },
  ],
  // The grabber bar on a docked sheet: a 4px pill, so the tier's alpha shows over its area.
  'components/dropdown/src/components/dropdown/dropdown.css': [
    // The pill is drawn in an opaque band as a bar and two rounded ends, over the raised surface.
    // The served sheet (COR-3654) paints the same pill, where one more line of it wraps.
    {
      declaration: 'var(--cinder-border-contrast) 0.125rem,',
      category: 'area',
      audit: 'dropdown sheet grabber',
      occurrences: 3,
    },
    {
      declaration:
        'radial-gradient(circle at 0 50%, var(--cinder-border-contrast) 0.125rem, transparent 0.14rem)',
      category: 'area',
      audit: 'dropdown sheet grabber',
    },
    {
      declaration:
        'linear-gradient(var(--cinder-border-contrast) 0 0) center / 2rem 0.25rem no-repeat,',
      category: 'area',
      audit: 'dropdown sheet grabber',
      occurrences: 2,
    },
  ],
  // The 2px track a mega menu's accent indicator runs along.
  'components/mega-menu/src/components/mega-menu/mega-menu.css': [
    {
      declaration: 'background: var(--cinder-border-muted);',
      category: 'area',
      audit: 'mega-menu',
    },
  ],
  // The ring that, with the shadow, lifts a dragged item; one border-width wide.
  'components/sortable-list/src/components/sortable-list/sortable-list.css': [
    {
      declaration: '0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
  ],
  // The grid's dividers are this fill showing through 1px gaps that the opaque cells cover.
  'components/statistic/src/components/statistic-group/statistic-group.css': [
    { declaration: 'background: var(--cinder-border);', category: 'occlusion' },
  ],
  // The track's edge and the legend swatch's edge, each one border-width wide.
  'components/meter/src/components/meter/meter.css': [
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control);',
      category: 'hairline',
    },
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-strong);',
      category: 'hairline',
    },
  ],
  'components/kbd/src/components/kbd/kbd.css': [
    {
      declaration:
        'box-shadow: inset 0 calc(var(--cinder-border-width) * -1) 0 var(--cinder-border-muted);',
      category: 'hairline',
    },
  ],
  'components/media-player/src/components/_internal/media-controls.css': [
    {
      declaration: 'background-color: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'media-controls',
    },
  ],
  'components/parameter-field/src/components/parameter-field/parameter-field.css': [
    // CIN-603 moved this from `border.muted` to the 3:1 tier, now `border.contrast`.
    {
      declaration: 'background: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'parameter-field',
    },
  ],
  'components/rating/src/components/rating/rating.css': [
    {
      declaration: '--_cinder-rating-empty: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'rating',
    },
  ],
  'components/resizable-panels/src/components/resizable-panels/resizable-panels.css': [
    // The divider line the whole length of the handle, one border-width thick.
    { declaration: 'background: var(--cinder-border);', category: 'hairline' },
    {
      declaration: 'color: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'resizable-panels',
    },
  ],
  'components/run-step-timeline/src/components/run-step-timeline/run-step-timeline.css': [
    // The item's connector and the rail-through segment past a nested row: both 1px wide.
    {
      declaration: 'background: var(--cinder-border-muted);',
      category: 'hairline',
      occurrences: 2,
    },
    {
      declaration: '--_cinder-rst-marker-color: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'run-step-timeline',
    },
  ],
  'components/attempts-indicator/src/components/attempts-indicator/attempts-indicator.css': [
    // The inner edge of an empty segment, one border-width wide.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);',
      category: 'hairline',
    },
  ],
  'components/segmented-control/src/components/segmented-control/segmented-control.css': [
    // Selected and pressed pills draw this as their edge unless a host turns it off.
    {
      declaration: 'var(--_cinder-segmented-control-pill-edge, var(--cinder-border-contrast));',
      category: 'hairline',
      occurrences: 2,
    },
    // Keyboard focus moves the selection edge inside the focus ring.
    {
      declaration: 'var(--_cinder-segmented-control-pill-edge, var(--cinder-border-contrast))',
      category: 'hairline',
    },
    // A detached option's one-border-width edge, wrapped onto the border's second line.
    {
      declaration: 'var(--_cinder-segmented-control-option-edge, var(--cinder-border-control));',
      category: 'hairline',
    },
    // The resting track's inner edge, one border-width wide.
    {
      declaration: 'inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control)',
      category: 'hairline',
    },
  ],
  'components/parameter-field/src/components/transfer-curve/transfer-curve.css': [
    // The grid scales with the SVG viewBox, so its stroke can exceed one CSS pixel.
    {
      declaration: 'stroke: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'transfer-curve grid',
    },
  ],
  'components/routing-diagram/src/components/routing-diagram/routing-diagram.css': [
    // One-pixel rules connect the serial stages to the input and output.
    { declaration: 'background: var(--cinder-border-control);', category: 'hairline' },
  ],
  'components/slider/src/components/knob/knob.css': [
    // The inactive arc is four SVG units wide. The active arc and pointer carry the value.
    { declaration: 'stroke: var(--cinder-border-control);', category: 'area', audit: 'knob track' },
  ],
  'components/slider/src/components/slider/slider.css': [
    {
      declaration: 'background: var(--cinder-border-control);',
      category: 'area',
      audit: 'slider track',
    },
    {
      declaration: 'background: var(--cinder-border-contrast, currentColor);',
      category: 'area',
      audit: 'slider',
    },
  ],
  'components/status-dot/src/components/status-dot/status-dot.css': [
    {
      declaration: '--cinder-status-dot-color: var(--cinder-border-contrast);',
      category: 'area',
      audit: 'status-dot',
    },
  ],
  'components/steps/src/components/steps/steps.css': [
    // The connector line between steps, in the control tier because a pending line is state.
    { declaration: 'background: var(--cinder-border-control);', category: 'hairline' },
    // The 1px inset edge of a checklist's upcoming step marker, a circle's own border (COR-2489),
    // and the same edge on the default variant's upcoming marker.
    {
      declaration:
        'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control);',
      category: 'hairline',
      occurrences: 2,
    },
  ],
  'components/timeline/src/components/timeline/timeline.css': [
    { declaration: 'background: var(--cinder-border-muted);', category: 'hairline' },
  ],
  'components/foundation/src/styles/components/_row-item.css': [
    { declaration: 'background: var(--cinder-border-muted);', category: 'hairline' },
  ],
  // The page hairline (COR-2697): the structural border on the white light page, transparent in
  // dark. Every reader paints it as a border colour, on the GroupedList group, Inspector group,
  // ListDetail panel, Sidebar and Steps edges, so it inherits the border case.
  'components/foundation/src/styles/foundation.css': [
    {
      declaration: '--_cinder-page-edge: light-dark(var(--cinder-border), transparent);',
      category: 'alias',
    },
  ],
  // The article and Markdown rules hand three border shorthands to a `border` declaration, and
  // the last is the 1px inset shadow under a `kbd`.
  'components/foundation/src/styles/utilities.css': [
    {
      declaration: '--_cinder-prose-rule-border: 0.375rem dotted var(--cinder-border-strong);',
      category: 'alias',
    },
    {
      declaration:
        '--_cinder-prose-box-border: var(--cinder-border-width) solid var(--cinder-border);',
      category: 'alias',
    },
    {
      declaration:
        '--_cinder-prose-key-border: var(--cinder-border-width) solid var(--cinder-border);',
      category: 'alias',
    },
    { declaration: 'var(--cinder-border-muted);', category: 'hairline' },
  ],
  'components/editor/src/lib/components/markdown-editor/editor-toolbar/toolbar-separator.svelte': [
    { declaration: 'background: var(--cinder-border);', category: 'hairline' },
  ],
  'components/editor/src/lib/components/review-editor/review-editor-controls.svelte': [
    { declaration: 'background: var(--cinder-border);', category: 'hairline' },
  ],
};

/**
 * Whether `error` says the path is gone. Another test in a parallel task briefly writes and
 * deletes fixture files in these trees (core's `components.test.ts`), so a file listed a moment ago
 * can be absent by the time it is read.
 */
function isVanished(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** The text of a file, or `undefined` when it vanished since it was listed. */
function readIfPresent(path: string, read: typeof readFileSync = readFileSync): string | undefined {
  try {
    return read(path, 'utf8');
  } catch (error) {
    if (isVanished(error)) return undefined;
    throw error;
  }
}

function styleFiles(directory: string, statEntry: typeof statSync = statSync): string[] {
  const found: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch (error) {
    if (isVanished(error)) return found;
    throw error;
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue;
    const path = join(directory, entry);
    const stats = statEntry(path, { throwIfNoEntry: false });
    // An entry that vanished between the listing and the stat is not a site.
    if (stats === undefined) continue;
    if (stats.isDirectory()) {
      found.push(...styleFiles(path, statEntry));
      continue;
    }
    // A documentation example is not the shipped component surface (translucent-border-seams.md
    // leaves the hatched placeholders in them as authored), so it is not a site to classify.
    if (path.endsWith('.example.svelte')) continue;
    if (path.endsWith('.css') || path.endsWith('.svelte')) found.push(path);
  }
  return found;
}

/**
 * Every tier reference in `source` that is not the value of a `border*` or
 * `outline*` declaration, as trimmed declaration text.
 *
 * Split on `;` rather than by line so an inline `style="…; border: 1px solid
 * var(--cinder-border-muted)"` on markup is read the same way as a rule in a
 * `<style>` block.
 */
function tierUseFromFragment(line: string, fragment: string): string | undefined {
  if (!TIER_REFERENCE.test(fragment)) return undefined;
  const attribute = fragment.lastIndexOf('="');
  const trimmed = (attribute === -1 ? fragment : fragment.slice(attribute + 2)).trim();
  const colon = trimmed.indexOf(':');
  const property = colon === -1 ? '' : trimmed.slice(0, colon).trim();
  if (BORDER_PROPERTY.test(property)) return undefined;
  return line.includes(`${trimmed};`) ? `${trimmed};` : trimmed;
}

function tierUses(source: string): string[] {
  const uses: string[] = [];
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();
    if (!TIER_REFERENCE.test(line)) continue;
    // A tier named in prose is not a use.
    if (line.startsWith('*') || line.startsWith('//') || line.startsWith('/*')) continue;
    for (const fragment of line.split(';')) {
      const use = tierUseFromFragment(line, fragment);
      if (use !== undefined) uses.push(use);
    }
  }
  return uses;
}

/**
 * Every use site in the repository, as `[relativePath, declaration]`.
 *
 * Memoised: every test in this file needs the whole list, and the walk reads
 * ~250 `.css` and `.svelte` files across six workspace roots. The filesystem
 * does not change during a run.
 */
let cachedUseSites: Array<readonly [string, string]> | undefined;

export function allUseSites(): Array<readonly [string, string]> {
  return (cachedUseSites ??= scanUseSites());
}

function scanUseSites(): Array<readonly [string, string]> {
  const sites: Array<readonly [string, string]> = [];
  for (const [root, canonicalRoot] of SCAN_ROOTS) {
    const absoluteRoot = join(REPOSITORY_ROOT, root);
    if (!statSync(absoluteRoot, { throwIfNoEntry: false })) continue;
    for (const path of styleFiles(absoluteRoot)) {
      if (path.endsWith(GENERATED)) continue;
      const relativePath = relative(REPOSITORY_ROOT, path).replace(root, canonicalRoot);
      const source = readIfPresent(path);
      if (source === undefined) continue;
      for (const use of tierUses(source)) sites.push([relativePath, use]);
    }
  }
  return sites;
}

export function classify(file: string, declaration: string): Classification | undefined {
  const listed = CLASSIFIED[file]?.find((entry) => entry.declaration === declaration);
  if (listed !== undefined) return listed;
  return undefined;
}

describe('CIN-245: structural border tiers used outside a border declaration', () => {
  test('a tier under an element opacity is classified', () => {
    // A fractional element `opacity` multiplies the tier's own alpha, so
    // composing the tier compounds with it rather than replacing an opaque
    // value. That matters for EVERY tier declaration, not only the borders the
    // scan above exempts -- an area fill under an opacity is measured wrong by
    // the audit unless the opacity is folded in. Both shapes are here:
    // SortableList's `border.muted` outline under `opacity: 0.4` (40% effective
    // ink to 7.6%), and Slider's tick, a `border.contrast` FILL under
    // `opacity: 0.6`, whose real contrast is ~1.9 rather than the 3.1-3.6 the
    // tier measures undiluted.
    //
    // This is meant to catch the same-rule shape only. The disabled Button was its cross-file
    // example until COR-2303 removed the shared disabled opacity from `foundation.css`; a disabled
    // state is now repainted with colour tokens, so no compound is left for the computed audit
    // (`components/core/browser/tests/border-tier-computed-audit.playwright.ts`) to prove there.
    const offenders: string[] = [];
    for (const [root, canonicalRoot] of SCAN_ROOTS) {
      const absoluteRoot = join(REPOSITORY_ROOT, root);
      if (!statSync(absoluteRoot, { throwIfNoEntry: false })) continue;
      for (const path of styleFiles(absoluteRoot)) {
        if (path.endsWith(GENERATED)) continue;
        const source = readIfPresent(path);
        if (source === undefined) continue;
        // Rule bodies, roughly: everything between a `{` and the next `}`.
        for (const block of source.split('}')) {
          const body = block.slice(block.lastIndexOf('{') + 1);
          // A FRACTIONAL resting opacity. `opacity: 0` is the entry state of
          // an animated overlay -- HoverCard, Popover, Modal, CommandPalette
          // all declare it and all resolve to 1 once open -- and `opacity: 1`
          // multiplies by nothing.
          if (!/(?:^|[;\s])opacity\s*:\s*0?\.\d+\s*(?:;|$)/.test(body)) continue;
          for (const rawFragment of body.split(';')) {
            const fragment = rawFragment.trim();
            if (!TIER_REFERENCE.test(fragment)) continue;
            const site = `${relative(REPOSITORY_ROOT, path).replace(root, canonicalRoot)}  ${fragment};`;
            if (!OPACITY_COMPOUNDED.includes(site)) offenders.push(site);
          }
        }
      }
    }
    expect(
      offenders,
      'A structural tier is used as a border or outline in a rule that also sets `opacity`. ' +
        "Element opacity multiplies the tier's own alpha, so this is not the plain border case " +
        'the scan above exempts -- record it here and give its effective contrast in the seam ' +
        'audit.',
    ).toEqual([]);
  });
});

describe('a file that vanishes while the scan runs', () => {
  const enoent = (path: string) =>
    Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
      code: 'ENOENT',
    });

  test('is skipped when it is gone between the listing and the stat', () => {
    const directory = mkdtempSync(join(tmpdir(), 'border-tier-vanish-'));
    try {
      writeFileSync(join(directory, 'kept.css'), '.a {}');
      writeFileSync(join(directory, 'gone.css'), '.b {}');
      // The listing names both files; the second is deleted before it is statted.
      const statAfterDeletion = ((path: string, options: { throwIfNoEntry: false }) => {
        if (path.endsWith('gone.css')) rmSync(path);
        return statSync(path, options);
      }) as typeof statSync;

      expect(styleFiles(directory, statAfterDeletion)).toEqual([join(directory, 'kept.css')]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('is skipped when it is gone between the stat and the read, and any other failure throws', () => {
    const gone = ((path: string) => {
      throw enoent(path);
    }) as typeof readFileSync;
    const denied = (() => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    }) as typeof readFileSync;

    expect(readIfPresent('/never/there.css', gone)).toBeUndefined();
    expect(() => readIfPresent('/never/there.css', denied)).toThrow('EACCES');
  });
});
