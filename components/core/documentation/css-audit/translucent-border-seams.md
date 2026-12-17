# Translucent border seams

CIN-245 made the neutral border tiers alpha steps over one polarity-aware ink (`--cinder-border-ink`) instead of opaque per-arm colors. There are now five of them, doing two jobs (below). That change is invisible almost everywhere, because an alpha border painted once over a surface is just a color. It becomes visible in exactly one situation: when two of those borders land on the **same pixel**. Two 48% inks stacked resolve to 73%, not 48%, and the seam reads darker (or lighter, in dark mode) than every other edge in the component.

This audit names every place in the repository where that can happen, and says for each whether the overlap was removed, does not actually exist, or is intentional.

Two things are _not_ on this list, deliberately:

- **Adjacent borders.** Two elements sitting side by side, each with its own 1px edge, produce a 2px line — but each layer composites over its own backdrop, so neither is diluted by the other. That was already a 2px line before this change and it still is. Only genuine overlap stacks alpha.
- **`border-collapse: collapse`.** Collapsed borders resolve to one painted edge by definition, so there is nothing to stack. `Table` and `JsonSchemaEditor` are covered by this.

## Two jobs, five tiers

A neutral border does one of three jobs.

A **structural edge** separates regions or outlines a container. The region is already identified by its surface and its content, so the edge only has to be perceptible, and the quieter it is the calmer a dense screen reads. WCAG 1.4.11 does not apply to it.

A **control boundary** is the edge of something you can type into, check, or press. It reads heavier than any structural edge, so a control still looks like the interactive thing, but it is quiet at rest: the owner decided on 2026-11-11, from a side-by-side of a form, that a 3:1 edge on every field and button was too heavy, reversing COR-1814. A control is also identified by its fill, its label, and its focus ring. When a person asks for more contrast (`prefers-contrast: more`), the control boundary becomes the contrast tier.

A **contrast-tier** edge or fill clears WCAG 1.4.11's 3:1 against whatever it sits on. It is the control boundary under `prefers-contrast: more`, and it is what a neutral indicator with no other boundary is drawn in at all times: a toggle's off track, a slider tick, a drag handle, a drop placeholder, a pending marker. Remove it and the thing disappears into the page.

Until this change one tier, `--cinder-border` at 48%, did both jobs. It was heavy enough for an input, which made every card, table, and dialog edge as loud as an input. The tiers are now split:

| Tier | Alpha | Job | Gate |
| --- | --- | --- | --- |
| `--cinder-border-muted` | 5% | Interior dividers: row and cell rules, tab-list rules, the Divider component | Perceptible (1.06:1) and below `border.control` |
| `--cinder-border` | 9% | Container outer edges: Card, Modal, Drawer, Popover, Feed log, DataTable, PayloadInspector, StatisticGroup, Toast, Sidebar, PageHeader | Perceptible (1.14:1) and below `border.control` |
| `--cinder-border-strong` | 15% | Emphasized structure: containers and dividers that need more weight than `border` | Perceptible (1.3:1) and below `border.control` |
| `--cinder-border-control` | 32% | Control boundaries at rest: text fields (through `--cinder-control-border`) and bordered buttons | Keeps its weight (2.03:1 light, 2.79:1 dark), above every structural tier and below `border.contrast` |
| `--cinder-border-control-hover` | 42% | The hovered control boundary | Keeps its weight (2.65:1 light, 4.01:1 dark) |
| `--cinder-border-contrast` | 48% (dark: opaque `oklch(56% .05 248)`) | The control boundary under `prefers-contrast: more`, the unchecked Checkbox box and unselected Radio ring, and any neutral indicator that is the only outline or fill of something | WCAG 1.4.11, 3:1 on all four surfaces in both themes |
| `--cinder-border-contrast-hover` | 58% | The hovered form of the contrast tier | WCAG 1.4.11 |

`check-token-contrast-borders.test.ts` asserts every row of that table, including the hierarchy: no structural tier may read heavier than `border.control` on any surface, so the two jobs cannot swap places in a later retune.

### Choosing a tier

- Is it the edge of a control that also has a fill, a label inside it, or a shape of its own (a text field, a select, a legend toggle, a dropzone)? Use `--cinder-border-control`, or the control frame (`--cinder-control-border`) for a text-entry control, and hover to `--cinder-border-control-hover`. Never dilute it with an element `opacity`.
- Is it a control that is nothing but its edge (an unchecked check box, an unselected radio ring), or an indicator that is the only outline or fill of something (a slider tick, a resize handle, a drop placeholder, a toggle's off track, a pending ring, a selected segment's ring)? Use `--cinder-border-contrast`, which clears 3:1, and never `--cinder-border-control`, which no longer does.
- Is it a bordered button, or a button-like chip (preset chips, copy buttons, Chat action, jump, and edit-cancel buttons, dashed "add" buttons)? It is a control, so it rests on `--cinder-border-control` (the secondary Button through `--cinder-button-border`). A Cinder toggle Chip and the default `soft` Button are filled with no edge instead (COR-2312). The structural tiers are faint enough after COR-1552 that `--cinder-border-strong` would make a button's edge read like a card's.
- Is it the outer edge of a container? Use `--cinder-border`.
- Is it a rule between siblings inside a container, a table rule, or a tab-list rule? Use `--cinder-border-muted`.
- Is it tinted by a status? Use `--cinder-status-*-border`, never `--cinder-status-*-solid`; an active or racing accent edge uses `--cinder-accent-border`. The one exception is the invalid control edge, which reaches the danger fill through `--cinder-control-border-invalid` because on an invalid field it is the control boundary and has to keep clearing 3:1.

## Candidate seams, and what each turned out to be

The headline result: **nothing in the repository stacks translucent border ink.** Every candidate below either draws one edge per seam or occludes the edge underneath with an opaque fill. Each is recorded anyway, because "we looked and it was fine" is only useful if the next person can see what was looked at.

### HoverCard arrow — occlusion, not composition

`hover-card.css` centers a rotated square **on** the panel edge, with borders on its two outward-facing sides. Half the square sits inside the panel, directly over the panel's own border — which looks like the textbook overlap case.

It is not, because the square carries `background: inherit`, which resolves to the panel's opaque `--cinder-surface-raised`. The panel's border is _hidden_ under the arrow, not composited with it, so the two inks never sum. That was already true when both were opaque; making the border translucent does not change it.

**Not just reasoned — verified.** [CIN-606](https://linear.app/lost-gradient/issue/CIN-606)'s premise named "HoverCard and Tooltip at minimum" as candidates for the same bug as Popover's arrow; neither actually is. `background: inherit` forces HoverCard's arrow to inherit the (non-inherited-by-default) `background` shorthand from its ancestor, which resolves to the panel's opaque `surface-raised` — confirmed by the same pixel probe that covers Popover (`popover-arrow-surface-parity.playwright.ts`): its arrow reads an IDENTICAL pixel across all three backdrop surfaces, proving the backdrop never reaches it. (The sample point is the upper quarter of the arrow's bounding box, not its center: the un-rotated square is deliberately centered ON the panel edge, so the diamond's geometric center sits exactly on that edge too and can read the panel's own fill underneath rather than the arrow's own paint — a gap in the first draft of this probe, caught in review and confirmed by forcing `background: transparent` on the arrow, which the corrected sample point now fails against and the original center-point sample did not.) Tooltip has no arrow construction at all — no `arrow` class, no CSS-triangle rule anywhere in `tooltip.css`/`tooltip.svelte` — confirmed by asserting `.cinder-tooltip__arrow` has zero matches while a real Tooltip is open. Neither needed a change.

### Popover arrow — one layer of ink

`popover.css` builds its arrow with the CSS-triangle technique. **Before [CIN-606](https://linear.app/lost-gradient/issue/CIN-606)**, that was an 8px triangle in `var(--cinder-border)` with a 7px `--cinder-surface-raised` triangle laid over it, leaving a ~1px rim — one visible layer, not two, so there was no alpha stacking. But the rim and the panel border no longer composited over the same thing, which was a real regression: `background-clip` defaults to `border-box`, so the panel's own `--cinder-surface-raised` paints _underneath_ its translucent border, while the arrow's outer triangle was a zero-size box with borders and no background of its own, painting straight onto whatever the popover floated over. While both tokens were opaque the two edges rendered identically regardless of backdrop; once `--cinder-border` became 48% alpha they diverged whenever that backdrop was not `surface-raised`.

Measured with a probe carrying both (pre-fix) constructions over `surface-inset`:

| arm   | panel border       | arrow rim (pre-fix) |
| ----- | ------------------ | ------------------- |
| light | `rgb(141,144,148)` | `rgb(133,137,143)`  |
| dark  | `rgb(95,124,152)`  | `rgb(85,104,127)`   |

The light arm's difference was slight; the dark arm's was visible, because the dark surface ramp spans L 0.11–0.28 and the two edges were compositing over opposite ends of it.

**Shipped fix.** The arrow now gets its own backdrop rather than the panel changing how it paints. An element's own background/border always paints before its own `::before`/`::after`, so the three layers are built in that fixed order: the arrow's OWN border is now the opaque `surface-raised` backdrop (previously the translucent rim color); a new `::before` repeats the exact same triangle in the translucent `--cinder-border` ink, compositing over that backdrop; the existing `::after` (the opaque 7px inner triangle) is unchanged and still covers the middle, leaving only the outer ~2px rim visible — now backed by `surface-raised` in every placement, matching the panel edge on every backdrop instead of only on `surface-raised` itself. The panel's own rendering is untouched.

The `::before` triangle's `left`/`top` offset needed a second correction, also caught in review: the containing block for an absolutely positioned pseudo-element of a zero-size (`width:0`/`height:0`) parent is a POINT at that parent's _padding_ edge, not its border-box origin — and that point is inset from the parent's own top-left corner by the parent's own border widths (8px here). `left: 0`/`top: 0` therefore started the repeated triangle 8px off from the outer triangle it's meant to sit on top of; each placement now offsets by `-8px` on whichever axis that parent's own border adds the inset, canceling it back to 0. Confirmed empirically with a `border-bottom-color: red !important` override that mapped the pseudo- element's true rendered position pixel-by-pixel against the outer triangle's bounding box.

Asserted by a Playwright pixel probe (`testing/browser-fixtures/tests/popover-arrow-surface-parity.playwright.ts`) rather than by eye: it floats a real Popover over `surface-inset`, `surface-canvas`, and `surface` in both arms and reads the actual rendered pixels at the panel's border and the two slanted edges of the arrow's rim (scanned as separate left/right regions, not one — a single region spanning the whole triangle is exactly as wide as a coincidentally-misplaced repeated triangle, so it can still contain half the wrong-colored rim and pass; this was caught by reverting only the offset fix above and watching the original whole- region version pass anyway). The probe runs at `deviceScaleFactor: 2`: at 1x, the ~2-CSS-px rim never owns a whole device pixel, so every sampled pixel is a partial-coverage blend of the rim color with whatever's behind it and no absolute-color tolerance can admit that correct rendering without also admitting the bug (confirmed by running the pre-2x version of this probe against the genuine, unfixed `origin/main` construction, where it passed). At 2x the rim has an interior at full strength, measured at an exact 0-per-channel gap to the panel border on the corrected construction, so the assertion combines a tight (5) absolute ceiling with a backdrop-to-backdrop stability check. Proven against three separate, individually-reverted defects: the `origin/main` construction above (a correctly discriminating ~8–25-per-channel gap, matching the table), the `::before` offset bug on its own (~90–98-per-channel gap), and the HoverCard sample point (see above).

An earlier draft of this section claimed the rim "composites against the page canvas the arrow floats over, the same way the panel's own border does". The first half was right and the second was not, which is exactly what hid this.

### ButtonGroup — already solved, and better now

`button-group.css` zeroes **both** borders that meet at each junction and paints a single `::before` seam in `var(--cinder-border)`. That was done to stop a bordered variant doubling with the next item's edge, and it means the seam is a single layer of ink sitting directly on the surface. No change needed.

### PermissionMatrix — single edge per seam

`border-collapse: separate` with `border-spacing: 0`, but cells carry only `border-block-end` and `border-inline-end`, so interior seams get one border each. The last row and column sit adjacent to the container's own `border`, which is a pre-existing 2px edge, not a stack.

### The `:not(:first-child)` divider family — single edge per seam

`DescriptionList`, `SegmentedControl`, `SourceDiffViewer`, `StatisticGroup`, `Footer`, `Toolbar`, `Feed`, `FeedBoundary`, `FeedEvent`, `RunStepTimeline`, `Timeline`, and the shared `_row-item.css` all draw interior dividers as one edge on one of the two adjacent elements (or as a pseudo-element rail). Review keeps this the house idiom. None of them stack.

## Border tokens used as fills

Most `background: var(--cinder-border*)` sites in the repository are 1px rules — a divider drawn as a filled element rather than as a border. Alpha behaves identically there, because the rule sits directly on one surface. The hairline sites are `divider`, `steps` (connector), `timeline`, `run-step-timeline`, `feed-boundary`, `feed-event` (connector line), `button-group` (the `:not(:first-child)` seam), and the shared `_row-item` rule.

`statistic-group`'s `shared-borders` variant is a near-miss worth naming: it paints `--cinder-border` across the whole root, but the children paint over it with their own surface, so only the 1px grid gaps survive. The result is a hairline; the declaration is not.

Three sites put a tier in an **inset `box-shadow`** on an edge that also carries a tier border, which is the nearest thing in the repository to the double-border problem: `kbd` (a `border.control` border on every edge plus a `border.muted` inset line along the bottom) and `data-grid`'s pinned columns (a `border.muted` `border-inline-end` plus a `border.control` pin shadow on that same edge). `steps`' skipped marker uses an inset ring with no border under it.

They do not stack. An inset shadow is clipped to the padding box, so it lands on the pixel _beside_ the border rather than on it. Measured rather than reasoned — a probe carrying the Kbd recipe reads two distinct rows at the bottom edge:

```
y=18  rgb(210,211,213)   the inset border.muted line, 19% ink on surface-raised
y=19  rgb(141,144,148)   the control border as measured then, 48% ink (now the `border.contrast` value)
```

A stacked pair would have produced a single row at their combined weight. The edge is 2px of two different weights, which is what it was before the tiers were composed — both layers simply track the surface now.

Nineteen sites (twenty declarations: the ColorField hatch has two stops) are a real area rather than a hairline. All of them carry their tier's alpha over whatever surface is behind them, and each of the three times this list was wrong, it was wrong the same way — the sweep only found sites shaped like the ones it had already found. One is outside `@lostgradient/cinder` (Chat's busy dot), and two never appear in a stylesheet at all: the Toggle track pair reaches the page as a corpus alias, through the generated token stylesheet. Every one of them is the only visible shape of an indicator, so since the two-job split every one is on a control tier.

| site | tier | how it is painted |
| --- | --- | --- |
| `toggle` track (light arm) | `border.contrast` (was `border.muted`) | the full track |
| `toggle` track hover (light arm) | `border.contrast.hover` | the full track |
| `parameter-field` rail | `border.contrast` (was `border.muted`, [CIN-603](https://linear.app/lost-gradient/issue/CIN-603)) | 3px wide, full body height |
| `mega-menu` indicator track | `border.muted` (was `border.contrast` after [CIN-603](https://linear.app/lost-gradient/issue/CIN-603); the resting bar read as a heavy dark rule, Loupe audit round two) | 2px tall, under the accent indicator that runs along it |
| `media-controls` progress track | `border.contrast` | 4px tall |
| `spinner` arc track (the SVG arc variant; the ring variant paints it as a border) | `border.contrast` (was `border.control`, 2.88:1 in the dark theme) | a 2px stroke around the full circle, under the arc |
| `drawer` drag-handle pill | `border.contrast` | 36 × 4px |
| `command-palette` sheet grabber | `border.contrast` | 36 × 4px, the same pill the bottom drawer draws |
| `modal` sheet grabber | `border.contrast` | 36 × 4px, the same pill the bottom drawer draws |
| `dropdown sheet grabber` | `border.contrast` | 36 × 4px, the same pill, on a Dropdown docked as a phone sheet |
| `multi-select sheet grabber` | `border.contrast` | 36 × 4px, the same pill, on a MultiSelect docked as a phone sheet (the docked Popover no longer draws one, since it has no drag to offer) |
| `slider` tick | `border.contrast` | 2 × 8px, undiluted — the redundant `opacity: 0.6` was removed ([CIN-603](https://linear.app/lost-gradient/issue/CIN-603)) |
| `color-field` empty hatch | `border.contrast` | a 6px `linear-gradient` repeat across the swatch |
| `feed-event` dot | `border.contrast` (was `border.strong`) | 8 × 8px |
| `status-dot` neutral indicator, and the `pending` hollow ring | `border.contrast` (was `border.strong`) | `--cinder-status-dot-size` |
| `rating` empty star | `border.contrast` (was `border.strong`) | a 1.5rem masked glyph |
| `resizable-panels` grip | `border.contrast` (was `border.strong`) | `color:`, inherited by a child, undiluted — the child's `opacity: 0.5` was removed ([CIN-603](https://linear.app/lost-gradient/issue/CIN-603)) |
| `entry-frame` busy dot (Chat) | `border.contrast` | 8 × 8px |
| `attempts-indicator` filled segment, through `--_cinder-attempts-indicator-fill` | `border.contrast` | a 6px tall segment, one per allowed attempt, over the row or the dialog surface (the empty ones are `surface.inset`) |
| `connection-indicator` reconnecting dot, through `--_cinder-connection-indicator-dot-color` | `border.contrast` | 8 × 8px, still, beside the word "Reconnecting"; the same neutral dot a `status-dot` draws, over the page surface |
| `slider track` | `border.control` | the full unfilled track, a few pixels thick, with the thumb and the filled range drawn over it; the control's own resting boundary, so it reads like a field edge rather than an indicator |
| `carousel inactive dot` | `border.control` | the inactive page dot, a circle of `--_cinder-carousel-dot-size`, beside the active one that is drawn in the accent |
| `diff-viewer scrollbar` (Editor) | `border.control` | the scrollbar thumb, drawn by `scrollbar-color` so a pane cut mid-row always shows that it scrolls |
| `map-legend cluster dot` | `border.control` | 0.375rem circle inside a swatch that already has its own border, so the dot is decoration of a labelled row, never the only cue |
| `inspector-row` switch off track | `border.contrast` | the full 32 × 18px track; it read the control tier through `--cinder-control-border` until the control edge went quiet (2026-11-11) |

The Spinner track was on `border.control` for a few hours on 2026-11-12 and measured 2.88:1 against the dark page surface (white at 32% over `oklch(18.5% 0.012 265)`), so it moved to `border.contrast`: 4.03:1 in the dark theme (the opaque `oklch(56% 0.05 248)` over the same surface) and 3.18:1 in the light theme (20% ink at 48% over `oklch(97.6% 0.007 272)`), computed from the token values.

Four of those do not reach the tier through `background` at all, which is how two earlier passes of this document missed them: `color-field` uses `background-image`, `resizable-panels` uses `color`, and `rating` and `status-dot` hop through a component token (`--_cinder-rating-empty`, `--cinder-status-dot-color`). `status-dot` borrows a border tier because every other status maps to a `*-solid` and neutral has none.

This list is no longer prose that has to be re-derived. `src/styles/border-tier-non-border-uses.test.ts` enumerates every use of a structural tier outside a `border`/`outline` declaration — in `.css` and in `.svelte` `<style>` blocks, across `components/core`, `components/chat`, `components/editor`, and `applications/playground` — requires each to be classified as a hairline, area, mix, occlusion, or alias, and requires every `area` to be named in this document. An unclassified site fails the suite.

It scans the token corpus too, for the case no stylesheet sweep can reach: a component-facing token whose `$value` or `cssRecipe` resolves to a tier, which arrives through the generated `tokens-base.css` rather than through any file a grep would find. That is how the Toggle hover track was missed here until the guard went looking — `toggle.track.off-hover-resting` aliases `border.control` in its light arm, exactly as the resting track aliases `border.muted`.

Against WCAG 1.4.11's 3:1 floor for meaningful non-text graphics, measured across all four surface tokens in both arms:

- **Every area site is on `border.contrast`** (named `border.control` before 2026-11-11, when the control edge went quiet and these fills kept the 3:1 values under the new name) and clears it: 3.15–3.23 light, 3.37–3.65 dark (`border.contrast.hover`, the Toggle hover track: 4.28–4.43 light, 4.24–4.85 dark). Before the two-job split, the `border.strong` areas sat at 58% ink; `border.strong` is now a 32% structural tier (2.04–2.31) that no indicator may use, so they moved to `border.control` rather than following it down.
- **History.** Two of these sites (the ParameterField rail and the MegaMenu indicator track) once filled with `border.muted` and sat below 3:1, and two more (the Slider tick and the ResizablePanels grip) were diluted under 3:1 by an element `opacity`; [CIN-603](https://linear.app/lost-gradient/issue/CIN-603) fixed all four, and `check-token-contrast-border-indicators.test.ts` reads each site's real rule body so a revert fails. The two-job split also lowered `border.muted` to 10% (1.17–1.27:1), which is only acceptable because no area fill uses it any more.

### Toggle track, light arm — intentional, and now the contrast tier

`--cinder-toggle-track-off-resting` aliases `border.control` in its light arm, and its hover aliases `border.control.hover` (the dark arms are independent literals; COR-2312 raised them from 45% and 52% to `oklch(58% 0.02 245)` and `oklch(64% 0.02 245)`, because 45% sat at about 2.2–2.5:1 on the dark surfaces, and the `toggle:track-off:*` contrast pairings now hold the off track to 3:1 in every context). The off track is the only visible shape of the switch, so it is a control boundary in the sense of the two-job split above, and it moved from `border.muted` (a 19%, then 10%, decorative tier) to the 48% control tier: 3.15–3.23:1 on the four surfaces instead of about 1.5:1. Like every tier it tracks the surface underneath it rather than being a fixed grey, so it reads at a near-identical weight on every surface.

## Tier borders under an element opacity

A tier used as a border is normally the intended case and needs no entry here. The exception is an element that also carries a fractional `opacity`: that multiplies the tier's own alpha rather than replacing an opaque value, so composing the tier compounds with it.

**Update (COR-2303).** The disabled states recorded below no longer carry an element `opacity`: a disabled control takes `--cinder-text-disabled` and its disabled surface, so its structural border is undiluted. The entries that say "disabled" are the history of what the fade did, and `disabled-opacity.test.ts` keeps it from coming back.

**This section does not claim to enumerate every such site, and cannot.** Three successive attempts to list them exhaustively were each incomplete, because the tier and the opacity are related by the cascade rather than by proximity in the source. Review of this PR alone turned up five distinct arrangements, none of which a text scan can follow:

| arrangement              | example                                              |
| ------------------------ | ---------------------------------------------------- |
| same rule                | SortableList's drag placeholder                      |
| separate rule, same file | Select's empty state                                 |
| cross-file               | a disabled Button, via `foundation.css`              |
| parent to child          | the ResizablePanels grip                             |
| cross-component          | RunStepTimeline's rewound marker composing StatusDot |
| inside `@keyframes`      | StatusDot's connecting pulse                         |

The arithmetic, at least, is fully determined: effective ink is the tier's alpha times the opacity, so any combination can be read off directly.

|                 | `muted` (19%) | `control` (48%) | `strong` (58%) |
| --------------- | ------------- | --------------- | -------------- |
| `opacity: 0.7`  | 13%           | 34%             | 41%            |
| `opacity: 0.6`  | 11%           | 29%             | 35%            |
| `opacity: 0.55` | 10%           | 26%             | 32%            |
| `opacity: 0.5`  | 10%           | 24%             | 29%            |
| `opacity: 0.4`  | 8%            | 19%             | 23%            |
| `opacity: 0.32` | 6%            | 15%             | 19%            |

What follows is therefore a record of the cases found, not a closed set. The ones that **mattered for a decision** were the handful that are not disabled states, since WCAG exempts disabled controls from the contrast floor outright: the SortableList drop marker, the ResizablePanels grip, the chart legend toggles, and Select's empty state. **[CIN-603](https://linear.app/lost-gradient/issue/CIN-603) resolved all four** — each is marked below with its retuned, undiluted value. The disabled states below are recorded for completeness and remain unretuned by design; they are not defects.

Deriving the full inventory needs computed styles rather than source text, which is [CIN-602](https://linear.app/lost-gradient/issue/CIN-602); every arrangement in the table above collapses into one measurement there.

**SortableList's drag placeholder** — `outline: 2px dashed var(--cinder-border-muted)` under `opacity: 0.4`, so 19% × 0.4 ≈ 7.6% effective ink against 40% before. Its own comment notes the outline is what marks the current drop position.

| dark surface     | before (opaque) | CIN-245 (muted × 0.4) |
| ---------------- | --------------- | --------------------- |
| `surface-inset`  | 1.220           | 1.113                 |
| `surface-canvas` | 1.229           | 1.136                 |
| `surface`        | 1.223           | 1.168                 |
| `surface-raised` | 1.155           | 1.199                 |

**Resolved by CIN-603.** Neither value ever cleared the 3:1 functional floor this drop indicator needs — nothing here was a regression CIN-245 caused, it was ink loss on a value already below the floor. The fix moved the outline to `border.control` and removed the element `opacity` entirely: this box has no other visible content (children are `visibility: hidden`, background and box-shadow are already suppressed), so the opacity was diluting nothing but this outline, and dropping it puts the indicator at `border.control`'s full, undiluted 3.129–3.206 light / 3.338–3.624 dark — the same range quoted for the tier throughout this document.

**ResizablePanels' grip** — the tier and the opacity are on _different elements_. `.cinder-resizable-panels__handle` sets `color: var(--cinder-border-strong)`; its child `.cinder-resizable-panels__handle-line` paints `background: currentColor` at `opacity: 0.5`. So 58% × 0.5 ≈ 29% effective ink, and the dark arm loses:

| surface | light before (opaque) → CIN-245 (strong × 0.5) | dark before (opaque) → CIN-245 (strong × 0.5) |
| --- | --- | --- |
| `surface-inset` | 1.314 → 1.891 | 2.369 → 1.974 |
| `surface-canvas` | 1.356 → 1.904 | 2.400 → 2.042 |
| `surface` | 1.373 → 1.909 | 2.396 → 2.111 |
| `surface-raised` | 1.383 → 1.912 | 2.236 → 2.100 |

This is the grip's only visible affordance, which made it the second site after the SortableList marker where the loss landed on something functional rather than decorative. Neither cleared 3:1 before either.

**Resolved by CIN-603.** The child's `opacity: 0.5` was removed, leaving the line at `border.strong`'s full, undiluted alpha — 4.268–4.444 light, 4.250–4.871 dark, the same range quoted for the tier throughout this document. The hover-state opacity bump (`0.5` → `0.9`) that existed only to partly undo this dilution on hover was removed along with it, since resting is now already at full strength.

**Disabled states.** More of these exist than are listed here; the ones found so far, with the arithmetic from the table above:

- `tree` expand/select buttons — `border.control` × 0.5 → 24%
- `invocation-rule-builder` icon buttons — `border.muted` × 0.4 → 8%
- `chat-history-trigger` — `border.control` × 0.7 → 34%
- `color-picker` preview, via a disabled ancestor — `border.control` × 0.6 → 29%

Three more are measured in full below (`rating`, `media-controls`, `file-upload`), and three share `opacity: 0.6` from `foundation.css`'s shared disabled-visual rule (`foundation.css:315-324`) on top of a `border.muted` tier, so ≈11.4% effective ink against 60%:

- a **Button** — `border-color: var(--cinder-border-muted)` from `button.css`
- a **SegmentedControl**, attached or detached — `border: 1px solid var(--cinder-border-muted)`
- an off **Toggle** — its track resolves through `--cinder-toggle-track-off-resting`, which aliases `border.muted` in the light arm; the dark arm is an independent literal and is untouched, so only the light arm moves here

All three share the same arithmetic, so one table covers them:

| dark surface     | before | after |
| ---------------- | ------ | ----- |
| `surface-inset`  | 1.422  | 1.201 |
| `surface-canvas` | 1.418  | 1.236 |
| `surface`        | 1.384  | 1.282 |
| `surface-raised` | 1.247  | 1.321 |

**Slider's tick** — the one compounded site that was an area fill rather than a border: `background: var(--cinder-border, currentColor)` with `opacity: 0.6` in the same rule, so 48% × 0.6 ≈ 29% effective ink.

| surface          | light | dark (CIN-245, opacity still present) |
| ---------------- | ----- | ------------------------------------- |
| `surface-inset`  | 1.881 | 1.961                                 |
| `surface-canvas` | 1.894 | 2.029                                 |
| `surface`        | 1.900 | 2.099                                 |
| `surface-raised` | 1.903 | 2.089                                 |

That was the figure that mattered for the tick at the time, not the 3.129–3.206 / 3.338–3.624 the tier measures undiluted — an earlier draft of the table above quoted the latter for it, which was wrong. Ticks are a decorative scale marking rather than a control boundary, so 3:1 was never the applicable floor here, but the number needed to be the real one.

**Retuned by CIN-603 anyway.** The `opacity: 0.6` was redundant rather than load-bearing — nothing else in this rule depended on it — so it was removed even though the tick was never required to clear 3:1. It now measures the tier's full undiluted range, 3.129–3.206 light / 3.338–3.624 dark, which the "`border.control` sites clear it" bullet above already covers.

Both light arms improve slightly; only the dark arm loses. Neither was near 1.4.11's 3:1 before — a 40%-opacity ghost and a disabled control are both deliberately faint, and disabled controls are exempt from the contrast floor outright — so this is the same shape as the muted area fills above: a pre-existing sub-floor value that composition moves further down in one arm, recorded rather than silently absorbed. The drop indicator is the one worth revisiting on its own, since it marks a live, functional position.

`border-tier-non-border-uses.test.ts` catches the same-rule shape and claims no more. **Chart legend toggles, series off** — the one separate-rule case that is _not_ a disabled state. AreaChart, BarChart and LineChart each give their legend buttons `border: 1px solid var(--cinder-border)` and then `opacity: 0.55` under `[aria-pressed='false']`, so a toggled-off series shows a 48% × 0.55 ≈ 26% boundary:

| surface | light before (opaque) → CIN-245 (control × 0.55) | dark before (opaque) → CIN-245 (control × 0.55) |
| --- | --- | --- |
| `surface-inset` | 1.200 → 1.774 | 2.152 → 1.818 |
| `surface-canvas` | 1.244 → 1.785 | 2.169 → 1.884 |
| `surface` | 1.263 → 1.790 | 2.148 → 1.955 |
| `surface-raised` | 1.274 → 1.792 | 1.978 → 1.962 |

These are enabled, persistent controls a user presses to toggle a series back on, so WCAG 1.4.11's 3:1 does apply to them — unlike the disabled states below, which are exempt. They did not clear it before either (2.15:1 at best in dark), so this was a pre-existing shortfall pushed further down rather than a floor this change broke, but it belonged with the live affordances rather than with the exempt states.

**Resolved by CIN-603.** A toggled-off series is still an enabled control, so its boundary can't simply be dimmed along with everything else. The fix decouples the dimming from the border: `[aria-pressed='false']` now sets `color`, and the swatch dot gets its own scoped `opacity: 0.55`, leaving the border at `border.control`'s full, undiluted alpha — 3.129–3.206 light, 3.338–3.624 dark. Applied identically across AreaChart, BarChart, and LineChart, which share this rule shape.

The `color` source is `--_cinder-chart-muted` — the same chart-local custom property every other "muted" element in these three files already reads (the series description, axis labels, tick labels) — not the global `--cinder-text-muted` token. An earlier draft of this fix used the global token, which is a theme-consistency regression caught in review: a consumer supplying their own `theme.muted` to color-customize a chart would have that override silently ignored for the one label where a series is toggled off, potentially illegible against a custom chart background the global token was never chosen against. `--_cinder-chart-muted` defaults to `currentColor` (`chart-model-utilities`'s `theme?.muted ?? 'currentColor'`) when no consumer theme is supplied, so with no override the label now reads at full, undimmed contrast — the swatch's own `opacity: 0.55` is what still marks the series as toggled off in that default case.

**StatusDot's connecting pulse** — the opacity lives in a `@keyframes` body, which is a fifth arrangement the scan cannot reach. With `status="neutral" connectionState="connecting"` the indicator resolves to `border.strong` and `cinder-status-dot-pulse` animates it to `opacity: 0.3` at the midpoint, so 58% × 0.3 ≈ 17% ink there — dark `surface-inset` 1.534 → 1.393, light 1.174 → 1.439.

This is a transient trough rather than a resting value: the animation spends most of its cycle nearer `opacity: 1`, where the undiluted StatusDot row in the area table applies. Recorded so that row is not read as covering every state of the component.

**Chat's rollback preview** — the faintest of the compounded states, and an ancestor/child pair in the Chat workspace rather than in `@lostgradient/cinder`. When a rollback confirmation marks later messages as discarded, `chat-message.svelte:501-504` puts `opacity: 0.32` (and `saturate(0.35)`) on the wrapper, while the assistant bubble inside it draws `border: 1px solid var(--cinder-border-muted)`. That is 19% × 0.32 ≈ 6% ink — dark `surface-inset` 1.158 → 1.085; the light arm improves slightly, 1.079 → 1.129.

Recorded rather than flagged. This state exists to show content that is about to be thrown away: it is deliberately ghosted, desaturated, and `pointer-events: none`, so it is neither an interactive control nor an indicator carrying information the user must read. Its boundary was already ~1.16:1 at best before composition. Of every state in this section it has the strongest claim to being decorative by intent.

**RunStepTimeline's rewound marker** — a cross-_component_ case. A step with `status: 'skipped'` maps through `statusDotStatus()` to the neutral StatusDot, whose indicator is `border.strong`; when that step is also `rewound: true`, an ancestor rule applies `opacity: 0.55` to the marker. So 58% × 0.55 ≈ 32% ink, dark `surface-inset` 2.649 → 2.166 — the same arithmetic as the disabled Rating below, reached through two components rather than one file.

The StatusDot row in the area table measures the tier undiluted, which is right for every other status; this combination is the exception.

**Select's empty state** — the other separate-rule case that is not a disabled control. With `options=[]`, `select.svelte` renders `data-cinder-empty="true"` but leaves `disabled` bound to the field, so an empty-and-enabled Select keeps `border: 1px solid var(--cinder-border)` and takes `opacity: 0.5` from the `[data-cinder-empty='true']` rule — 48% × 0.5 ≈ 24% ink, the same arithmetic as the MediaControls row below (dark `surface-inset` 1.963 → 1.688).

The state does signal unavailability by other means — `border-style: dashed` and `cursor: not-allowed` — and a select with no options has nothing to choose. But it is not `disabled`, so it cannot claim the exemption, and the dashed border is the affordance carrying the "empty" meaning.

**Resolved by CIN-603.** The `[data-cinder-empty='true']` rule now sets `color: var(--cinder-text-muted)` instead of `opacity`, keeping the dimmed look on the text while leaving the dashed `border.control` boundary at its full, undiluted alpha — 3.129–3.206 light, 3.338–3.624 dark.

These three are measured in full, as representative of the band — the tier comes from the base rule and the opacity from a `:disabled` / `[aria-disabled]` / `[data-disabled]` rule on the same element:

| state | tier × opacity | effective | dark `surface-inset` before → after |
| --- | --- | --- | --- |
| Rating, disabled | `border.strong` × 0.55 | 32% | 2.649 → 2.166 |
| MediaControls button, disabled | `border.control` × 0.5 | 24% | 1.963 → 1.688 |
| FileUpload dropzone, disabled | `border.control` × 0.7 | 34% | 2.841 → 2.288 |

All three are disabled states, which WCAG exempts from the contrast floor outright, so none is a compliance problem — but all three lose ink in the dark arm and the numbers belong on the record with the rest.

The grip's two halves sit on a parent and its child; the Button, Toggle and SegmentedControl states are **cross-file**; and the three above are same-file but in separate rules. None of those is a textual relationship — the tier is declared in a component stylesheet and the opacity in `foundation.css` — so no same-rule scan can see any of them, and resolving that would mean matching selectors and following the cascade. This section is the record for those, and [CIN-602](https://linear.app/lost-gradient/issue/CIN-602) covers deriving the whole audit from computed styles instead, which would find them without a hand-maintained list.

### Computed audit

<!-- BEGIN GENERATED: border-tier-computed-audit -->
<!-- prettier-ignore-start -->
<!--
  Generated by testing/browser-fixtures/tests/border-tier-computed-audit.playwright.ts.
  Do not hand-edit between these markers -- run
    CINDER_UPDATE_SEAM_AUDIT=1 bun run test:browser tests/border-tier-computed-audit.playwright.ts
  to regenerate it, and commit the result. Everything outside these markers is
  human-owned narrative and is never touched by that command.

  Each row is a real, rendered element read via CDP's
  CSS.getMatchedStylesForNode -- category and identity only, no contrast
  numbers (those still belong in the hand-authored measurements above and
  stay that way; this table exists to prove WHICH sites the mechanism finds,
  not to re-measure them). A later lane extends this by adding its own site
  to AUDITED_SITES in that file and re-running the command above.
-->

| site | property | tier reference | how it was found |
| --- | --- | --- | --- |
| resting Toggle track (`/page/toggle`) | `background` | `--cinder-toggle-track-off-resting` → `var(--cinder-border-contrast)` | one-hop alias: a non-border property's `var()` fallback names a custom property whose own declaration (inherited from the generated `:root` block) names the tier |

Coverage note: this table currently audits one site, a corpus-alias area fill
invisible to static source text. The two opacity-compound rows (the disabled
Buttons, whose opacity came from a shared rule in another file) were removed by
COR-2303, which repaints every disabled state with colour tokens instead of an
opacity fade; the opacity-compound mechanism stays in this file for a later
site. It is not yet a full replacement for the hand-maintained
tables elsewhere in this document -- extending `AUDITED_SITES` to the rest of the
sites listed by hand above (SortableList, ResizablePanels, SegmentedControl, the
disabled-state list, the fourteen-site area-fill table) has not been done.
<!-- prettier-ignore-end -->
<!-- END GENERATED: border-tier-computed-audit -->

## Border tokens used as an input to `color-mix()`

A translucent token mixed into another color behaves differently from an opaque one: the result inherits a fraction of the transparency, and OKLCH mixing is premultiplied, so both the alpha and the color shift.

### `chat-message.svelte:669` — intentional, re-tuned

```css
background: color-mix(in oklch, var(--cinder-surface), var(--cinder-border-muted) 10%);
```

The muted tier is now 19% alpha, so this resolves to a ~92%-opaque wash instead of a fully opaque one, and the tint it contributes is proportionally weaker. The declaration is a _subtle_ background tint by design and still reads as one; the residual transparency lands on the same surface the mix is anchored to, so the painted result is within a fraction of a percent of what it was. Left as authored.

### `chip.css:137` — intentional

```css
color-mix(in oklch, … var(--cinder-border) 65% …)
```

Chip's `brandColor` mix pulls `border.control` in at 65%. The tier is now 48% alpha, so the mix contributes proportionally less ink and the result carries a little residual transparency over whatever the chip sits on. It is a tint by design and still reads as one. Left as authored.

### Playground placeholder hatching — intentional

Ten `components/core/src/components/card/examples/*.example.svelte` files and `examples/aspect-ratio/embedded-media.example.svelte` build a diagonal placeholder hatch out of `color-mix(in oklch, var(--cinder-border-muted), transparent 70%)`. Double dilution makes the hatch fainter than before (19% × 30% ≈ 6% alpha).

Left as authored. These are the grey "your content goes here" boxes inside documentation examples — a fainter hatch is if anything a better placeholder, they are not part of the shipped component surface, and re-tuning eleven example files to chase an intentional dilution would be noise in a token PR. Flagged here so the next person who looks at those examples knows the value moved and why.

## What is not derived from the ink

`--cinder-border-faint` stays opaque. CIN-245 enumerates exactly three structural tiers, and faint answers to a different floor — it is deliberately below WCAG 1.4.11's 3:1 and gated at 1.1:1 — so folding it into the same ladder would mean re-deciding that floor, which is not this ticket's call. It remains the one neutral border tier that does not follow `--cinder-border-ink` when overridden.

The four **hued** status borders — `info`, `success`, `warning`, `danger` — stay opaque too, and that is the ratified hybrid model rather than an omission: a translucent status border would take its hue from whatever surface it happened to sit on, which is the opposite of what a status color is for. `check-token-contrast.test.ts` enforces it — those four are read through the strict reader that throws on any alpha channel.

Two neutral borders wearing another name are deliberately **not** in that list. `--cinder-status-neutral-border` is a straight alias of `--cinder-border` and always has been, and `--cinder-border-inverse`'s dark arm is a straight alias of `--cinder-border-strong` (its light arm is `transparent`, so only one arm is affected). Both became translucent along with the tier they alias. That is correct: the neutral status tier is neutral structure wearing a status name, not a hue that needs protecting. Its contrast is measured composited over the soft neutral background in the same file.
