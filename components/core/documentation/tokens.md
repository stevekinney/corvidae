# Design tokens

cinder ships its design tokens as plain CSS custom properties on `:root`. Every token has a `--cinder-*` prefix; that prefix is the public surface, and you can override any of them at `:root` (globally) or on any ancestor selector (scoped) to reskin the system. Internal-only custom properties use `--_cinder-*`; those are not part of the contract and may change without notice.

The token tables below are generated from the DTCG token corpus at [`src/tokens/`](../../tokens/src/tokens/) — everything between a `<!-- BEGIN GENERATED TOKEN TABLE: <slug> -->` / `<!-- END GENERATED TOKEN TABLE -->` marker pair is rewritten by `bun run --filter=@lostgradient/tokens tokens:generate`; edit the corpus, not the tables. The rest of this file — this intro, the callouts, and the explanatory prose between sections — is hand-maintained. A drift test in [`tokens-doc-drift.slow.test.ts`](../../tokens/src/styles/tokens-doc-drift.slow.test.ts) keeps the generated tables in sync with the corpus, and `tokens:generate -- --check` fails if they have drifted; add a new token by adding it to the corpus and to the matching section in [`generate-artifacts.ts`](../../tokens/scripts/tokens/generate-artifacts.ts), or the local drift check will fail.

Root-declared tokens are emitted in [`tokens-base.css`](../../tokens/src/styles/tokens-base.css). A small set of component-owned non-color aliases is intentionally consume-only: it is deferred to the component's consumption site so scoped ancestor overrides continue to flow through the referenced token instead of being masked by a root declaration. The aggregator [`tokens.css`](../../tokens/src/styles/tokens.css) imports the base file and is the entry point components consume.

> [!NOTE] Color tokens use [`light-dark()`](https://developer.mozilla.org/en-US/docs/Web/CSS/color_value/light-dark) keyed off `color-scheme`. The default `:root` sets `color-scheme: light dark`, which means the browser picks based on the user's OS preference. Force a whole-page scheme with `data-theme="light"` or `data-theme="dark"` on `:root`. For scoped theme islands, put `[data-theme='light']` or `[data-theme='dark']` on the subtree; cinder redeclares the core semantic surface, text, border, overlay, interaction, status, and control tokens there so components inherit concrete local values instead of requiring consumer token pinning.

## Editing the full registry in the theme builder

The tables below are a reference: they show what Cinder ships. The [theme builder](./theming.md#the-theme-builder) is where you change it. It is the `/theme-builder` route of the playground application, and it exposes the whole public token registry for editing, not a curated subset. Every public `--cinder-*` token in the registry has a row in the builder's catalogue, and the catalogue is built from the same generated data as the registry, so a token added to the corpus appears in the builder when `tokens:generate` runs. Nothing in the builder or in this section carries a hand-written count. Derive the current number from the data:

```ts
import { AUTHORING_CATALOGUE } from '@lostgradient/cinder/tokens/runtime';
import { TOKEN_REGISTRY } from '@lostgradient/cinder';

AUTHORING_CATALOGUE.records.length; // one record per public token
TOKEN_REGISTRY.entries.length; // the same set, from the registry
```

How the two views differ:

| Aspect | Reference tables (this page) | Theme builder |
| --- | --- | --- |
| Source | Generated from the DTCG corpus by `tokens:generate` | The same corpus, through the authoring catalogue in `@lostgradient/cinder/tokens/runtime` |
| Shows | Shipped value, description, and usage per token, grouped by topic | Shipped and Draft values for the active context, where each value comes from, and which tokens depend on it |
| Contexts | One table per concern | All six: light or dark crossed with default, reduced, and forced reduced motion |
| Changes anything | No | Yes, in a locally saved draft |

The catalogue groups every token as Foundations (spacing, radii, typography, motion, and the other non-color tokens), Semantic (color), or Components (tokens a component owns). Each record carries a disposition that says how that token can be edited and exported:

- **Edit `supported`:** you edit the token's DTCG `$value`, and the CSS follows from it.
- **Edit `recipe`:** a trusted CSS recipe writes the CSS, for example a `color-mix()` or `calc()` derived from other tokens. The builder lists the recipe's inputs so you can edit those, or you can give the token a complete CSS value for a context. A recipe is trusted only when the theme's embedded base matches the Cinder build and the recipe text is one the shipped corpus declares for that token. An imported recipe that fails that test stays in the draft as inert, unverified metadata. The portable DTCG export carries the token's DTCG value and reports that the recipe is not part of DTCG.
- **Edit `css-only`:** the token has no portable DTCG value. You edit its CSS value for a context, and it is left out of portable DTCG exports. The builder labels these and lists them in its portability report.

Every public token is emitted into the deployment CSS. DTCG export is `complete`, `subset` (the DTCG value without the CSS recipe), or `none`. A theme's source can also hold tokens that are not in the registry, for example in an imported Cinder Theme v1 file. The builder lists them in a Source group. They have no CSS binding, so they appear in the portable DTCG documents and emit no CSS.

The row-by-row rules, with the clause of the DTCG 2025.10 specification that defines each one and the fixtures that pin it, are in [Theme builder token capabilities](./theme-builder-token-capabilities.md). The runtime that evaluates and validates an edited theme is documented in [`src/tokens/runtime/README.md`](../../tokens/src/tokens/runtime/README.md).

## Spacing

Rem-based spacing scale. Use these for padding, gap, margin — anywhere you'd otherwise hardcode a pixel value.

<!-- BEGIN GENERATED TOKEN TABLE: spacing -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-space-0` | `0` | Zero spacing step, used to explicitly reset a spacing property. |
| `--cinder-space-0-5` | `0.125rem` | Spacing scale half-step between 0 and 1 (2px). |
| `--cinder-space-1` | `0.25rem` | Base spacing increment. |
| `--cinder-space-1-5` | `0.375rem` | Spacing scale half-step between 1 and 2 (6px). |
| `--cinder-space-2` | `0.5rem` | Spacing scale step (8px). |
| `--cinder-space-2-5` | `0.625rem` | Spacing scale half-step between 2 and 3 (10px). |
| `--cinder-space-3` | `0.75rem` | Spacing scale step (12px). |
| `--cinder-space-3-5` | `0.875rem` | Spacing scale half-step between 3 and 4 (14px). |
| `--cinder-space-4` | `1rem` | Spacing scale step (16px). |
| `--cinder-space-5` | `1.25rem` | Spacing scale step (20px). |
| `--cinder-space-6` | `1.5rem` | Spacing scale step (24px). |
| `--cinder-space-7` | `1.75rem` | Spacing scale step (28px). |
| `--cinder-space-8` | `2rem` | Spacing scale step (32px). |
| `--cinder-space-10` | `2.5rem` | Spacing scale step (40px). |
| `--cinder-space-12` | `3rem` | Spacing scale step (48px). |
| `--cinder-space-16` | `4rem` | Spacing scale step (64px). |
| `--cinder-space-20` | `5rem` | Spacing scale step (80px). |
| `--cinder-space-24` | `6rem` | Spacing scale step (96px). |
| `--cinder-space-32` | `8rem` | Spacing scale step (128px). |

<!-- END GENERATED TOKEN TABLE -->

## Radii and shadows

Corner radii and elevation shadows. `--cinder-radius-full` produces a pill or circle depending on the element's aspect ratio.

Shadow tokens wrap each color argument in `light-dark()` so dark mode paints a light-neutral elevation instead of invisible black-on-dark. The offsets, blur radii, and spread radii are identical across themes; `--cinder-shadow-sm` carries a second hairline layer for deeper, crisper elevation, and the alphas were raised — in both arms for `--cinder-shadow-sm` and in the dark arms only for `--cinder-shadow-md` and `--cinder-shadow-lg`. Only those alphas, the new `sm` layer, and the per-theme color values branch. Overlay surfaces that sit above already-elevated dark UI can use `--cinder-shadow-overlay`, which keeps a dark shadow in both themes to avoid a glow halo.

<!-- BEGIN GENERATED TOKEN TABLE: radii-and-shadows -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-radius-sm` | `0.375rem` | Compact control corner radius (6px). |
| `--cinder-radius-md` | `0.5rem` | Default control corner radius. |
| `--cinder-radius-lg` | `0.75rem` | Surface-level corner radius for cards, dialogs, and other large panels (12px). |
| `--cinder-radius-full` | `9999px` | Fully rounded corner radius for pills and circular controls. |
| `--cinder-shadow-sm` | `0 1px 2px light-dark(oklch(0% 0 0 / 0.1), oklch(0% 0 0 / 0.35)), 0 1px 1px light-dark(oklch(0% 0 0 / 0.06), oklch(0% 0 0 / 0.25))` | Hairline elevation for barely-raised surfaces: two layers, black in both themes (light 0.1 and 0.06; dark 0.35 and 0.25). |
| `--cinder-shadow-md` | `0 4px 6px -1px light-dark(oklch(0% 0 0 / 0.12), oklch(0% 0 0 / 0.4)), 0 2px 4px -2px light-dark(oklch(0% 0 0 / 0.1), oklch(0% 0 0 / 0.28))` | Mid elevation for raised surfaces such as popovers. |
| `--cinder-shadow-lg` | `0 10px 15px -3px light-dark(oklch(0% 0 0 / 0.14), oklch(0% 0 0 / 0.45)), 0 4px 6px -4px light-dark(oklch(0% 0 0 / 0.12), oklch(0% 0 0 / 0.32))` | High elevation for dialogs and drawers. |
| `--cinder-shadow-overlay` | `0 10px 15px -3px light-dark(oklch(0% 0 0 / 0.14), oklch(0% 0 0 / 0.45)), 0 4px 6px -4px light-dark(oklch(0% 0 0 / 0.12), oklch(0% 0 0 / 0.32))` | Elevation for modal/drawer overlay panels. Black in both themes; its dark alphas (0.45 and 0.32) set the ceiling the other dark tiers step up to. |

<!-- END GENERATED TOKEN TABLE -->

## Control heights

The one height scale every interactive control shares, so controls of one size line up in a toolbar, button group, or form row. Button, Input, SearchField, Select, Combobox, MultiSelect, and SegmentedControl read the same step for the same `size` (`md`, 32px, is the default), and with a mouse each `--cinder-button-height-*` aliases its step, which is also what lets a small Button, a toolbar SegmentedControl, and a toolbar Chip line up at 28px. `src/styles/toolbar-height-parity.test.ts` keeps them equal.

On a coarse pointer the steps rise to the 44px touch target and the four `--cinder-button-height-*` tokens do not follow: they default to the size a Button is painted at (24, 28, 32 and 40px; 24, 32, 40 and 48px comfortable), and a Button reaches 44px through its hit area. An exported theme stylesheet declares them itself, so its heights apply with a finger as with a mouse. The tables under each size show the mouse default.

<!-- BEGIN GENERATED TOKEN TABLE: control-heights -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-control-height-xs` | `1.5rem` | Extra-small control height (24px). |
| `--cinder-control-height-sm` | `1.75rem` | Small control height (28px); toolbar density uses it. |
| `--cinder-control-height-md` | `2rem` | Medium control height (32px); the default for every control. |
| `--cinder-control-height-lg` | `2.5rem` | Large control height (40px). |

<!-- END GENERATED TOKEN TABLE -->

## Control frame

The one frame every text-entry control draws with: Input, Textarea, Select, Combobox, MultiSelect, SearchField, NumberInput, DatePicker, TimeField, PinInput, PhoneInput, TagInput, ColorField, and the hand-rolled fields in FilterBar, DataTable, Chat, ScheduleBuilder, SecretValueField, and InvocationRuleBuilder. Form fields use `--cinder-control-height-md`; toolbar and inline fields use `--cinder-control-height-sm`. A control never sits on `--cinder-surface` or `--cinder-surface-inset` and never uses `--cinder-radius-sm`, and a control selector takes no raw `background`, `border-color`, or `border-radius`.

<!-- BEGIN GENERATED TOKEN TABLE: control-frame -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-control-background` | `var(--cinder-surface-raised)` | Control fill. |
| `--cinder-control-background-disabled` | `light-dark(color-mix(in oklch, var(--cinder-surface-inset), oklch(0% 0 none) 3%), var(--cinder-surface-inset))` | Disabled control fill: a flat neutral that reads as inert and recedes. Light arm: the inset mixed 3% toward black (92.6%; it was the inset itself until the Loupe audit round three, 2026-12-16, because a filled field draws the inset and was pixel-identical to a disabled one), so a disabled field is quieter than the white enabled one beside it and a step under a filled one (it used to alias `fill.disabled`, a mid-gray 86% that made a column of disabled selects the loudest thing on the page). Dark arm: `surface.inset` (19.5% since the Loupe audit round four follow-up, 2026-12-17, so a disabled or filled field is 1.10:1 under the raised field instead of 1.06:1), above the 18.5% page and 4 points under the 23.5% raised field. It was the page mixed 38% toward black (11.5%) from Loupe audit round three (2026-12-16) until round four (2026-12-17), when two reviewers read every disabled dark field, checkbox and switch track as a black hole darker than the page; before round three it was this same inset, which round two reviewers could not tell from an enabled field, so the dashed edge and the dimmed text now carry the disabled cue and not the fill alone; disabled text clears 4.5:1 on it. The disabled checked mark of a checkbox, radio or multi-select still paints `fill.disabled` directly. |
| `--cinder-control-border` | `var(--cinder-border-control)` | Resting control edge: the quiet `border.control` tier, which becomes the 3:1 `border.contrast` tier under `prefers-contrast: more`. |
| `--cinder-control-border-hover` | `var(--cinder-border-control-hover)` | Hovered control edge. |
| `--cinder-control-border-disabled` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 72%), color-mix(in oklch, var(--cinder-border-ink), transparent 64%))` | Disabled control edge. Light arm: border ink at 28% (it was the 16% structural tier, 1.4:1, until the Loupe audit round three, 2026-12-16, because a disabled field's edge and fill together were too faint to read as a field at all), still quieter than the enabled `border.control` since a disabled control is not an interactive boundary. Dark arm: border ink at 36%, the lowest step that keeps the edge at 3:1 or more against every dark surface (base, raised, inset, canvas) whether it is drawn over the disabled fill or over the surface, a touch under the enabled `border.control` (38%); the structural 12% edge measured 1.1 to 2.3:1 there and a disabled field read as grey on grey. |
| `--cinder-control-border-invalid` | `var(--cinder-status-danger-solid)` | Invalid control edge. The danger fill rather than `status.danger.border`, because on an invalid control this edge IS the control boundary and has to keep clearing 3:1; the decorative status border would not. |
| `--cinder-control-radius` | `var(--cinder-radius-control)` | Control corner radius. |

<!-- END GENERATED TOKEN TABLE -->

## Typography

Font stacks, type scale, line heights, letter spacing, and weights. The base font size is `0.875rem` (`--cinder-text-base`) — slightly smaller than the browser default, tuned for dense application UI.

Chat exposes `--cinder-chat-font-size` on its root as a scoped, inheritable base size. Override it on an individual Chat container to scale transcript body text, labels, metadata, and nested Cinder controls together; the derived ramp retains rem-based minimums for browser text zoom.

<!-- BEGIN GENERATED TOKEN TABLE: typography -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-font-sans` | `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif` | Default UI font stack. |
| `--cinder-font-mono` | `ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace` | Monospace font stack for code surfaces. |
| `--cinder-text-2xs` | `0.6875rem` | Smallest font size (11px). |
| `--cinder-text-xs` | `0.75rem` | Extra-small font size (12px). |
| `--cinder-text-sm` | `0.8125rem` | Small font size (13px). |
| `--cinder-text-base` | `0.875rem` | Base body font size (14px). |
| `--cinder-text-md` | `0.9375rem` | Medium font size; the button ladder step between base and lg (15px). |
| `--cinder-text-lg` | `1rem` | Large font size (16px). |
| `--cinder-text-xl` | `1.125rem` | Extra-large font size (18px). |
| `--cinder-text-2xl` | `1.25rem` | 2xl font size (20px). |
| `--cinder-text-3xl` | `1.5rem` | 3xl font size (24px). |
| `--cinder-text-4xl` | `1.875rem` | 4xl font size (30px). |
| `--cinder-text-5xl` | `2.25rem` | 5xl font size (36px). |
| `--cinder-leading-none` | `1` | No extra line height. |
| `--cinder-leading-tight` | `1.15` | Tight line height for headings. |
| `--cinder-leading-heading` | `1.2` | Heading line height (1.2), for headings set at the heading type role. |
| `--cinder-leading-snug` | `1.3` | Snug line height. |
| `--cinder-leading-normal` | `1.5` | Default body line height. |
| `--cinder-leading-relaxed` | `1.625` | Relaxed line height for long-form reading. |
| `--cinder-tracking-tight` | `-0.01em` | Tight letter-spacing, -0.01em. Expressed as a unitless number with an em recipe because DTCG dimension units are limited to px and rem. |
| `--cinder-tracking-display` | `-0.02em` | Display letter-spacing, -0.02em, for page titles and display headings. Expressed as a unitless number with an em recipe because DTCG dimension units are limited to px and rem. |
| `--cinder-tracking-wide` | `0.02em` | Wide letter-spacing, 0.02em. Expressed as a unitless number with an em recipe because DTCG dimension units are limited to px and rem. |
| `--cinder-font-normal` | `400` | Normal font weight. |
| `--cinder-font-medium` | `500` | Medium font weight. |
| `--cinder-font-semibold` | `600` | Semibold font weight. |
| `--cinder-font-heading` | `650` | Heading font weight (650), between semibold and bold, for headings set at the heading type role. |
| `--cinder-font-bold` | `700` | Bold font weight. |
| `--cinder-type-tab-size` | `2` | Tab width for monospace/code surfaces (`variant="code"` on Input/Textarea, CodeBlock). Tab characters render as this many spaces' worth. |
| `--cinder-touch-target-min` | `44px` | Minimum touch target size. |
| `--cinder-list-row-min-height` | `0px` | Minimum block size of a list row (StackedListItem, DataList rows). Zero by default so a row is as tall as its content; a coarse pointer (`@media (pointer: coarse)`) raises it to `touch.target.min` (44px) so a row is never smaller than a touch target. Emitted as `0px` so it stays a length in `min-height`. |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-touch-target-min` is the WCAG AAA touch-target floor. Interactive primitives use it as a minimum height or width.

### Label/value hierarchy

Compact metadata and status pairs use one shared hierarchy: the label is `--cinder-text-base`, semibold, full-strength text with snug leading; its value or attached annotation is `--cinder-text-sm`, normal weight, muted text with normal leading. Cinder components consume the internal `cinder-_label-text` and `cinder-_value-text` recipes so all four axes move together. Primary body content is not an annotation: keep it at the normal body size and `--cinder-text-default` rather than muting it.

Use `--cinder-text-muted` for readable secondary text that remains part of the content hierarchy. Reserve `--cinder-text-subtle` for tertiary metadata and low-emphasis chrome; never use it for primary content or the only visible label of a control.

## Layout

<!-- BEGIN GENERATED TOKEN TABLE: layout -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-content-width` | `72rem` | Maximum inline size for primary page content. Caps line length and keeps content readable on wide viewports. Used by page layout styles; consumers can override per scope. |
| `--cinder-content-width-prose` | `65ch` | Prose column width, 65ch — caps line length at a readable measure. Expressed as a unitless number with a ch recipe because DTCG dimension units are limited to px and rem. |
| `--cinder-content-width-narrow` | `40rem` | Tighter centered column width. |
| `--cinder-content-width-wide` | `90rem` | Roomier centered column width. |
| `--cinder-content-width-reading` | `47.5rem` | Reading column width (760px). The width of a page of text, forms, and lists: wide enough for a row of controls, narrow enough to read. |
| `--cinder-toast-reserve-padding` | `0px` | Room a page's scrolling area keeps at its end for a toast that stays until it is acted on (an Undo, a failure): ToastRegion sets it on the document element, to how far up from the viewport's bottom edge a bottom-anchored region reaches, while such a toast is shown, and `0px` otherwise. Emitted as `0px`, not a bare `0`, so a page can add it to a length inside `calc()`, where a unitless zero is a number and invalidates the sum. |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-content-width` caps the inline size of primary page content. It is the default width for [`Container`](../../container/src/components/container/container.svelte); consumers can override it globally or per scope.

Chat scopes its own measure to its root rather than reading the page-level tokens above. `--cinder-chat-message-max-width` defaults to `48rem` and caps every transcript row — message bubbles and grouped tool-call cards alike — so the two can never drift to different widths. Override it on an individual Chat container, on a wrapping element, or on `:root` to widen or tighten the transcript independently of surrounding page content: the token is registered with `@property` (`syntax: '*'`, `inherits: true`, `initial-value: 48rem`; a typed syntax cannot carry a `rem` initial value) rather than declared on the Chat root, so an ancestor's value inherits into Chat instead of being reset by the component's own declaration. Every rule that consumes it carries the same `48rem` fallback, so the measure holds even for a consumer before the Chat source entry loads its styles.

`--cinder-content-width-prose`, `--cinder-content-width-narrow`, and `--cinder-content-width-wide` form the named width scale selected by [`Container`](../../container/src/components/container/container.svelte)'s `maxWidth` prop; omitting `maxWidth` falls back to `--cinder-content-width`. The `maxWidth="full"` keyword removes the cap entirely (`max-inline-size: none`) and maps to no token.

## Motion

Durations and easing curves. `--cinder-duration-normal` is an alias for `--cinder-duration-base` — both resolve to the same value. Transition durations stay separate from repeating animation durations so components like `Spinner` and indeterminate `Progress` can move at readable, intentionally slower cadences without making hover and value transitions feel sluggish. The `prefers-reduced-motion: reduce` media query collapses both transition and repeating animation duration tokens to `0ms` automatically; you do not need to handle that case yourself.

<!-- BEGIN GENERATED TOKEN TABLE: motion -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-duration-fast` | `120ms` | Fast interaction duration before a reduced-motion modifier applies. |
| `--cinder-duration-base` | `200ms` | Base transition duration. |
| `--cinder-duration-normal` | `var(--cinder-duration-base)` | Alias of the base transition duration. |
| `--cinder-duration-moderate` | `280ms` | Moderate transition duration. |
| `--cinder-duration-spin` | `750ms` | Repeating spin animation duration. |
| `--cinder-duration-pulse` | `1.4s` | Repeating pulse animation duration, for the breathing opacity loop shared by status indicators and skeleton placeholders. Numerically equal to `motion.progress.ring.spin` today, but deliberately its own token: a pulse and a spinner are unrelated motions and either may be retuned without the other. |
| `--cinder-duration-progress-bar-indeterminate` | `1.6s` | Repeating indeterminate progress-bar animation duration. |
| `--cinder-duration-progress-ring-spin` | `1.4s` | Repeating progress-ring spin animation duration. |
| `--cinder-ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | Standard easing curve. |
| `--cinder-ease-decelerate` | `cubic-bezier(0, 0, 0, 1)` | Decelerate-in easing curve. |
| `--cinder-ease-spring` | `cubic-bezier(0.22, 1, 0.36, 1)` | A fast, settled ease-out with no overshoot. Previously cubic-bezier(0.34, 1.56, 0.64, 1) — a back-ease whose y1=1.56 overshot to 156% of travel, which on the sheet/drawer (100%-of-panel translate) flung the panel past the viewport edge before settling. This curve keeps the snappy decelerate-in feel with no overshoot. |
| `--cinder-ease-in-out` | `cubic-bezier(0.4, 0, 0.2, 1)` | Ease-in-out curve. |

<!-- END GENERATED TOKEN TABLE -->

## Surfaces

Background and surface tokens for the three core elevations — page background, default surface, and raised surface — plus an inset variant for sunken regions and `hover`/`pressed` derivatives that lift or darken via `color-mix`. The light and dark ramps intentionally leave enough lightness separation for panels and their children to communicate hierarchy without relying on decorative hairlines.

<!-- BEGIN GENERATED TOKEN TABLE: surfaces -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-surface-canvas` | `light-dark(oklch(100% 0 255), oklch(14.5% 0.022 265))` | Page canvas background, distinct from `surface.base` (a card body). Light mode is a white page (owner decision, 2026-11-25, COR-2697: "I am tired of the drab Cinder background"), the same white as the surface and raised (1.000), above the inset well (0.955); it supersedes the 2026-11-15 and 2026-11-19 grey-page decisions. White panels part from the white page by the quiet structural hairline (`border`, owner: "Quiet hairline, ~1.4:1"), drawn in light only through the private `--_cinder-page-edge`. Dark mode builds up from the canvas (0.145) through the surface (0.185) and the inset (0.210) to raised (0.235), so it parts by fill and draws no page edge. |
| `--cinder-surface-translucent` | `color-mix(in oklch, var(--cinder-surface-canvas) 90%, transparent)` | The canvas at 90%, for a header or bar that content scrolls under, drawn with a backdrop blur (`.cinder-translucent-surface`; AppBar keeps its own 82% mix), and opaque canvas where the platform cannot blur or `prefers-reduced-transparency` is set. The 90% is the least the canvas can keep so that the body and status text on it hold 4.5:1 over the worst backdrop, pure black or pure white, in both themes (`translucent-surface-contrast.test.ts`). |
| `--cinder-surface` | `light-dark(oklch(100% 0 255), oklch(18.5% 0.024 265))` | Default semantic surface. Theme modifiers provide its dark value. |
| `--cinder-surface-raised` | `light-dark(oklch(100% 0 255), oklch(23.5% 0.028 265))` | Elevated semantic surface. Theme modifiers provide its dark value. |
| `--cinder-surface-inset` | `light-dark(oklch(95.5% 0.002 265), oklch(19.5% 0.026 265))` | Sunken region inside a card body (code blocks, wells, recessed sub-regions, header bands, day bands, tracks). The light arm is a neutral grey (chroma 0.002), so a well never reads blue. The dark arm sits at 21% lightness, between the surface (18.5%) and raised (23.5%), so a band or a code header steps up from the surface it sits on instead of reading as a hole. |
| `--cinder-surface-recessed` | `light-dark(var(--cinder-surface-inset), var(--cinder-surface-canvas))` | A region that reads as set back from the surface it sits in, such as the out-of-month days of a calendar. Light arm is the inset well; dark arm is the canvas (14.5%), because the dark inset (21%) is lighter than the surface by design and would read as raised rather than recessed (Loupe audit decisions, 2026-12-15). |
| `--cinder-surface-hover` | `light-dark( color-mix(in oklch, var(--cinder-surface), var(--cinder-accent-solid) 7%), color-mix(in oklch, var(--cinder-surface), oklch(100% 0 none) 10%) )` | Hover state of the default surface. Light mode washes toward the accent rather than darkening toward black: once the light ramp is anchored at white, its four resting tiers occupy only 0.040 lightness points, so a proportional lightness-only mix would be wider than the whole ramp it has to stay clear of. A light-mode hover that washes toward the brand accent separates by chroma and hue as well, staying legible at a lightness step small enough to fit the ramp. |
| `--cinder-surface-pressed` | `light-dark( color-mix(in oklch, var(--cinder-surface), var(--cinder-accent-solid) 12%), color-mix(in oklch, var(--cinder-surface), oklch(100% 0 none) 15%) )` | Pressed state of the default surface. Same accent-wash rationale as `surface.hover`, at a stronger mix percentage. |
| `--cinder-surface-raised-hover` | `light-dark( color-mix(in oklch, var(--cinder-surface-raised), var(--cinder-accent-solid) 7%), color-mix(in oklch, var(--cinder-surface-raised), oklch(100% 0 none) 9%) )` | Hover state of the raised surface. Light mode washes toward the accent; dark mode mixes toward white. |
| `--cinder-surface-raised-pressed` | `light-dark( color-mix(in oklch, var(--cinder-surface-raised), var(--cinder-accent-solid) 12%), color-mix(in oklch, var(--cinder-surface-raised), oklch(100% 0 none) 13%) )` | Pressed state of the raised surface. Light mode washes toward the accent; dark mode mixes toward white. |
| `--cinder-surface-upcoming-marker` | `light-dark(var(--cinder-surface-inset), color-mix(in oklch, var(--cinder-surface), oklch(100% 0 none) 20%))` | Upcoming step marker background. Keeps the inset treatment in light mode (surface-inset is visibly recessed vs surface), and in dark mode is the surface mixed 20% toward white (34.8% lightness, 1.6:1 from the 18.5% surface a stepper usually sits on; it was the surface itself, which made the disc vanish into the page in the Loupe audit round two, 2026-12-16). Muted text keeps 5.7:1 on it. |
| `--cinder-skeleton-background` | `color-mix(in oklch, var(--cinder-border-ink), transparent 84%)` | Fill of a skeleton bar: a 16% alpha step over `border.ink` in both themes, so a bar is the same visible step over whatever it sits on. That is the canvas, the surface a list or card body paints, raised, or the inset. It was 12%, raised by the Loupe audit decisions, 2026-12-15, because reviewers read the bars as empty space. An opaque surface fill vanished on a ground of its own colour: the light inset bars read about 1.05:1 on the surface a list and a card body paint, and the dark raised bars vanished on a raised statistic card. |
| `--cinder-surface-inverse` | `var(--cinder-text-default)` | Inverse surface, used by Tooltip. Light arm is the default text ink (a dark chip); dark arm is the same ink at its dark value, a light chip, so a tooltip separates from the raised popovers it opens over instead of blending into them. |
| `--cinder-text-inverse` | `var(--cinder-surface)` | Text color for use on `surface.inverse` (Tooltip). |
| `--cinder-border-inverse` | `transparent` | Border for surfaces using `surface.inverse` (Tooltip). Transparent in both themes: the inverse chip separates from its surroundings by lightness alone (a dark chip on light surfaces, a light chip on dark ones). |
| `--cinder-polarity-ink` | `light-dark(oklch(0% 0 0), oklch(100% 0 0))` | The neutral ink that contrasts with the current theme's surfaces: black in light mode, white in dark mode. It is a complete color value, not a bare component triplet, so it can be assigned directly to any color-valued property and mixed with `color-mix()` to build a wash at any alpha. The scrollbar washes (track, thumb, thumb-hover) derive from this one token, so overriding it at :root or in a [data-theme] block re-polarizes them together; a subtree override does not reach them, because the washes are declared at :root and descendants inherit the already-resolved values. The shadow tokens are NOT derived from it and do not follow an override: shadow.small/medium/large carry independently tuned per-arm alphas (0.10 light against 0.09 dark, and so on) that one ink cannot express without changing what they paint. |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-surface-upcoming-marker` is the background for Steps component upcoming-state markers. In light mode it resolves to `--cinder-surface-inset` (visibly recessed); in dark mode it lifts to `--cinder-surface` so the marker is visible against the dark stage. `--cinder-surface-inverse`, `--cinder-text-inverse`, and `--cinder-border-inverse` form the dark-overlay triple used by Tooltip — both arms render a dark overlay with legible light text (no theme inversion occurs in dark mode).

`--cinder-polarity-ink` is the ink that contrasts with whatever the theme paints underneath it — black in light mode, white in dark mode. The three scrollbar washes — track, thumb, and thumb-hover — are `color-mix()` values over it, so they re-polarize together when it is overridden at `:root` or in a `[data-theme]` block. The shadow tokens are not derived from it and do not follow: `--cinder-shadow-sm` and its siblings carry independently tuned per-arm alphas that one ink cannot express without changing what they paint. As with `--cinder-border-ink` below, that does not extend to an arbitrary subtree: the washes are declared at `:root`, so their `var()` references resolve there and descendants inherit the resulting values. Retinting one region means redeclaring the washes alongside the ink. It is deliberately a _complete_ color value rather than a bare `0% 0 0` component triplet: a bare triplet assigned to a color property is an invalid declaration, and CSS drops invalid declarations silently, so the mistake renders as "nothing changed" instead of as something you can see. Build your own wash with `color-mix(in oklch, var(--cinder-polarity-ink), transparent 90%)` rather than reaching for `oklch(var(--token) / 0.1)`.

Form controls draw with the control frame (`--cinder-control-background`, which is `--cinder-surface-raised`, and `--cinder-control-border`) in both themes. `--cinder-surface` is a page or panel surface and must never be used as an input fill. Interior component dividers use `--cinder-border-muted`; reserve `--cinder-border` for the component's outer edge. Forced-colors styles may restore system-color hairlines where background separation is unavailable.

## Text colors

Foreground colors keyed to readability against the surface tokens. `--cinder-text-disabled` meets the relaxed contrast bar for disabled UI; the others meet WCAG AA against `--cinder-surface`.

<!-- BEGIN GENERATED TOKEN TABLE: text-colors -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-text-default` | `light-dark(oklch(17% 0.018 245), oklch(95% 0.01 265))` | Default body text color: near-black in light mode, near-white in dark mode. |
| `--cinder-text-muted` | `light-dark(oklch(44% 0.01 265), oklch(78% 0.01 265))` | Muted (secondary) text color. |
| `--cinder-text-subtle` | `light-dark(oklch(47% 0.01 265), oklch(68% 0.01 265))` | Subtle (tertiary) text color. It holds 4.5:1 on every surface it is drawn on, the selected row's fill included, in both themes (`text-on-surface-contrast.test.ts`). |
| `--cinder-text-disabled` | `light-dark(oklch(50% 0.01 245), oklch(62% 0.02 265))` | Disabled text color. Clears the 3:1 UI floor in both themes even though disabled controls are exempt from WCAG text contrast; a disabled control still has to be visible as a control. The dark arm is 62% (it was 72%, lighter than `text.subtle` at 68%, so a disabled label read as brighter than a quiet one); it still holds 4.5:1 on every dark surface. The light arm is held at 50% by that same 4.5:1 floor (52% until the Loupe audit round three, 2026-12-16, darkened the light disabled fill by 3%; 4.8:1 on it), so it sits 6 points from `text.muted`, and disabled controls part from enabled ones by weight, fill and edge rather than by colour alone. |
| `--cinder-fill-disabled` | `light-dark(oklch(86% 0.006 255), oklch(30% 0.015 265))` | Neutral fill for disabled solid controls (disabled-checked checkbox/radio) so they stop misusing `text.disabled` (a text-lightness token) as an assertive fill. The glyph on top must use `text.disabled`, not `accent.contrast`: accent-contrast is dark ink in both arms and would be near-invisible on the dark-arm fill. |
| `--cinder-fill-track` | `light-dark(oklch(74% 0.006 255), oklch(46% 0.03 265))` | The unfilled channel of a bar the eye reads as a share of a whole: Progress, Meter, a ring chart's track, an AttemptsIndicator's empty segments and an audio seek. It sits about 2.1:1 from the white page in light (1.75:1 at 82% lightness until the Loupe audit round three, 2026-12-16, when attempt dots, sparkbar tracks and a spinner ring still read as missing; it is 78% now) and about 2.5:1 from the dark surface (46% lightness in dark, raised from 38% by the Loupe audit round two of 2026-12-16 because a meter, quota and progress track sat 1.7:1 from the raised surface and vanished; 2.2 to 2.7:1 against every dark surface), so the remaining range is visible at 0% instead of reading as a surface (`surface.inset` was 1.14:1 in light and 1.05:1 in dark). A bar's fill carries the value, so its channel needs to be seen, not to reach 3:1. A control whose rail is itself the boundary (a Slider) uses `border.control`, which clears 3:1. |
| `--cinder-fill-track-quiet` | `color-mix(in oklch, var(--cinder-fill-track), transparent 65%)` | A quieter `fill.track`, for a chart that repeats one bar down a list, such as the steps of a run on one time scale: at full strength a dozen channels stacked together read as a block of gray, louder than the bars on them. It is `fill.track` at 35%, so it follows a retuned track and stays as faint on a selected row's tint as on the page. Only for a bar whose length is also written beside it: the channel is about 1.3:1 from the page, too faint to be the only sign of the range. A single meter or progress bar uses `fill.track`. |
| `--cinder-terminal-ansi-black` | `light-dark(oklch(25% 0 0), oklch(82% 0 0))` |  |
| `--cinder-terminal-ansi-red` | `light-dark(oklch(42% 0.16 25), oklch(72% 0.14 25))` |  |
| `--cinder-terminal-ansi-green` | `light-dark(oklch(38% 0.13 145), oklch(72% 0.13 145))` |  |
| `--cinder-terminal-ansi-yellow` | `light-dark(oklch(48% 0.14 85), oklch(82% 0.13 85))` |  |
| `--cinder-terminal-ansi-blue` | `light-dark(oklch(40% 0.16 260), oklch(72% 0.15 260))` |  |
| `--cinder-terminal-ansi-magenta` | `light-dark(oklch(42% 0.16 325), oklch(75% 0.14 325))` |  |
| `--cinder-terminal-ansi-cyan` | `light-dark(oklch(35% 0.11 205), oklch(75% 0.12 205))` |  |
| `--cinder-terminal-ansi-white` | `light-dark(oklch(18% 0 0), oklch(94% 0 0))` |  |
| `--cinder-terminal-ansi-bright-black` | `light-dark(oklch(42% 0 0), oklch(68% 0 0))` |  |
| `--cinder-terminal-ansi-bright-red` | `light-dark(oklch(52% 0.18 25), oklch(78% 0.15 25))` |  |
| `--cinder-terminal-ansi-bright-green` | `light-dark(oklch(48% 0.15 145), oklch(80% 0.14 145))` |  |
| `--cinder-terminal-ansi-bright-yellow` | `light-dark(oklch(52% 0.16 85), oklch(88% 0.14 85))` |  |
| `--cinder-terminal-ansi-bright-blue` | `light-dark(oklch(50% 0.18 260), oklch(80% 0.16 260))` |  |
| `--cinder-terminal-ansi-bright-magenta` | `light-dark(oklch(54% 0.18 325), oklch(82% 0.15 325))` |  |
| `--cinder-terminal-ansi-bright-cyan` | `light-dark(oklch(45% 0.13 205), oklch(82% 0.13 205))` |  |
| `--cinder-terminal-ansi-bright-white` | `light-dark(oklch(10% 0 0), oklch(98% 0 0))` |  |

<!-- END GENERATED TOKEN TABLE -->

## Borders

<!-- BEGIN GENERATED TOKEN TABLE: borders -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-border-width` | `1px` | Default stroke width for structural frames and dividers. |
| `--cinder-border-ink` | `light-dark(oklch(20% 0.02 255), oklch(100% 0 0))` | The single polarity-aware ink every neutral border tier is mixed from: a dark cool ink in light mode, neutral white in dark mode. The tiers do three different jobs. STRUCTURAL tiers (`border.muted` 9% light and 14% dark, `border` 16% light and 24% dark, `border.strong` 24% light and 32% dark) separate regions and outline containers; they are deliberately quiet and exempt from WCAG 1.4.11 because the region they bound is identified by its content and surface. CONTROL tiers (`border.control` 32% light and 38% dark, `border.control.hover` 42% light and 44% dark) are the resting edge of an input or bordered button: heavier than every structural tier, quiet in light by owner decision (2026-11-11) and at least 3:1 in dark by owner decision (2026-11-17, controls only: structural borders stay quiet in both themes). CONTRAST tiers (`border.contrast` 48%, `border.contrast.hover` 58%) clear 3:1 against every surface; they are what the control tiers become under `prefers-contrast: more`, and what draws an unchecked checkbox, an unselected radio, and a neutral indicator with no other boundary. All seven are alpha steps over this ink (the dark arm of `border.contrast` is the one opaque literal), so each tier tracks the surface underneath it and one override re-tints them together; the generator re-declares each tier inside every [data-theme] block, so overriding this token on a themed element re-derives them there. The four HUED status borders (info, success, warning, danger) are deliberately NOT derived from it and stay opaque, because a translucent status border would take its hue from whatever it happened to sit on. |
| `--cinder-border-muted` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 91%), color-mix(in oklch, var(--cinder-border-ink), transparent 86%))` | Interior divider: rules between rows, table cells, list items, and under tab lists, and the Divider component. A 9% alpha step over `border.ink` in light mode and 14% in dark mode (8%, then 10% in the Loupe audit round two, 2026-12-16, when a statistic divider vanished; raised again by the Loupe audit round three, 2026-12-16); structural, so exempt from 3:1, and always lighter than `border`. |
| `--cinder-border` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 84%), color-mix(in oklch, var(--cinder-border-ink), transparent 76%))` | Structural edge for containers: cards, dialogs, drawers, popovers, panels, tables, toasts. A 16% alpha step over `border.ink` in light mode (owner, 2026-11-19: at 9% the panels and the page read as one pale grey) and 20% in dark mode (COR-2308 set dark at 12%; Loupe audit decisions, 2026-12-15, raised it to 16% because eight components lost their edge in dark; Loupe audit round two, 2026-12-16, raised it to 20% because the dark edges still read as missing, and Loupe audit round three, 2026-12-16, to 24%, with `border.strong` at 32% and `border.muted` at 14% to keep the tier order). Quiet on purpose and exempt from WCAG 1.4.11 (the container is identified by its surface and content); a control boundary uses `border.control` instead. |
| `--cinder-border-strong` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 76%), color-mix(in oklch, var(--cinder-border-ink), transparent 68%))` | Emphasized structural edge for containers and dividers that need more weight than `border`. A 24% alpha step over `border.ink` in light (32% in dark after the Loupe audit round three, 2026-12-16, 2.9:1 on the surface and still under 3:1; it was 15%, then 20%, then 26%): heavier than `border`, lighter than `border.control`, and not a control boundary on its own, so a bordered button or chip reads `border.control` instead. |
| `--cinder-border-control` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 50%), color-mix(in oklch, var(--cinder-border-ink), transparent 62%))` | Control boundary: the resting edge of every text-entry control and bordered button. A 50% alpha step over `border.ink` in light (owner decision, 2026-11-19, light mode read faded; it was 32%): heavier than every structural tier so a control reads as the interactive thing, and at or above WCAG 1.4.11's 3:1 on the canvas and every panel (`text-on-surface-contrast.test.ts`). In dark it is a 38% step (owner decision, 2026-11-17: controls only), which reads 3.4:1 or better on the raised surface a control paints, resting and hovered, so a dark input, composer or secondary button has an edge that clears 3:1 while structural borders stay quiet. Under `prefers-contrast: more` it becomes `border.contrast`, which clears 3:1. Never fill an indicator with it, and never draw a control that is only its edge with it: an unchecked checkbox, an unselected radio, and an indicator with no other boundary use `border.contrast`. |
| `--cinder-border-control-quiet` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 52%), color-mix(in oklch, var(--cinder-border-ink), transparent 64%))` | Opt-in resting control boundary for an outlined control in a dense settings surface. A 48% alpha step over `border.ink` in light and a 36% step in dark: quieter than `border.control`, but measured at 3:1 or higher against both adjacent General settings surfaces (COR-2823). It is not a default tier. Hover, keyboard focus, invalid, disabled, and `prefers-contrast: more` keep their established treatments. |
| `--cinder-border-control-hover` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 40%), color-mix(in oklch, var(--cinder-border-ink), transparent 56%))` | Hovered control boundary, one step heavier than `border.control`. A 60% alpha step over `border.ink` in light, 44% in dark; becomes `border.contrast.hover` under `prefers-contrast: more`. |
| `--cinder-border-contrast` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 34%), oklch(64% 0.03 265))` | The neutral edge that clears WCAG 1.4.11's 3:1 against every surface a control sits on. It does two jobs: it is what `border.control` becomes under `prefers-contrast: more`, it is the edge of a control that is nothing but its edge (an unchecked checkbox, an unselected radio), and it fills neutral indicators that have no other boundary (a toggle's off track, a slider's rail, a drag handle, an empty rating star), which must stay visible on their own. Light arm: a 66% alpha step over `border.ink` (the ink at 34% transparency), above the 50% light control edge so `prefers-contrast: more` still means a heavier edge. Dark arm: the opaque oklch(64% .03 265), which reads about 5.5:1 on the surfaces; it sits above the 38% dark control edge so `prefers-contrast: more` still means a heavier edge, and the contrast pairs hold it above the 3:1 floor on `surface.raised`. |
| `--cinder-border-contrast-hover` | `light-dark(color-mix(in oklch, var(--cinder-border-ink), transparent 24%), color-mix(in oklch, var(--cinder-border-ink), transparent 42%))` | Hovered form of `border.contrast`, one step heavier. A 76% alpha step over `border.ink` in light, 58% in dark; clears 3:1 against every supported surface. |
| `--cinder-border-faint` | `light-dark(oklch(88.5% 0.004 255), oklch(33% 0.03 265))` | Decorative-only hairline. Never use as a control boundary: it is intentionally below the WCAG 1.4.11 3:1 non-text threshold. |
| `--cinder-toggle-track-off-resting` | `light-dark(var(--cinder-border-contrast), oklch(58% 0.02 265))` | Toggle track color in the off, resting state. The track is the switch's only visible shape, so the light arm is the 3:1 tier (`border.contrast`); the dark arm raises lightness for >=3:1 shape contrast against the surface. |
| `--cinder-toggle-track-off-hover-resting` | `light-dark(var(--cinder-border-contrast-hover), oklch(64% 0.02 265))` | Toggle track color in the off state on hover: `border.contrast.hover` in the light arm, one step heavier than `off-resting`. |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-toggle-track-off-resting` and `--cinder-toggle-track-off-hover-resting` are the default fill colors for an unchecked Toggle track. In light mode they alias the control tiers, `--cinder-border-control` and `--cinder-border-control-hover`, because the track is the switch's only visible shape. In dark mode they lift to L≈0.45 (rest) and L≈0.52 (hover) so the track has ≥3:1 shape contrast against the dark surface. The `--cinder-toggle-track-off` consumer override hook still takes priority.

`--cinder-border-faint` is for decorative internal hairlines only. It is intentionally below the 3:1 non-text contrast floor and must not be used to define a control boundary.

A neutral border does one of two jobs. A **structural** edge separates regions or outlines a container, and is identified by the content and surface it bounds, so it can be quiet: `--cinder-border-muted` (interior dividers), `--cinder-border` (container outer edges), and `--cinder-border-strong` (emphasized structure). A **control** boundary is the only visible outline of something you type into, check, drag, or press, so it must clear WCAG 1.4.11's 3:1: `--cinder-border-control` and `--cinder-border-control-hover`, which text-entry controls reach through the control frame, and which the secondary Button (`--cinder-button-border`) and every other bordered button and toggle chip read at rest. [`documentation/css-audit/translucent-border-seams.md`](./css-audit/translucent-border-seams.md) has the full rubric for choosing a tier.

Each neutral border takes a theme-specific alpha step over `--cinder-border-ink`. The resting control edge uses 50% in light and 38% in dark. The [semantic token source](../../tokens/src/tokens/sets/semantic.tokens.json) records the values and the decisions behind them. Retint the family with `--cinder-border-ink` and recheck contrast against each adjacent surface:

```css
:root {
  --cinder-border-ink: light-dark(oklch(20% 0.03 280), oklch(86% 0.06 280));
}
```

That works at `:root`, and on any `[data-theme]` element, because those are the places the tiers themselves are declared (the generator re-declares every derived token in each theme block, so an ink override on a themed element re-derives all five there). It does **not** reach down into an arbitrary subtree: `var()` inside a custom property is substituted where that property is _declared_, so `--cinder-border` computes against `:root`'s ink and descendants inherit the already-resolved value. Setting only the ink on a mid-tree ancestor changes nothing. To retint one branded region, redeclare the tiers alongside it:

```css
.branded-region {
  --cinder-border-ink: oklch(50% 0.12 30);
  --cinder-border-muted: color-mix(in oklch, var(--cinder-border-ink), transparent 95%);
  --cinder-border: color-mix(in oklch, var(--cinder-border-ink), transparent 91%);
  --cinder-border-strong: color-mix(in oklch, var(--cinder-border-ink), transparent 85%);
  --cinder-border-control: color-mix(in oklch, var(--cinder-border-ink), transparent 52%);
  --cinder-border-control-hover: color-mix(in oklch, var(--cinder-border-ink), transparent 42%);
}
```

This is not new behavior — every derived token in the corpus works this way, `--cinder-accent-border` and `--cinder-surface-hover` included — but the ink makes it easy to assume otherwise.

An alpha border tracks the surface underneath it, and that uniformity is the point. The dark surface ramp spans L 0.11 to 0.28, so a single opaque border used to read 4.80:1 against `surface-inset` and 3.42:1 against `surface-raised` — a 29% spread that two consecutive retunes had to re-chase by eye. The composed tiers hold every tier under a 15% spread in both arms, and `check-token-contrast-borders.test.ts` gates that number along with the per-surface floors: both control tiers at 3:1 on all four surfaces, and every structural tier below `--cinder-border-control` so the hierarchy cannot invert.

Two consequences worth knowing before you use them. A structural border mixed into another color inherits its transparency, so `color-mix(in oklch, var(--cinder-surface), var(--cinder-border-muted) 10%)` yields a slightly translucent result rather than an opaque one. And two of these borders painted on the same pixel stack their alpha — draw interior dividers as a single edge on one of the two adjacent elements. [`documentation/css-audit/translucent-border-seams.md`](./css-audit/translucent-border-seams.md) audits every seam in the repository against that rule.

`--cinder-border-faint` stays opaque, and so do the four hued status borders — `--cinder-status-info-border`, `--cinder-status-success-border`, `--cinder-status-warning-border`, and `--cinder-status-danger-border`. Faint answers to a different, deliberately-below-3:1 floor; a translucent status border would take its hue from whatever surface it happened to sit on, which is the opposite of what a status color is for.

Two neutral borders that wear another name do follow the ink, by aliasing a tier rather than by being derived from it: `--cinder-status-neutral-border` is `--cinder-border`, matching the decorative weight of the hued status borders, and `--cinder-border-inverse`'s dark arm is `--cinder-border-strong` (its light arm is `transparent`). Both are neutral structure rather than a hue that needs protecting, so tracking the surface is the right behavior for them.

## Opacity

<!-- BEGIN GENERATED TOKEN TABLE: opacity -->

| Token                       | Default | Description                    |
| --------------------------- | ------- | ------------------------------ |
| `--cinder-opacity-disabled` | `0.55`  | Opacity for disabled elements. |
| `--cinder-opacity-muted`    | `0.72`  | Opacity for muted elements.    |

<!-- END GENERATED TOKEN TABLE -->

## Accent

The brand color and its derivatives. `hover` and `active` are computed from `--cinder-accent-solid` with `oklch(from ...)`, so overriding `--cinder-accent-solid` re-derives both. `--cinder-accent-contrast` is the foreground color for text and icons placed on top of `--cinder-accent-solid`.

<!-- BEGIN GENERATED TOKEN TABLE: accent -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-accent-solid` | `light-dark(oklch(52% 0.24 272), oklch(72% 0.14 270))` | Brand accent fill color. |
| `--cinder-accent-contrast` | `light-dark(oklch(100% 0 0), oklch(15% 0.035 270))` | Label color for solid accent fills. Light arm flips to white (the indigo fill is dark enough); dark arm keeps dark ink against the bright dark-mode fill. |
| `--cinder-accent-text` | `light-dark(oklch(45% 0.22 270), oklch(72% 0.14 270))` | Accent used as text/icon on light surfaces. The light-mode fill accent (L=0.52) reads as a foreground at 5.4:1 on the inset surface, which clears AA with little to spare, so this dedicated, slightly darker foreground token stays necessary for comfortable link/icon legibility. The dark arm matches the dark-mode accent fill. |
| `--cinder-accent-text-hover` | `oklch(from var(--cinder-accent-text) calc(l - 0.08) c h)` | Hover step for text/icon links, derived as a darker step of `accent.text` (not the bright fill-derived `accent.solid.hover`, which is lighter than the resting text color and drops below WCAG AA on near-white). |
| `--cinder-accent-solid-hover` | `oklch(from var(--cinder-accent-solid) calc(l - 0.08) c h)` | Hover step for solid accent fills, derived as a darker step of `accent.solid` (l - 0.08, c and h held constant). |
| `--cinder-accent-solid-active` | `oklch(from var(--cinder-accent-solid) calc(l - 0.15) c h)` | Active/pressed step for solid accent fills, derived as a darker step of `accent.solid` (l - 0.15, c and h held constant). |
| `--cinder-accent-solid-active-on-fill` | `oklch(from var(--cinder-accent-solid) calc(l - 0.11) c h)` | Pressed fill for solid accent surfaces that carry the `accent.contrast` label (primary Button, FloatingAction). Kept distinct from `accent.solid.active` so label-bearing and non-label consumers can diverge if ever needed. |
| `--cinder-accent-soft-background` | `light-dark(color-mix(in oklch, var(--cinder-accent-solid), transparent 84%), color-mix(in oklch, var(--cinder-accent-solid), transparent 76%))` | Resting soft accent fill: 16% accent in light, 24% in dark. |
| `--cinder-accent-soft-background-hover` | `light-dark(color-mix(in oklch, var(--cinder-accent-solid), transparent 80%), color-mix(in oklch, var(--cinder-accent-solid), transparent 72%))` | Hovered soft accent fill: 20% accent in light, 28% in dark. |
| `--cinder-accent-soft-background-active` | `light-dark(color-mix(in oklch, var(--cinder-accent-solid), transparent 74%), color-mix(in oklch, var(--cinder-accent-solid), transparent 68%))` | Pressed soft accent fill: 26% accent in light, 32% in dark (36% dropped the label under 4.5:1). |
| `--cinder-accent-soft-text` | `light-dark(var(--cinder-accent-text), color-mix(in oklch, var(--cinder-accent-text), oklch(100% 0 none) 25%))` | Label on the soft accent fill: `accent.text` in light, and in dark `accent.text` mixed 25% toward white, which keeps 5.5:1 on the stronger dark fill. |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-accent-text` is the brand color used _as_ text/icon on a light surface. `--cinder-accent-solid` is a deep, vivid indigo fill (`oklch(52% 0.24 272)` in light mode) that carries the white `--cinder-accent-contrast` label at 6.01:1; its bright periwinkle dark-mode arm carries the dark-ink label at 7.77:1. Foreground usages (links, accent chip/badge labels, active tab labels, selected rows, toast actions, and the current-step marker) use the dedicated `--cinder-accent-text` token, which clears 4.5:1 on every light surface. `--cinder-accent-text-hover` darkens that foreground by 0.08 lightness (light arm ≈7.9:1 on white) so links get darker on hover; links must not use the fill-derived `--cinder-accent-solid-hover`, which does not preserve the foreground contrast contract.

`--cinder-accent-solid-active-on-fill` is the pressed fill for solid accent surfaces that carry `--cinder-accent-contrast` labels (primary `Button`, `FloatingAction`). It darkens the light indigo arm by 0.11 to `L=0.41`, increasing white-label contrast to 9.9:1, while retaining a separate token so label-bearing and non-label consumers can diverge when needed. Accent surfaces that do not bear an on-fill label keep using `--cinder-accent-solid-active`.

## Semantic aliases

These tokens name shared layout roles such as padding, gaps, radii, and the shell header’s minimum height. The generated `tokens-base.css` declares them as `:root` variables.

<!-- BEGIN GENERATED TOKEN TABLE: semantic-aliases -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-pad-control` | `var(--cinder-space-2-5)` | Default control padding. |
| `--cinder-pad-card` | `var(--cinder-space-4)` | Default card padding. |
| `--cinder-pad-page` | `var(--cinder-space-6)` | Page side gutter: the inline padding a shell puts around a page of content. |
| `--cinder-shell-header-height` | `52px` | Minimum height of a shell’s header row, shared by the top bar and the sidebar’s brand row. |
| `--cinder-gap-stack` | `var(--cinder-space-3)` | Default vertical stack gap. |
| `--cinder-radius-control` | `var(--cinder-radius-md)` | Default control corner radius alias. |
| `--cinder-radius-surface` | `var(--cinder-radius-lg)` | Default surface corner radius alias. |

<!-- END GENERATED TOKEN TABLE -->

## Status — solid

Single-value status tokens for solid fills like badges and dot indicators. For soft-tinted surfaces (Alert, Toast, Callout) use the semantic triples below instead.

<!-- BEGIN GENERATED TOKEN TABLE: status-solid -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-status-info-solid` | `light-dark(oklch(55% 0.122 238), oklch(78% 0.13 230))` | Info status fill color. |
| `--cinder-status-success-solid` | `light-dark(oklch(60% 0.174 148), oklch(78% 0.14 145))` | Success status fill color. |
| `--cinder-status-warning-solid` | `light-dark(oklch(79% 0.167 75), oklch(82% 0.156 75))` | Warning status fill color. |
| `--cinder-status-danger-solid` | `light-dark(oklch(57% 0.23 27), oklch(67% 0.19 27))` | Danger status fill color. |
| `--cinder-status-danger-contrast` | `light-dark(oklch(100% 0 0), oklch(12% 0.02 25))` | Label color for solid danger fills. Dark-mode danger is ~72% lightness; pure white fails WCAG AA on it, so the dark arm uses a near-black ink instead. |
| `--cinder-status-danger-solid-hover` | `light-dark(oklch(49% 0.201 27), oklch(61% 0.19 27))` | Hover step for solid danger fills, explicitly authored and fitted to the in-gamut chroma maximum at this lightness. |
| `--cinder-status-danger-solid-active` | `light-dark(oklch(42% 0.173 27), oklch(59% 0.18 27))` | Active/pressed step for solid danger fills. The dark arm sits at L 59%, the darkest step at which `status.danger.contrast` still clears 4.5:1 (4.53:1); 56% would read 3.99:1. |
| `--cinder-status-warning-solid-active` | `light-dark(oklch(64% 0.135 75), oklch(66% 0.13 75))` | Active/pressed step for solid warning fills. |
| `--cinder-status-warning-indicator` | `light-dark(var(--cinder-status-warning-solid-active), var(--cinder-status-warning-solid))` | Fill of a lone warning indicator: a status dot, a rail count dot, an attention dot, anything that is the only sign of the warning and carries no text. WCAG 1.4.11 holds it to 3:1 against every surface it sits on. `status.warning.solid` is a bright amber at about 1.9:1 on the light surfaces, which is right for a filled button or band but not for a dot, so the light arm is the darker `solid.active` step (3.0:1 or better on the canvas, the surface, raised and the inset). The dark arm is `status.warning.solid` itself, about 10:1 on the dark surfaces. |
| `--cinder-status-success-contrast` | `light-dark(oklch(15% 0.03 148), oklch(15% 0.03 145))` | Label color for solid success fills. |
| `--cinder-status-warning-contrast` | `light-dark(oklch(22% 0.05 70), oklch(20% 0.04 75))` | Label color for solid warning fills. |
| `--cinder-status-info-contrast` | `light-dark(oklch(100% 0 0), oklch(15% 0.03 230))` | Label color for solid info fills. |
| `--cinder-severity-critical` | `light-dark(oklch(38% 0.18 25), oklch(95% 0.04 25))` | Highest-severity badge foreground. |
| `--cinder-severity-critical-background` | `light-dark(oklch(93% 0.045 25), oklch(24% 0.11 25))` | Highest-severity badge background. |

<!-- END GENERATED TOKEN TABLE -->

The `*-contrast` tokens are the foreground color for text and icons placed on a solid status fill (e.g. a pressed semantic chip). In light mode the accents are dark enough for white text; in dark mode they sit at high lightness, so a dark same-hue color wins. All clear WCAG AA (≥4.5:1) against their paired accent.

## Status — semantic triples

Foreground / background / border triples for soft tinted surfaces. Use these in Alert, Toast, Callout, and anywhere else you need a status surface with semantically-paired text and border.

<!-- BEGIN GENERATED TOKEN TABLE: status-semantic-triples -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-status-info-background` | `light-dark(oklch(95% 0.028 235), color-mix(in oklab, var(--cinder-status-info-solid) 20%, oklch(from var(--cinder-surface) l 0 h)))` | Soft info-tinted surface background. |
| `--cinder-status-info-text` | `light-dark(oklch(46% 0.103 238), oklch(88% 0.071 230))` | Foreground color on the soft info surface. |
| `--cinder-status-info-border` | `light-dark(oklch(80% 0.05 230), oklch(45% 0.08 230))` | Border color on the soft info surface. |
| `--cinder-status-success-background` | `light-dark(oklch(96.5% 0.055 148), color-mix(in oklab, var(--cinder-status-success-solid) 20%, oklch(from var(--cinder-surface) l 0 h)))` | Soft success-tinted surface background. |
| `--cinder-status-success-text` | `light-dark(oklch(44% 0.128 148), oklch(88% 0.11 145))` | Foreground color on the soft success surface. |
| `--cinder-status-success-border` | `light-dark(oklch(80% 0.05 145), oklch(45% 0.09 145))` | Border color on the soft success surface. |
| `--cinder-status-warning-background` | `light-dark(oklch(96.8% 0.035 88), color-mix(in oklab, var(--cinder-status-warning-solid) 20%, oklch(from var(--cinder-surface) l 0 h)))` | Soft warning-tinted surface background. |
| `--cinder-status-warning-text` | `light-dark(oklch(47% 0.109 62), oklch(90% 0.08 75))` | Foreground color on the soft warning surface. |
| `--cinder-status-warning-border` | `light-dark(oklch(80% 0.06 75), oklch(50% 0.1 75))` | Border color on the soft warning surface. |
| `--cinder-status-danger-background` | `light-dark(oklch(95% 0.025 25), color-mix(in oklab, var(--cinder-status-danger-solid) 20%, oklch(from var(--cinder-surface) l 0 h)))` | Soft danger-tinted surface background. |
| `--cinder-status-danger-text` | `light-dark(oklch(49% 0.201 27), oklch(76% 0.14 25))` | Foreground color on the soft danger surface. |
| `--cinder-status-danger-border` | `light-dark(oklch(80% 0.06 25), oklch(62% 0.17 25))` | Border color on the soft danger surface. |
| `--cinder-status-neutral-background` | `light-dark(oklch(94.5% 0.004 255), oklch(31% 0.014 265))` | Soft neutral-tinted surface background. Neutral retains the status-triple shape so components never need ad hoc surface mixing for the default variant. |
| `--cinder-status-neutral-text` | `var(--cinder-text-default)` | Foreground color on the soft neutral surface. |
| `--cinder-status-neutral-border` | `var(--cinder-border)` | Border color on the soft neutral surface. |
| `--cinder-accent-background` | `light-dark(color-mix(in oklch, var(--cinder-accent-solid), var(--cinder-surface) 88%), color-mix(in oklab, var(--cinder-accent-solid) 20%, oklch(from var(--cinder-surface) l 0 h)))` | Soft accent-tinted background: mixed 88% toward the current surface in light, and in dark 20% of the accent over the surface's grey, as the status backgrounds are, so the fill still reads as a pill on a raised surface. |
| `--cinder-selected-background` | `light-dark(color-mix(in oklch, var(--cinder-accent-solid), var(--cinder-surface) 78%), var(--cinder-accent-background))` | Fill of the one selected row in a list or a navigation column: the current page in a vertical NavigationItem (the sidebar and the settings sub-navigation) and the selected StackedListItem (the row open in the detail beside it). Its label stays the default text colour, because accent text is for actions and links. In light mode it is the accent mixed 22% into the surface, a real filled state a clear step from the white panel (owner, 2026-11-19: the soft 12% tint read as a thin outline on a faded page); in dark mode it is the soft accent background. |
| `--cinder-accent-border` | `color-mix(in oklch, var(--cinder-accent-solid), transparent 60%)` | Soft accent-tinted border, the accent color mixed 60% toward transparent. |

<!-- END GENERATED TOKEN TABLE -->

## Transparency checkerboard

Shared checkerboard colors for color-domain components that need to show alpha over a structural pattern.

<!-- BEGIN GENERATED TOKEN TABLE: transparency-checkerboard -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-checker-base` | `light-dark(#fff, oklch(28% 0.02 265))` | Transparency checkerboard base tile, shared by color-domain components. Light mode preserves the historical white/gray grid; dark mode keeps the pattern visible without flashing a white backing inside dark chrome. |
| `--cinder-checker-tile` | `light-dark(#ccc, oklch(38% 0.02 265))` | Transparency checkerboard alternate tile. |

<!-- END GENERATED TOKEN TABLE -->

## Chart series

Categorical chart colors for LineChart, BarChart, AreaChart, and consumers that need to keep custom chart marks aligned with cinder's default series palette.

Each `--cinder-chart-series-*` is a theme-aware design token: it wraps per-theme OKLCH values in `light-dark()`, with the same hue at each index in both themes: blue (the indigo accent's family), pink, orange, green, violet, yellow, teal, red. Each is the lightest, most saturated step of its hue that keeps 3:1 against the surface, the canvas and the raised surface, and the dark arm is a lighter step of the same hue. Neighbouring series stay apart under simulated protanopia and deuteranopia. A series colour is a mark, never text: a legend or label beside a series reads in the default text colour, with a swatch of the series beside it.

<!-- BEGIN GENERATED TOKEN TABLE: chart-series -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-chart-series-1` | `light-dark(oklch(63% 0.19 265), oklch(70.5% 0.138 265))` | Chart series 1. |
| `--cinder-chart-series-2` | `light-dark(oklch(65.5% 0.156 55), oklch(74% 0.164 55))` | Chart series 2: orange. It was the pink at hue 350, which collapses toward blue under deuteranopia; orange against series 1 blue is the standard colour-vision-safe pair (Loupe audit decisions, 2026-12-15). Pink moved to series 3. |
| `--cinder-chart-series-3` | `light-dark(oklch(67.5% 0.247 350), oklch(73.5% 0.175 350))` | Chart series 3: pink (formerly series 2). |
| `--cinder-chart-series-4` | `light-dark(oklch(62.5% 0.136 160), oklch(67.5% 0.137 160))` | Chart series 4. |
| `--cinder-chart-series-5` | `light-dark(oklch(66% 0.205 300), oklch(73% 0.148 300))` | Chart series 5. |
| `--cinder-chart-series-6` | `light-dark(oklch(64.5% 0.127 85), oklch(79% 0.146 85))` | Chart series 6. |
| `--cinder-chart-series-7` | `light-dark(oklch(60% 0.098 200), oklch(70% 0.107 200))` | Chart series 7. |
| `--cinder-chart-series-8` | `light-dark(oklch(66.5% 0.213 25), oklch(73% 0.149 25))` | Chart series 8. |

<!-- END GENERATED TOKEN TABLE -->

## Chart ramp

The value ramps every scale-coloured chart shares, MatrixChart and Spectrogram among them. The sequential ramp runs from `--cinder-chart-ramp-low`, a faint tint of the series-1 blue, to `--cinder-chart-ramp-high`, a vivid full step of the same hue. The diverging ramp runs from `--cinder-chart-ramp-negative` through `--cinder-chart-ramp-neutral`, where a value is zero, to `--cinder-chart-ramp-positive`. In the dark theme the low and middle steps sit near the surface and the strong steps are light, so strength always reads as distance from the page. A cell's number is never a ramp colour: it is black or white, whichever keeps 4.5:1 on its own cell.

<!-- BEGIN GENERATED TOKEN TABLE: chart-ramp -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-chart-ramp-low` | `light-dark(oklch(92% 0.045 265), oklch(38% 0.08 265))` | The lowest value of the sequential chart ramp: a light blue tint. It was 96.5% lightness (1.1:1 on a white page, so the low end of a Spectrogram vanished) until the Loupe audit round three, 2026-12-16; 92% is 1.3:1 on white, visibly a tint in light and still the lightest step of the ramp. |
| `--cinder-chart-ramp-high` | `light-dark(oklch(48% 0.24 265), oklch(78% 0.11 265))` | The highest value of the sequential chart ramp: a vivid, saturated blue. |
| `--cinder-chart-ramp-negative` | `light-dark(oklch(50% 0.22 265), oklch(74% 0.12 265))` | The negative end of the diverging chart ramp: a bright blue. |
| `--cinder-chart-ramp-neutral` | `light-dark(oklch(97.5% 0.008 265), oklch(28% 0.01 265))` | The middle of the diverging chart ramp, where a value is zero: near white, or near the surface in the dark theme. |
| `--cinder-chart-ramp-positive` | `light-dark(oklch(60% 0.18 40), oklch(78% 0.14 50))` | The positive end of the diverging chart ramp: a bright orange. |

<!-- END GENERATED TOKEN TABLE -->

## Type roles

The type scale above is a ladder of sizes, and these roles name its steps by what they are for. There are two kinds of page: an application screen, which is scanned, and an article, which is read from top to bottom. Both draw on the one scale. Retuning a role moves every page that uses it.

<!-- BEGIN GENERATED TOKEN TABLE: type-roles -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-text-page-title` | `var(--cinder-text-3xl)` | Page title size (24px); set it at semibold with --cinder-tracking-display. |
| `--cinder-text-page-title-large` | `1.75rem` | Large page title size (28px), for a roomy page such as the comfortable density; set it at semibold with --cinder-tracking-display. |
| `--cinder-text-display` | `var(--cinder-text-5xl)` | Display size (36px) for a single focal heading; set it at semibold with --cinder-tracking-display. |
| `--cinder-text-heading` | `var(--cinder-text-2xl)` | Heading size (20px), for a heading below the page title; set it at --cinder-font-heading weight, --cinder-leading-heading line height and --cinder-tracking-tight. |
| `--cinder-text-section-title` | `var(--cinder-text-lg)` | Section title size (16px); set it at semibold. |
| `--cinder-text-body` | `var(--cinder-text-base)` | Body text size (14px). |
| `--cinder-text-secondary` | `var(--cinder-text-sm)` | Secondary text size (13px); set it in the muted text color. |
| `--cinder-text-code` | `var(--cinder-text-sm)` | Code size (13px), in the mono font stack. |
| `--cinder-reading-body-font-size` | `var(--cinder-text-xl)` | Reading body text size (18px). |
| `--cinder-reading-body-line-height` | `1.65` | Reading body line height. |
| `--cinder-reading-body-font-weight` | `var(--cinder-font-normal)` | Reading body font weight. |
| `--cinder-reading-body-letter-spacing` | `0` | Reading body letter spacing. |
| `--cinder-reading-small-font-size` | `var(--cinder-text-md)` | Reading small text and caption size (15px). |
| `--cinder-reading-small-line-height` | `var(--cinder-leading-normal)` | Reading small text and caption line height. |
| `--cinder-reading-small-font-weight` | `var(--cinder-font-normal)` | Reading small text and caption font weight. |
| `--cinder-reading-small-letter-spacing` | `0` | Reading small text and caption letter spacing. |
| `--cinder-reading-code-font-size` | `var(--cinder-text-md)` | Reading code size (15px), in the mono font stack. |
| `--cinder-reading-code-line-height` | `1.6` | Reading code line height. |
| `--cinder-reading-code-font-weight` | `var(--cinder-font-normal)` | Reading code font weight. |
| `--cinder-reading-code-letter-spacing` | `0` | Reading code letter spacing. |
| `--cinder-reading-heading-1-font-size` | `var(--cinder-text-5xl)` | Reading heading 1 size (36px). |
| `--cinder-reading-heading-1-line-height` | `var(--cinder-leading-tight)` | Reading heading 1 line height. |
| `--cinder-reading-heading-1-font-weight` | `var(--cinder-font-bold)` | Reading heading 1 font weight. |
| `--cinder-reading-heading-1-letter-spacing` | `var(--cinder-tracking-display)` | Reading heading 1 letter spacing, the display tracking (-0.02em). CSS only, because DTCG has no em unit; $value approximates it in rem at the role's size. |
| `--cinder-reading-heading-2-font-size` | `1.75rem` | Reading heading 2 size (28px). |
| `--cinder-reading-heading-2-line-height` | `var(--cinder-leading-heading)` | Reading heading 2 line height. |
| `--cinder-reading-heading-2-font-weight` | `var(--cinder-font-heading)` | Reading heading 2 font weight. |
| `--cinder-reading-heading-2-letter-spacing` | `var(--cinder-tracking-tight)` | Reading heading 2 letter spacing, the tight tracking (-0.01em). CSS only, because DTCG has no em unit; $value approximates it in rem at the role's size. |
| `--cinder-reading-heading-3-font-size` | `1.375rem` | Reading heading 3 size (22px). |
| `--cinder-reading-heading-3-line-height` | `var(--cinder-leading-snug)` | Reading heading 3 line height. |
| `--cinder-reading-heading-3-font-weight` | `var(--cinder-font-heading)` | Reading heading 3 font weight. |
| `--cinder-reading-heading-3-letter-spacing` | `var(--cinder-tracking-tight)` | Reading heading 3 letter spacing, the tight tracking (-0.01em). CSS only, because DTCG has no em unit; $value approximates it in rem at the role's size. |
| `--cinder-reading-heading-4-font-size` | `var(--cinder-text-xl)` | Reading heading 4 size (18px). |
| `--cinder-reading-heading-4-line-height` | `var(--cinder-leading-snug)` | Reading heading 4 line height. |
| `--cinder-reading-heading-4-font-weight` | `var(--cinder-font-heading)` | Reading heading 4 font weight. |
| `--cinder-reading-heading-4-letter-spacing` | `0` | Reading heading 4 letter spacing. |
| `--cinder-reading-measure` | `52ch` | Reading measure, 52ch: about 68 letters to a line of body text. Set it on the element that carries the reading body size, because ch follows that element's font. CSS only, because DTCG has no ch unit; $value approximates it in rem. |

<!-- END GENERATED TOKEN TABLE -->

### Application roles

| Role | Token | Use it for |
| --- | --- | --- |
| Page title | `--cinder-text-page-title` | The one title of a screen, at `--cinder-font-semibold`. |
| Large page title | `--cinder-text-page-title-large` | The page title of a roomy screen, such as at the comfortable density. |
| Display | `--cinder-text-display` | A single focal heading or figure. |
| Heading | `--cinder-text-heading` | A heading below the page title, at `--cinder-font-heading`. |
| Section title | `--cinder-text-section-title` | The title of a card or section, at semibold. |
| Body | `--cinder-text-body` | The ordinary text of a screen. |
| Secondary | `--cinder-text-secondary` | Supporting text, in `--cinder-text-muted`. |
| Code | `--cinder-text-code` | Code and identifiers, in `--cinder-font-mono`. |

### Reading roles

The measure aims at about 68 letters on a full line of body text. It is `52ch`, not `68ch`, because `ch` is the width of a zero, which is wider than the average letter of running prose, so `68ch` holds about 86 to 95 letters. The count depends on the reader's system font: at the 18px body size, full lines at `52ch` averaged 72 characters in San Francisco and 65 in Roboto.

Each reading role has four tokens, named `--cinder-reading-<role>-font-size`, `-line-height`, `-font-weight` and `-letter-spacing`; use all four together. Set `max-inline-size: var(--cinder-reading-measure)` and the body role on the element that holds the article, because the measure is in `ch` and follows that element's font.

| Role | `<role>` | Use it for |
| --- | --- | --- |
| Body | `body` | The paragraphs and lists of an article. |
| Small and caption | `small` | Captions, footnotes, bylines and asides, usually in `--cinder-text-muted`. |
| Code | `code` | Code samples and inline code, in `--cinder-font-mono`. |
| Heading 1 | `heading-1` | The article's title. |
| Heading 2 | `heading-2` | A part of the article. |
| Heading 3 | `heading-3` | A section inside a part. |
| Heading 4 | `heading-4` | The deepest heading, at the body size and told apart by weight. |

Use application roles for anything a person operates, and reading roles only for long prose. The tokens do not restyle rendered Markdown, and `--cinder-content-width-prose` and `--cinder-content-width-reading` keep their own uses.

#### Article styles

For an article that is already HTML, put the class `cinder-article` on the element around it. The stylesheet does the rest, with no component and no script: headings, paragraphs, links, lists, task lists, quotes, code, tables, images, figures, thematic breaks, footnotes, `kbd`, `details`, definition lists and block math.

```html
<article class="cinder-article">
  <h1>Title</h1>
  <p>Text.</p>
</article>
```

The class sets the reading roles and the measure for you. Text stops at the measure; code, tables and figures may be as wide as the container, so give the article the width those need. A picture keeps its own size, or the `width` you give it, and shrinks when that is wider than the article; a table is as wide as its cells. A wide table or a long code line scrolls inside the article.

The rules skip every element whose class starts with `cinder-`, and everything inside it, so a component in an article looks as it does anywhere else. The outermost component takes the application body size and line height again. Your own unlayered CSS wins over all of it. Block math is styled as MathML `<math display="block">` or KaTeX's `.katex-display`; KaTeX's output needs KaTeX's own stylesheet.

## Density

Density is one axis with three steps, and a page says which once: compact, default or comfortable. The values in the table are the default density. Put `data-density="compact"` or `data-density="comfortable"` on an ancestor (a shell's page outlet, say) and `foundation.css` remaps the tokens for everything inside it. A component or page reads the tokens with `var()` and never branches on the density itself. `--cinder-pad-page` is the page's side gutter and `--cinder-content-width-reading` is the 760px column a page of text, forms, and lists centres in.

- **Compact** is for a page that is a table of operator rows rather than a page of reading. A row drops from 56px to 40px, row padding from 12px by 16px to 8px by 12px, and card padding from 16px to 12px.
- **Default** is Interborough's density: dense application screens, settings and lists.
- **Comfortable** is for a consumer product page that is read rather than scanned. Body text is 15px (16px under a coarse pointer), secondary text 14px, a section title 18px and a page title 28px. Controls are 32, 40 and 48px tall (`sm`, `md`, `lg`; a coarse pointer still raises `sm` and `md` to the 44px touch target). Surfaces round to 16px and controls to 10px, card padding is 20px and the stack gap 16px. In light mode it also switches to the consumer surface ladder: the same white canvas (`oklch(100% 0 255)`, COR-2697) under white surfaces, and muted and subtle text at 42% and 50%. The well is the shared `--cinder-surface-inset` (`oklch(95.5% 0.002 265)`) in every density: comfortable's own `oklch(92.5% 0.005 265)` was set when the light page was gray and the well had to sit under it, and once the page turned white a filled field at that value read as disabled, so the owner chose the lighter one (COR-3601, 2026-12-26). Dark mode is the same in every density.

<!-- BEGIN GENERATED TOKEN TABLE: density -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-density-row-height` | `3.5rem` | Row height: 56px default and comfortable, 40px compact. |
| `--cinder-density-pad-block` | `var(--cinder-space-3)` | Block padding of a row: 12px default and comfortable, 8px compact. |
| `--cinder-density-pad-inline` | `var(--cinder-space-4)` | Inline padding of a row: 16px default and comfortable, 12px compact. |
| `--cinder-density-pad-card` | `var(--cinder-space-4)` | Padding of a card or panel: 16px default, 20px comfortable, 12px compact. |

<!-- END GENERATED TOKEN TABLE -->

## Focus ring

The ring tokens drive the focus-visible outline used across interactive primitives. See [`focus-ring-policy.md`](./focus-ring-policy.md) for when components are expected to render the ring vs. when they delegate to the user agent.

<!-- BEGIN GENERATED TOKEN TABLE: focus-ring -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-ring-width` | `2px` | Focus ring stroke width. A floor, not a preference: WCAG 2.4.13 wants an indicator at least as large as a 2px-thick perimeter of the control. |
| `--cinder-ring-offset` | `0px` | Focus ring offset from the control edge. Zero: the ring sits directly on the control edge with no offset band, so focus reads as one tight 2px line rather than a 4px double band (COR-1498). Filled controls add a private 2px gap instead; see `ring.offset-color`. Emitted as `0px`, not a bare `0`, because the ring recipes add it to `--cinder-ring-width` inside `calc()`, where a unitless zero is a number and invalidates the sum. |
| `--cinder-ring-offset-color` | `var(--cinder-surface-raised)` | Color of the gap band between a focus ring and the control. Filled controls (a solid accent, danger or status fill on the focused element) paint a 2px gap in this color before the ring, so the accent-hued ring sits on the page instead of on a same-hue fill. Unfilled controls use `ring.offset`, which is zero, so they paint no gap. box-shadow cannot paint a transparent gap, so the band needs a real color; it is pinned to `surface.raised`, where controls overwhelmingly live. |
| `--cinder-ring-color` | `light-dark(oklch(from var(--cinder-accent-solid) 0.612 0.16 h), oklch(from var(--cinder-accent-solid) 0.62 0.16 h))` | Focus ring color: the accent hue at 61.2% lightness in light mode and 62% in dark mode, one quiet ring for every control, relative to `accent.solid` so a consumer override re-derives the ring hue. The 2px width and zero offset are `ring.width` and `ring.offset`; `h` tracks the accent hue. |
| `--cinder-ring-on-accent` | `light-dark(oklch(15% 0.035 245), oklch(100% 0 0))` | Ring color used by the FloatingAction primary variant, whose ring sits directly on its accent fill. Light arm is a near-black and dark arm a near-white, both strongly contrasting the page background. Against the fill itself it measures about 3:1 in light mode and about 2.5:1 in dark mode, so other filled controls use a `ring.offset-color` gap and the standard ring instead (focus-ring-policy.md). |

<!-- END GENERATED TOKEN TABLE -->

`--cinder-ring-on-accent` is the focus ring the primary `FloatingAction` paints directly on its accent fill. It uses dark ink in light mode and white in dark mode, which contrasts strongly with the surrounding surface but only about 3:1 (light) and 2.5:1 (dark) with the fill itself. Other filled controls instead paint a `--cinder-ring-offset-color` gap and then the standard `--cinder-ring-color` ring, so the ring sits on the page (see `focus-ring-policy.md`). Regular interactive elements on neutral surfaces use the tight `--cinder-ring-color` ring with no gap.

## Z-index layers

Stacking order is fixed: tooltip < dropdown ≈ popover < backdrop < modal ≈ drawer < toast < focused affordance < drag preview. The standalone `Backdrop` scrim sits just below modal and drawer so it can dim popover-layer chrome while staying beneath dialog surfaces (Modal and Drawer are built on the native `<dialog>` element and render their own scrim via `::backdrop` rather than this layer). Toast sits above modal so confirmations and warnings still reach the user when a modal is open, while the active drag preview remains attached to the pointer above every surface. Override these only if you are integrating cinder into an app with its own established stacking contract.

The token table is the single source of truth. A `z-index` reference must use `var(--cinder-z-*)` without an inline fallback; otherwise a partial stylesheet can silently put two components that name the same layer at different heights. Component-local stacking may use `auto`, `0`, or `1`. A higher local relationship needs an adjacent `cinder-z-index-local:` reason so a reader can tell it from a new global layer.

<!-- BEGIN GENERATED TOKEN TABLE: z-index-layers -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-z-tooltip` | `1000` | Tooltip layer. |
| `--cinder-z-dropdown` | `1100` | Dropdown layer. |
| `--cinder-z-popover` | `1100` | Popover layer. |
| `--cinder-z-backdrop` | `1150` | Modal/drawer backdrop layer. |
| `--cinder-z-modal` | `1200` | Modal/drawer panel layer. |
| `--cinder-z-toast` | `1300` | Toast layer, above modal so confirmations reach users even when a modal is open. |
| `--cinder-z-focused-affordance` | `1350` | Focused-affordance layer. |
| `--cinder-z-drag-preview` | `1400` | Drag-preview layer, the topmost tier. |

<!-- END GENERATED TOKEN TABLE -->

## Overlay surfaces

Shared backdrop, blur, padding, and radius for Modal, Drawer, and Popover. Adjust these once and every overlay primitive picks up the change.

<!-- BEGIN GENERATED TOKEN TABLE: overlay-surfaces -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-overlay-backdrop` | `light-dark(oklch(20% 0.03 245 / 0.25), oklch(8% 0.02 265 / 0.65))` | Overlay backdrop scrim color. The light arm dims the page by a quarter, so the page behind a modal stays readable and the scene stays bright. |
| `--cinder-overlay-blur` | `4px` | Overlay backdrop blur radius. |
| `--cinder-overlay-padding` | `var(--cinder-space-6)` | Overlay panel padding. |
| `--cinder-overlay-radius` | `var(--cinder-radius-lg)` | Overlay panel corner radius. |

<!-- END GENERATED TOKEN TABLE -->

## Scrollbars

Themed native scrollbars for components that opt in via `scrollbar-width` and `::-webkit-scrollbar-*` (notably `ScrollArea`). The thumb alphas are tuned so resolved thumb-on-surface contrast clears WCAG 1.4.11 (3:1) over the common light- and dark-mode surface tokens.

<!-- BEGIN GENERATED TOKEN TABLE: scrollbars -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-scrollbar-size` | `0.625rem` | Scrollbar thickness. |
| `--cinder-scrollbar-track` | `color-mix(in oklch, var(--cinder-polarity-ink), transparent 96%)` | Scrollbar track color. |
| `--cinder-scrollbar-thumb` | `color-mix(in oklch, var(--cinder-polarity-ink), transparent 55%)` | Scrollbar thumb color. |
| `--cinder-scrollbar-thumb-hover` | `color-mix(in oklch, var(--cinder-polarity-ink), transparent 35%)` | Scrollbar thumb hover color. |
| `--cinder-scroll-shadow-color` | `light-dark(oklch(0% 0 0 / 0.14), oklch(0% 0 0 / 0.5))` | The color of a scroll-edge or sticky-column shadow. Black in both themes, never text ink; the dark arm is denser, because a shadow has to be to read against a dark surface. |

<!-- END GENERATED TOKEN TABLE -->

## Button

Component-specific tokens for [`Button`](../../button/src/components/button/button.svelte). The base trio (`bg`, `fg`, `border`) defines the secondary-variant defaults; size tokens scale padding, height, font, and radius across `xs`/`sm`/`md`/`lg`/`xl`. `md` is the AAA touch-target size (44px); `xs` and `sm` are intentionally below AAA — see [`button.a11y.md`](../../button/src/components/button/button.a11y.md) for the rationale.

### Base

<!-- BEGIN GENERATED TOKEN TABLE: button-base -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-button-background` | `var(--cinder-surface-raised)` | Secondary (default) button fill: the raised surface keeps a visible face without competing with the one primary action in the same group. |
| `--cinder-button-foreground` | `var(--cinder-text-default)` | Secondary (default) button label color: default text stays legible on the raised fill in both themes and does not rely on the border for its meaning. |
| `--cinder-button-border` | `var(--cinder-border-control)` | Secondary (default) button border: `border.control` separates its raised fill from the surrounding surface in both themes, reads heavier than a container edge, and becomes the 3:1 `border.contrast` tier under `prefers-contrast: more`. |
| `--cinder-button-radius` | `var(--cinder-radius-full)` | Default button corner radius. |

<!-- END GENERATED TOKEN TABLE -->

### Size: xs

<!-- BEGIN GENERATED TOKEN TABLE: button-size-xs -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-button-padding-x-xs` | `var(--cinder-space-1-5)` | Extra-small button horizontal padding. |
| `--cinder-button-padding-y-xs` | `var(--cinder-space-0-5)` | Extra-small button vertical padding. |
| `--cinder-button-height-xs` | `var(--cinder-control-height-xs)` | Extra-small button height: `control.height.xs` (24px). |
| `--cinder-button-font-size-xs` | `var(--cinder-text-xs)` | Extra-small button label font size. |
| `--cinder-button-radius-xs` | `var(--cinder-radius-full)` | Extra-small button corner radius. |

<!-- END GENERATED TOKEN TABLE -->

### Size: sm

<!-- BEGIN GENERATED TOKEN TABLE: button-size-sm -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-button-padding-x-sm` | `var(--cinder-space-3)` | Small button horizontal padding. |
| `--cinder-button-padding-y-sm` | `var(--cinder-space-1)` | Small button vertical padding (4px), so a 16px icon, the padding and the border fit inside the 28px `control.height.sm`. |
| `--cinder-button-height-sm` | `var(--cinder-control-height-sm)` | Small button height: `control.height.sm` (28px), so a small Button lines up with a toolbar SegmentedControl and a toolbar Chip. |
| `--cinder-button-font-size-sm` | `var(--cinder-text-sm)` | Small button label font size. |
| `--cinder-button-radius-sm` | `var(--cinder-radius-full)` | Small button corner radius. |

<!-- END GENERATED TOKEN TABLE -->

### Size: md

<!-- BEGIN GENERATED TOKEN TABLE: button-size-md -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-button-padding-x-md` | `var(--cinder-space-4)` | Medium button horizontal padding. |
| `--cinder-button-padding-y-md` | `var(--cinder-space-1-5)` | Medium button vertical padding. |
| `--cinder-button-height-md` | `var(--cinder-control-height-md)` | Medium button height: `control.height.md` (32px). |
| `--cinder-button-font-size-md` | `var(--cinder-text-sm)` | Medium button label font size. |
| `--cinder-button-radius-md` | `var(--cinder-radius-full)` | Medium button corner radius. |

<!-- END GENERATED TOKEN TABLE -->

### Size: lg

<!-- BEGIN GENERATED TOKEN TABLE: button-size-lg -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-button-padding-x-lg` | `var(--cinder-space-3)` | Large button horizontal padding. |
| `--cinder-button-padding-y-lg` | `var(--cinder-space-2)` | Large button vertical padding. |
| `--cinder-button-height-lg` | `var(--cinder-control-height-lg)` | Large button height: `control.height.lg` (40px). |
| `--cinder-button-font-size-lg` | `var(--cinder-text-md)` | Large button label font size. |
| `--cinder-button-radius-lg` | `var(--cinder-radius-full)` | Large button corner radius. |

<!-- END GENERATED TOKEN TABLE -->

## Component tokens

Component-owned custom-property theming surfaces, one section per component (besides [`Button`](#button) above, and `Toggle`, whose two component-owned tokens are documented in the [Borders](#borders) section instead). Each section documents the corpus-owned default for the component's public `--cinder-*` tokens; component-owned state, density, and size variants that intentionally override those defaults are documented in the component's own README.

### Accordion Item

<!-- BEGIN GENERATED TOKEN TABLE: accordion-item -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-accordion-item-trigger-gap` | `var(--cinder-space-4)` | Gap between the trigger's disclosure icon and label. |
| `--cinder-accordion-item-trigger-padding-block` | `var(--cinder-space-4)` | Trigger block padding. |
| `--cinder-accordion-item-trigger-padding-inline` | `var(--cinder-space-5)` | Trigger inline padding. |
| `--cinder-accordion-item-trigger-font-size` | `var(--cinder-text-base)` | Trigger label font size. |
| `--cinder-accordion-item-trigger-font-weight` | `var(--cinder-font-semibold)` | Trigger label font weight. |
| `--cinder-accordion-item-panel-inner-padding-block-start` | `var(--cinder-space-4)` | Panel content padding, block-start edge. |
| `--cinder-accordion-item-panel-inner-padding-block-end` | `var(--cinder-space-5)` | Panel content padding, block-end edge. |
| `--cinder-accordion-item-panel-inner-padding-inline` | `var(--cinder-space-5)` | Panel content inline padding. |
| `--cinder-accordion-item-panel-font-size` | `var(--cinder-text-base)` | Panel content font size. |
| `--cinder-accordion-item-panel-line-height` | `var(--cinder-leading-normal)` | Panel content line height. |

<!-- END GENERATED TOKEN TABLE -->

### Action Row

<!-- BEGIN GENERATED TOKEN TABLE: action-row -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-action-row-padding-block` | `var(--cinder-space-3)` | Row block padding (default density). |
| `--cinder-action-row-padding-inline` | `var(--cinder-space-4)` | Row inline padding (default density). |
| `--cinder-action-row-layout-column-gap` | `var(--cinder-space-3)` | Grid column gap between leading/body/trailing regions. |
| `--cinder-action-row-layout-row-gap` | `var(--cinder-space-2)` | Grid row gap between leading/body/trailing regions. |
| `--cinder-action-row-body-gap` | `var(--cinder-space-1)` | Gap between title, description, and meta lines. |
| `--cinder-action-row-title-font-size` | `var(--cinder-text-sm)` | Title font size. |
| `--cinder-action-row-description-font-size` | `var(--cinder-text-sm)` | Description font size. |
| `--cinder-action-row-meta-font-size` | `var(--cinder-text-xs)` | Meta line font size. |
| `--cinder-action-row-trailing-gap` | `var(--cinder-space-2)` | Gap between items in the trailing region. |

<!-- END GENERATED TOKEN TABLE -->

### Alert

<!-- BEGIN GENERATED TOKEN TABLE: alert -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-alert-info` | `light-dark(oklch(45% 0.14 245), oklch(78% 0.15 245))` | Alert `info` tone ring/status-base color, single-consumer (alert.css); encodes the light/dark pair directly here so alert.css stays var()-only. |

<!-- END GENERATED TOKEN TABLE -->

### Avatar Group

<!-- BEGIN GENERATED TOKEN TABLE: avatar-group -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-avatar-group-overlap` | `var(--cinder-space-1)` | Horizontal overlap between stacked avatars. The group declares its own default on itself, 12% of the avatar size, so the overlap follows the size and never exceeds the 15% cap, and this root value (4px, the 12% of a 40px medium avatar) only stands where a group has not declared one. It was 10px (25% of a medium avatar) until the Loupe audit round three, 2026-12-16, which clipped the second letter of every initials pair. Set it on one group through the group's `overlap` prop. |

<!-- END GENERATED TOKEN TABLE -->

### Card

<!-- BEGIN GENERATED TOKEN TABLE: card -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-card-mobile-bleed` | `var(--cinder-space-4)` | Horizontal bleed a card's mobile layout extends past its container on each side. |

<!-- END GENERATED TOKEN TABLE -->

### Carousel

<!-- BEGIN GENERATED TOKEN TABLE: carousel -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-carousel-slide-size` | `100%` | Slide inline-size as a percentage of the viewport. `$value` (100) is the percentage number, not a dimension -- CSS `100%` has no DTCG dimension representation. Excluded from the published resolved-context JSON (`nonRepresentableValue`) so a generic consumer does not apply a bare unitless `100` as a CSS length. |
| `--cinder-carousel-gap` | `var(--cinder-space-3)` | Gap between slides. |
| `--cinder-carousel-aspect-ratio` | `16 / 9` | Slide aspect ratio (16:9). `$value` is the ratio as a number (16/9); `cssRecipe` emits the exact `16 / 9` CSS `aspect-ratio` syntax. Excluded from the published resolved-context JSON (`nonRepresentableValue`) so a generic consumer does not apply the bare ratio number as a CSS `aspect-ratio` value. |
| `--cinder-carousel-dot-size` | `0.5rem` | Pagination dot painted size (the current dot is two and a half times as wide); its 24px hit area, 44px on a coarse pointer, is a pseudo-element. |

<!-- END GENERATED TOKEN TABLE -->

### Code Block

<!-- BEGIN GENERATED TOKEN TABLE: code-block -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-code-block-background` | `var(--cinder-surface-inset)` | Code surface background: the recessed inset well in both themes, so a code block inside a white card or panel reads as sunk into it rather than as a second white box. Owner decision, 2026-11-16. Shiki's github-light colors that fall under AA on the light inset are lifted to Cinder text roles in code-block.css; see check-token-contrast-code-block.test.ts. |
| `--cinder-code-block-edge` | `var(--cinder-border)` | The block's edge: the structural hairline every panel draws, so the code field keeps a complete frame (1.5:1 or more on a card, Loupe UI-300) without outweighing the panel around it. A host with the same inset fill sets the stronger edge, as Chat and ApprovalCard do. |
| `--cinder-code-block-font-size` | `var(--cinder-text-sm)` | Code text font size. |
| `--cinder-code-block-height` | `auto` | Block height. Real value is CSS `auto` (intrinsic content height); DTCG's dimension type has no keyword form, so `$value` is a non-authoritative placeholder and `cssRecipe` governs emission. Flagged in the CIN-472 PR body as a type-system limitation, not a design decision. Excluded from the published resolved-context JSON (`nonRepresentableValue`) so a generic consumer applying `$value` literally does not collapse the block to zero height. |
| `--cinder-code-block-line-height` | `var(--cinder-leading-relaxed)` | Code text line height. |
| `--cinder-code-block-padding` | `var(--cinder-space-4)` | Code viewport padding. |
| `--cinder-code-block-number` | `oklch(82% 0.14 75)` | The amber a numeric literal is drawn in on the dark theme, where Shiki's `github-dark` paints a number in the same blue as a key. Read only by the dark swap, so the light theme keeps the highlighter's own color. Close to the dark warning fill, but its own token, because the fill must not be consumed as text. |

<!-- END GENERATED TOKEN TABLE -->

### Data Table

<!-- BEGIN GENERATED TOKEN TABLE: data-table -->

| Token                        | Default | Description                     |
| ---------------------------- | ------- | ------------------------------- |
| `--cinder-data-table-height` | `24rem` | Default scroll-viewport height. |

<!-- END GENERATED TOKEN TABLE -->

### Docked Action Bar

<!-- BEGIN GENERATED TOKEN TABLE: docked-action-bar -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-docked-action-bar-shadow-color` | `light-dark(oklch(0% 0 0 / 0.08), oklch(0% 0 0 / 0.4))` | The color of the card variant's upward shadow. Black in both themes; the dark arm is denser, because a shadow has to be to read against a dark surface. |

<!-- END GENERATED TOKEN TABLE -->

### Feed Event

<!-- BEGIN GENERATED TOKEN TABLE: feed-event -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-feed-event-rail-size` | `var(--cinder-space-6)` | Rail marker box size (width and height). |

<!-- END GENERATED TOKEN TABLE -->

### File Upload

<!-- BEGIN GENERATED TOKEN TABLE: file-upload -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-file-upload-background` | `var(--cinder-surface)` | Dropzone background. |
| `--cinder-file-upload-border-color` | `var(--cinder-border-control)` | Dropzone border color. |
| `--cinder-file-upload-progress-background` | `var(--cinder-surface-inset)` | Progress bar track background. |
| `--cinder-file-upload-progress-fill` | `var(--cinder-accent-solid)` | Progress bar fill. |

<!-- END GENERATED TOKEN TABLE -->

### Kanban Board

<!-- BEGIN GENERATED TOKEN TABLE: kanban-board -->

| Token                               | Default                        | Description          |
| ----------------------------------- | ------------------------------ | -------------------- |
| `--cinder-kanban-column-width`      | `18rem`                        | Column inline-size.  |
| `--cinder-kanban-column-gap`        | `var(--cinder-space-4)`        | Gap between columns. |
| `--cinder-kanban-column-background` | `var(--cinder-surface-raised)` | Column background.   |
| `--cinder-kanban-card-background`   | `var(--cinder-surface)`        | Card background.     |

<!-- END GENERATED TOKEN TABLE -->

### Map Marker

<!-- BEGIN GENERATED TOKEN TABLE: map-marker -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-map-marker-fill` | `var(--cinder-surface-raised)` | The marker's body and anchor fill: the raised surface, so a marker reads as a chip over the map. |
| `--cinder-map-marker-ink` | `var(--cinder-text-default)` | The marker's text color on its fill. |
| `--cinder-map-marker-live-fill` | `var(--cinder-surface-inverse)` | A live marker's fill: the inverse surface, so the one that is happening now stands out from the rest. |
| `--cinder-map-marker-live-ink` | `var(--cinder-text-inverse)` | A live marker's text color on its inverse fill. |

<!-- END GENERATED TOKEN TABLE -->

### Marquee

<!-- BEGIN GENERATED TOKEN TABLE: marquee -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-marquee-duration` | `24s` | Default scroll duration for one full loop. |
| `--cinder-marquee-gap` | `var(--cinder-space-6)` | Gap between marquee items. |

<!-- END GENERATED TOKEN TABLE -->

### Modal

<!-- BEGIN GENERATED TOKEN TABLE: modal -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-modal-backdrop` | `var(--cinder-overlay-backdrop)` | `::backdrop` fill color override point. A consumer override should target `::backdrop` directly for cross-engine reliability. |
| `--cinder-modal-edge` | `light-dark(var(--cinder-border), color-mix(in oklch, var(--cinder-border-ink), transparent 95%))` | The Modal panel's one-pixel structural edge. `border` in the light arm; a 5% step over `border.ink` in dark, quieter than `border.muted`, so the edge stays at most 1.5:1 against the page under the dimmed backdrop. |

<!-- END GENERATED TOKEN TABLE -->

### Selectable Row

<!-- BEGIN GENERATED TOKEN TABLE: selectable-row -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-selectable-row-padding-block` | `var(--cinder-space-3)` | Row block padding (default density). |
| `--cinder-selectable-row-padding-inline` | `var(--cinder-space-4)` | Row inline padding (default density). |
| `--cinder-selectable-row-column-gap` | `var(--cinder-space-2)` | Gap between the row's leading/primary/trailing regions. |
| `--cinder-selectable-row-content-gap` | `var(--cinder-space-1)` | Gap between primary content lines. |
| `--cinder-selectable-row-leading-gap` | `var(--cinder-space-3)` | Gap between the leading control and label. |
| `--cinder-selectable-row-trailing-actions-gap` | `var(--cinder-space-2)` | Gap between trailing action items. |

<!-- END GENERATED TOKEN TABLE -->

### Side Navigation

<!-- BEGIN GENERATED TOKEN TABLE: side-navigation -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-side-navigation-list-gap` | `var(--cinder-space-0-5)` | Gap between top-level navigation items: 2px, so a 30px row sits on a 32px pitch. |

<!-- END GENERATED TOKEN TABLE -->

### Spinner

<!-- BEGIN GENERATED TOKEN TABLE: spinner -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-spinner-indicator` | `currentColor` | Spinner arc color. Default is `currentColor` (inherits from context); the reduced-motion static state re-asserts the same track-color fallback explicitly. `$value` aliases `text.default` as the closest resolvable stand-in for `currentColor`'s typical resolution. Excluded from the published resolved-context JSON (`nonRepresentableValue`) so a generic consumer does not apply this fixed color in place of the real, context-inheriting `currentColor`. |
| `--cinder-spinner-size` | `1.5rem` | Spinner diameter (md default; 24px). |

<!-- END GENERATED TOKEN TABLE -->

### Stacked Sections

<!-- BEGIN GENERATED TOKEN TABLE: stacked-sections -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-stacked-sections-gap` | `var(--cinder-space-2)` | Gap between sections before they stack. |
| `--cinder-stacked-sections-inset` | `var(--cinder-space-4)` | How far each covered section's side edges step in per section stacked above it. |
| `--cinder-stacked-sections-offset` | `var(--cinder-space-12)` | How much of each covered section stays visible above the next one. |
| `--cinder-stacked-sections-runway` | `var(--cinder-space-0)` | Extra scroll space after the last section, so it stays pinned for a while. |

<!-- END GENERATED TOKEN TABLE -->

### Statistic

<!-- BEGIN GENERATED TOKEN TABLE: statistic -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-statistic-row-gap` | `var(--cinder-space-1)` | Gap between label/value/change rows. |
| `--cinder-statistic-column-gap` | `var(--cinder-space-3)` | Gap between statistic columns when laid out inline. |
| `--cinder-statistic-label-font-size` | `var(--cinder-text-sm)` | Label font size. |
| `--cinder-statistic-value-font-size` | `var(--cinder-text-4xl)` | Value font size. |
| `--cinder-statistic-value-font-weight` | `var(--cinder-font-semibold)` | Value font weight. |
| `--cinder-statistic-value-line-height` | `1.1` | Value line height (unitless). |
| `--cinder-statistic-change-gap` | `var(--cinder-space-1)` | Gap between the change indicator icon and its label. |
| `--cinder-statistic-change-font-size` | `var(--cinder-text-sm)` | Change indicator font size. |
| `--cinder-statistic-trend-width` | `5rem` | Width of the trend sparkline when it shares the value row. |
| `--cinder-statistic-trend-height` | `2rem` | Height of the trend sparkline. |

<!-- END GENERATED TOKEN TABLE -->

### Statistic Group

<!-- BEGIN GENERATED TOKEN TABLE: statistic-group -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-statistic-group-gap` | `var(--cinder-space-4)` | Gap between statistic cards. |
| `--cinder-statistic-group-card-padding` | `var(--cinder-space-4)` | Padding inside each statistic card. |
| `--cinder-statistic-group-shared-cell-padding` | `var(--cinder-space-4)` | Padding inside each cell in the shared-border layout mode. |

<!-- END GENERATED TOKEN TABLE -->

### Status Dot

<!-- BEGIN GENERATED TOKEN TABLE: status-dot -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-status-dot-color` | `var(--cinder-text-muted)` | Dot fill color (default, no status set). |
| `--cinder-status-dot-size` | `0.625rem` | Dot diameter (md default; 10px). |

<!-- END GENERATED TOKEN TABLE -->

### Table Header

<!-- BEGIN GENERATED TOKEN TABLE: table-header -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-table-header-background` | `transparent` | Fill painted by header cells over the table header surface. The default is transparent, so sticky headers retain their opaque backdrop. |
| `--cinder-table-header-foreground` | `var(--cinder-text-muted)` | Text color in unsorted header cells. |
| `--cinder-table-header-sorted-foreground` | `var(--cinder-text-default)` | Text color in the currently sorted header cell. |
| `--cinder-table-header-font-size` | `var(--cinder-text-xs)` | Font size of a column header and its sort button. |
| `--cinder-table-header-padding-block` | `var(--cinder-space-2)` | Block padding of a comfortable header cell. |
| `--cinder-table-header-padding-inline` | `var(--cinder-space-3)` | Inline padding of a comfortable or condensed header cell. |
| `--cinder-table-header-padding-block-condensed` | `var(--cinder-space-1)` | Block padding of a condensed header cell. |
| `--cinder-table-header-padding-block-spacious` | `var(--cinder-space-3)` | Block padding of a spacious header cell. |
| `--cinder-table-header-padding-inline-spacious` | `var(--cinder-space-4)` | Inline padding of a spacious header cell. |

<!-- END GENERATED TOKEN TABLE -->

### Table Of Contents

<!-- BEGIN GENERATED TOKEN TABLE: table-of-contents -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-table-of-contents-link-color` | `var(--cinder-text-muted)` | Inactive link color. |
| `--cinder-table-of-contents-link-active-color` | `var(--cinder-text-default)` | Active link color. |
| `--cinder-table-of-contents-link-indent-step` | `var(--cinder-space-3)` | Indent added per heading-depth level. |

<!-- END GENERATED TOKEN TABLE -->

### Theme Switch

<!-- BEGIN GENERATED TOKEN TABLE: theme-switch -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-theme-switch-system-thumb` | `light-dark(var(--cinder-surface-raised), var(--cinder-fill-track))` | The thumb behind the selected icon when System is selected, on the neutral inset track. Light arm: the raised surface (white). Dark arm: `fill.track`, because the raised surface sits only 1.06:1 from the inset track there and the selected segment did not read as lifted. |
| `--cinder-theme-switch-sky-track` | `light-dark(oklch(93% 0.04 235), oklch(70% 0.09 235))` | The track while Light is selected: a pale sky. |
| `--cinder-theme-switch-sky-border` | `light-dark(oklch(62% 0.1 235), oklch(60% 0.1 235))` | The track's edge while Light is selected. |
| `--cinder-theme-switch-sky-icon` | `oklch(32% 0.014 245)` | An unselected icon on the sky track. |
| `--cinder-theme-switch-sky-icon-hover` | `oklch(20% 0.018 245)` | A hovered icon on the sky track. |
| `--cinder-theme-switch-sky-icon-selected` | `oklch(20% 0.018 245)` | The selected icon on the sky track, over the thumb. |
| `--cinder-theme-switch-sky-thumb` | `light-dark(oklch(100% 0 255), oklch(92% 0.01 245))` | The thumb behind the selected icon on the sky track. |
| `--cinder-theme-switch-night-track` | `oklch(25% 0.05 265)` | The track while Dark is selected: a deep night. |
| `--cinder-theme-switch-night-border` | `light-dark(oklch(38% 0.05 265), oklch(58% 0.05 265))` | The track's edge while Dark is selected. |
| `--cinder-theme-switch-night-icon` | `oklch(80% 0.03 265)` | An unselected icon on the night track. |
| `--cinder-theme-switch-night-icon-hover` | `oklch(97% 0.01 265)` | A hovered icon on the night track. |
| `--cinder-theme-switch-night-icon-selected` | `oklch(97% 0.01 265)` | The selected icon on the night track, over the thumb. |
| `--cinder-theme-switch-night-thumb` | `oklch(42% 0.06 265)` | The thumb behind the selected icon on the night track. |
| `--cinder-theme-switch-thumb-shadow-color` | `oklch(0% 0 0 / 0.25)` | The color of the thumb's small drop shadow, in every track and theme. |

<!-- END GENERATED TOKEN TABLE -->

### Tree

<!-- BEGIN GENERATED TOKEN TABLE: tree -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-tree-drop-line-color` | `var(--cinder-accent-solid)` | Drop-target indicator line/ring color. |
| `--cinder-tree-drop-line-thickness` | `2px` | Drop-target indicator line thickness. |
| `--cinder-tree-item-dragging-opacity` | `0.55` | Opacity of an item's row while being dragged. |

<!-- END GENERATED TOKEN TABLE -->

### Virtual List

<!-- BEGIN GENERATED TOKEN TABLE: virtual-list -->

| Token                          | Default | Description                     |
| ------------------------------ | ------- | ------------------------------- |
| `--cinder-virtual-list-height` | `20rem` | Default scroll-viewport height. |

<!-- END GENERATED TOKEN TABLE -->

### Week Schedule

<!-- BEGIN GENERATED TOKEN TABLE: week-schedule -->

| Token | Default | Description |
| --- | --- | --- |
| `--cinder-week-schedule-today-background` | `color-mix(in oklch, var(--cinder-text-default), transparent 92%)` | Today's row fill -- `text-default` at 8% opacity, so the row stays visibly separate on a raised card and on the page canvas in both themes. |

<!-- END GENERATED TOKEN TABLE -->

### Terminal ANSI foreground ramp

The 16-slot ANSI foreground ramp is intended for read-only terminal output. It keeps the familiar ANSI ordering while providing explicit light/dark values that are contrast-tested against the terminal inset surface.

| Token | Purpose |
| --- | --- |
| `--cinder-terminal-ansi-black` through `--cinder-terminal-ansi-bright-white` | ANSI 0–15 foreground slots |
