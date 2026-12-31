# Cinder Platform Feature Policy

**Container width, not viewport width. Native top-layer over hand-rolled geometry.** Those are the two rules every component author must internalize (the [full statements](#the-two-rules-every-component-author-must-internalize) are below). This document is the classification system that backs them: it decides which modern CSS and HTML feature carries correctness, which is progressive enhancement, and which Cinder avoids for now — so components and their `.a11y.md` files don't each re-litigate browser support.

It is the umbrella over three companion policies, which remain authoritative for their domain: [`OVERLAY-POLICY.md`](./OVERLAY-POLICY.md) (`<dialog>`, Popover API, CSS Anchor Positioning, `inert`, top-layer, focus, escape, scroll-lock), [`RESPONSIVE-POLICY.md`](./RESPONSIVE-POLICY.md) (container vs. viewport queries), [`NATIVE-FORM-POLICY.md`](./NATIVE-FORM-POLICY.md) (`field-sizing`, `accent-color`, dialog forms, native validation pseudo-classes), and [`../../documentation/focus-ring-policy.md`](../../documentation/focus-ring-policy.md) (the focus-ring token recipe and forced-colors fallback).

## Support tiers

Every modern feature Cinder uses falls into exactly one tier. The tier decides whether the feature may carry correctness or only enhancement.

- **Tier 1 — Use directly.** Baseline. Cinder relies on it for correct behavior with no `@supports` guard and no JavaScript fallback. A browser without it is outside Cinder's support window.
- **Tier 2 — Progressive enhancement.** May improve presentation or ergonomics, but a guarded fallback must keep the component correct and usable. Guard with `@supports` (CSS) or runtime feature detection (JS). Never the sole path to a required state.
- **Tier 3 — Avoid for core.** Not yet dependable enough across Cinder's support window to own behavior. Allowed only as a non-essential, fully-optional layer that degrades to nothing.

## Feature classification

| Feature | Tier | Rule | Owner doc |
| --- | --- | --- | --- |
| `@layer` (cascade layers) | 1 | All component CSS lives in `@layer cinder.*`. Required — the layer order is the cascade contract. | — |
| CSS Nesting | 1 | Use directly. | — |
| `:has()` | 1 | Use directly for relational styling. | — |
| Container queries (`@container`, `container-type`) | 1 | **Default** for component-owned responsive behavior. A component that reacts to its own inline size queries its own container. | `RESPONSIVE-POLICY.md` |
| Viewport queries / `matchMedia` | 1 (scoped) | Reserved for **viewport-owned** behavior only (app shells, drawers, modality switches). Using a viewport breakpoint for what is really a container constraint is a policy violation — the audit reports these. | `RESPONSIVE-POLICY.md` |
| `<dialog>` + `showModal()` | 1 | The modal baseline. Native top-layer and `inert` behavior, no manual app-wide inerting. | `OVERLAY-POLICY.md` |
| `inert` | 1 | Use directly for scoped inerting. | `OVERLAY-POLICY.md` |
| `<details>` + `<summary>` | 1 | The disclosure baseline (Accordion, Collapsible, Faq), and for any disclosure that must work before, or without, hydration: use it directly. Closed content is in server HTML and opens with no script. SideNavigationGroup and MegaMenu use it too. DisclosureTrigger (given a `region`), ErrorState, StackedListItem and ApprovalCard draw theirs with it too. Server HTML puts no `aria-expanded` on a summary, because the browser reports the state itself. SideNavigationGroup and MegaMenu add it once hydrated; the others never do. It has no `disabled`, so a disabled one takes `aria-disabled`, `tabindex="-1"` and no pointer events. | — |
| `<details name>` | 2 | Closes the other items of a single-open Accordion before any script runs. Where unsupported, several items can stand open until hydration, and every one stays readable. | — |
| `::details-content` + `interpolate-size` | 2 | The Collapsible slide. A browser without them drops the rule and opens at once. | — |
| `::details-content` as a layout box | 2 | MegaMenu gives the open section's content its own line under the row of triggers, with the list items and `<details>` adding no box. Guarded with `@supports selector(::details-content)`; a browser without it draws each panel under its own trigger. DisclosureTrigger, ApprovalCard and StackedListItem add no box for their `<details>` the same way; without it a region opens inside the `<details>`. StackedListItem's `<details>` holds its summary alone and the row's grid places that box, so it needs no fallback. | — |
| `hidden="until-found"` + `beforematch` | 2 | Inactive Tabs panels, and the panels a `SegmentedControl` tablist's caller owns: in server HTML, revealed by a fragment link or find-in-page before and after script. A browser without it treats it as plain `hidden`, so a tab's link reaches a panel only once the page runs. The foundation `[hidden]` rule skips it. | — |
| `@starting-style` | 1 | Use directly for enter transitions; pair with a reduced-motion path. | — |
| `text-wrap` (`balance`/`pretty`) | 1 | Use directly — purely presentational, degrades to normal wrapping. | — |
| `accent-color` | 1 (scoped) | Keep for native controls that retain native painting. Custom-painted controls (Checkbox, RadioGroup, Toggle) intentionally opt out. | `NATIVE-FORM-POLICY.md` |
| `content-visibility` | 2 | Performance enhancement only; never gate visibility or correctness on it. | — |
| `overflow-anchor: none` | 1 (scoped) | Opt-OUT only, on a scroll container that performs its own scroll anchoring. VirtualList's `dynamicSize` mode corrects the offset itself when a measured row differs from its estimate; leaving native anchoring on makes the browser apply the same delta as well and the viewport over-scrolls by the row's size difference. Never disable it on a container that is not doing manual correction, and never rely on it being _supported_ — where it is unsupported the browser simply does not anchor, which is the behavior the manual path already assumes. | — |
| `scrollbar-gutter: stable` | 1 (scoped) | Reserves the gutter on a scroll container whose CONTENT WIDTH must not depend on scrollbar presence. VirtualList's `dynamicSize` mode invalidates measured row heights when the available width changes, so a scrollbar appearing and disappearing would otherwise drive an invalidation loop. Purely presentational where unsupported — the gutter simply is not reserved and the existing width-change invalidation still handles it correctly, just less efficiently. | — |
| `subgrid` | 2 | Allowed for nested alignment **with a fallback grid/flex layout**. Guard with `@supports (grid-template-columns: subgrid)`. | — |
| Popover API (`popover`, `showPopover`, `hidePopover`) | 2 | Native path for trigger-owned menus, guarded by runtime `showPopover` detection. Falls back to the shared anchored-overlay helper. Navigation's collapsed menu, Sidebar, Dropdown's menu, SpeedDial's actions and Popover's panel also open from server HTML with `popovertarget`, and a browser without `:popover-open` draws the navigation links and the sidebar in line and hides the dropdown menu, the dial's actions and the popover's panel until a script takes them over. | `OVERLAY-POLICY.md` |
| CSS Anchor Positioning (`anchor-name`, `position-anchor`, `anchor()`) | 2 | Progressive enhancement on top of the Popover-API path; guard with `@supports`. Never required for positioning correctness. Not used for virtual (pointer/caret/selection) anchors. | `OVERLAY-POLICY.md` |
| `field-sizing: content` | 2 | Textarea enhancement guarded by `@supports`; rows + resize is the fallback. | `NATIVE-FORM-POLICY.md` |
| Native validation pseudo-classes (`:invalid`, `:user-invalid`) | 2 | Low-priority fallback only. Explicit Cinder error state + `aria-invalid` always wins. | `NATIVE-FORM-POLICY.md` |
| `scrollend` event | 2 | Progressive enhancement for settle detection on native scroll containers (Carousel, ScrollArea drag). Feature-detected per element (`'onscrollend' in element`); the existing debounce-based settle timer is the required fallback and must produce an identical result. Never the sole path to a required state. | — |
| `@scope` | 3 | Not adopted. `@layer` + class scoping covers our needs; revisit when support broadens. | — |
| Scroll-driven animations (`animation-timeline: scroll()`) | 3 | Presentation-only edge fades (`_scroll-fade.css`). Never the sole signal that content is scrollable; the `overflowFade` attribute path is authoritative and must keep working with zero scroll-timeline support. | — |

`light-dark()` and `color-mix()` are deliberately absent from the table: they are theming primitives owned by the token system (`tokens-base.css` / `documentation/theming.md`), not component-level feature decisions. A component must never `@supports`-detect or call them directly — it consumes `--cinder-*` tokens and lets the token layer decide how those resolve per theme.

## The two rules every component author must internalize

1. **Container width, not viewport width.** If a component changes because _its own_ box is narrow, it must use a container query, not a viewport media query. Viewport queries are only for things the viewport genuinely owns. The documented exceptions are listed in `RESPONSIVE-POLICY.md`, and the viewport queries left in component CSS under [Enforcement](#enforcement).
2. **Native top-layer over hand-rolled geometry.** Prefer `<dialog>` and the Popover API + Anchor Positioning over manual document listeners and Floating UI where the native primitive fits — but always behind the Tier-2 guards in `OVERLAY-POLICY.md`. Virtual anchors (pointer, caret, text selection) stay on the shared anchored-overlay helper with a Floating UI virtual element; CSS Anchor Positioning is intentionally not used for those.

## Enforcement

`bun ../../packages/component-tooling/scripts/check-platform-features.ts` (run from `components/core`) reports current usage of every classified feature and flags hard-coded viewport breakpoints in component CSS so a reviewer can confirm each is viewport-owned (allowed) rather than a container-constraint in disguise (a Tier-1 violation). The feature inventory is a **report**, not a hard gate: deliberate adoption is the goal, so the command surfaces usage for human judgment rather than banning features outright. Viewport breakpoints are the one gated part: `lint` runs the audit with `--strict`, which fails on a viewport `@media` width query that `scripts/platform-viewport-baseline.json` does not list. Rewrite a new one as a container query, or, when the viewport genuinely owns it, grandfather it with `--update-baseline`.

Every entry then in the baseline was reviewed on 2026-11-16 (COR-2394); SpeedDial's was added on 2026-12-30, and Popover's on 2026-12-30. Banner, EmptyState, ErrorState, Inspector and InspectorRow moved to container queries, and DescriptionList's framed `fields` surface followed the Inspector's on 2026-11-18. These are viewport-owned and stay:

- **SpeedDial's served sideways column** (`speed-dial.css`, `@media (max-width: 40rem)`). A `left` or `right` dial that no script has taken over is a popover in the top layer: it has no container to query and nothing to measure the room beside its trigger, so the viewport's width says whether a row fits (COR-3686).

- **Popover's served sheet** (`popover.css`, `@media (width < 640px)`). A panel no script has taken over is a popover in the top layer, so the viewport says whether it docks to the bottom edge, at the default `sheetBelow` (COR-3698).
- **StackedListItem's `phoneWidth="viewport"` rows** (`stacked-list-item.css`, `@media (width < 640px)`). A caller asks for a list that fills the page's content column to follow the window. It was read from a script's mark until 2026-12-27 (COR-3656), so the served page laid the row out wide.

- **ErrorState's phone padding** (`error-state.css`, `@media (width < 640px)`). A phone has less height to spare, which its own width cannot say. It was set by a script until 2026-12-27 (COR-3656), so the served page was 40px taller than the hydrated one.

- **Card's edge-to-edge bleed** (`card.css`, `@media (width < 640px)`). `edgeToEdgeOnMobile` drops the side borders and the radius and bleeds the card through the page gutter to the viewport edge on a phone. The gutter it cancels belongs to the page at the viewport's width, so the viewport owns the switch: a card in a narrow column on a wide screen keeps its borders.
- **Sidebar's mobile breakpoint** (`sidebar.css` and `sidebar.svelte`, `639.98px`). The switch from an inline column to a popover drawer is a modality switch of the app shell, the documented exception in `RESPONSIVE-POLICY.md`.
- **PayloadInspector's one-column fields** (`payload-inspector.css`, `@media (max-width: 30rem)`). Below 480px of viewport the label and value grid of every field becomes one column, the phone form of the page or dialog the payload sits in; the owner kept it a viewport query.

When a new modern feature enters the codebase, add a row to the classification table above (with its tier and rule) in the same change. A feature with no row is unclassified and will be flagged in review.

## Unhydrated pages

A page is **unhydrated** when it has Cinder's server HTML and stylesheets and Cinder never hydrates it, whether JavaScript is off or the page runs other scripts. Before its script runs, or without one, every component meets these five rules:

- **Content is there:** what a caller passes in is in the HTML and reachable, unless the caller asks for lazy rendering.
- **A field submits:** a form control submits what the person entered.
- **Own forms are native:** a component that draws its own form submits it natively.
- **Destinations are links:** a control whose job is to go somewhere can be a link.
- **Scripted interactions stay contained:** an interaction that needs a script, such as a modal, leaves the rest of the page usable.

One set of markup serves the unhydrated and hydrated page. There is no `static` prop, and no fallback that hydration swaps out. A fix that applies only when scripting is off, such as `@media (scripting: none)` or `<noscript>`, does not count.

The browser test judges every image, and the text the example itself passes. It does not count as hidden:

- **Closed but openable:** a closed `<details>`, `hidden="until-found"`, and a closed popover with a `popovertarget` button.
- **For screen readers:** text in a one-pixel box, or in a zero-size clipping box that never wraps, such as a table caption.
- **Repeated:** words the same component also shows elsewhere, and an `aria-hidden` or `inert` copy of words shown elsewhere.
- **Swapped by width:** content shown at 375px, or once the widths the example sets are removed.

The test covers the components of Cinder, Chat, Editor and Terminal. The first three rules are tested on every example of each: the server HTML by `components/examples/src/unhydrated-contract.integration.test.ts`, and the same HTML in a browser, with what its styles hide, by `components/core/browser/tests/unhydrated-contract.playwright.ts`. A component that cannot meet one records the rule and why in `unhydratedExemptions` in its `<name>.meta.json`; the rule names are `content-in-html`, `content-visible`, `field-submits` and `form-submits`. A test fails on an exemption with no reason and on one that is no longer needed. The last two rules are reviewed by hand.

## Field-control wiring

Every form control that wraps a native form element (`<input>`, `<select>`, `<textarea>`, or a custom element that participates in form submission) **MUST** call `resolveFieldControl` from `src/_internal/field-control.ts` to resolve its `id`, `aria-describedby`, `aria-invalid`, `required`, and `disabled` attributes. Manually _re-deriving_ the base wiring (e.g. hand-rolling `describeId`/`errorId` + `composeDescribedBy` to reconstruct what `resolveFieldControl` already returns) is not permitted in new or modified form controls. Layering an _additional_ component-owned id on top of `field.describedBy` IS allowed — e.g. tag-input's component-generated inline validation error: `composeDescribedBy(field.describedBy, inlineErrorId)`.

`autocomplete.svelte` and `checkbox.svelte` are the canonical examples (they call `resolveFieldControl`). The reference call shape is:

```ts
// A component under src/components/<name>/ imports these as '../../_internal/field-control.ts'
// and '../../_internal/form-field-context.ts'.
import { resolveFieldControl } from '../../../../src/_internal/field-control.ts';
import { getFormFieldContext } from '../../../../src/_internal/form-field-context.ts';

// In the component these come from its `$props()` destructure.
declare const id: string | undefined;
declare const description: string | undefined;
declare const error: string | undefined;
declare const consumerDescribedBy: string | undefined; // the 'aria-describedby' prop
declare const consumerInvalid: boolean | undefined; // the 'aria-invalid' prop
declare const required: boolean;
declare const disabled: boolean;

const context = getFormFieldContext();
const generatedId = $props.id();

const field = $derived(
  resolveFieldControl({
    // Conditionally spread `id` (exactOptionalPropertyTypes): don't pass `id: undefined`.
    ...(id !== undefined ? { id } : {}),
    generatedId, // $props.id() fallback
    context, // FormField context, may be undefined
    hasDescription: !!description,
    hasError: !!error,
    localIdNamespace: 'component-name', // collision-avoidance suffix
    consumerDescribedBy, // from props: 'aria-describedby'
    consumerInvalid, // from props: 'aria-invalid'
    required,
    disabled,
  }),
);
```

Then use `field.id`, `field.describedBy`, `field.ariaInvalid`, `field.required`, `field.disabled`, `field.ownDescriptionId`, and `field.ownErrorId` in the template.

**Why:** Centralizing this logic means ARIA wiring is audited and fixed in one place. Ad-hoc re-derivation diverges silently when `resolveFieldControl` gains new capabilities (e.g. deduplication, namespace collision handling) and cannot participate in FormField context composition without additional work.

**Enforcement:** `src/_internal/field-control.ts` is the sole implementation point. Code review must flag any new component that imports the low-level helpers (`describeId`, `errorId`, `composeDescribedBy`, `ariaInvalid`) individually and assembles the ID chain by hand.

## Development-only diagnostics

Component contract-misuse warnings — a missing required prop, an `id` that does not match the wrapping `FormField`, a duplicate key, an unresolved portal target, a deprecated import path — are diagnostics for the **developer building the app**, never for the end user. They must route through `devWarn(...)` from `utilities/dev-warn.ts`, which gates on `DEV` from `esm-env` and is dead-code- eliminated from production bundles. A bare `console.warn` in component source ships the warning string (and internal naming) to end users and is forbidden.

- **Rule:** no bare `console.warn` in `src/components/**` (`.svelte` or `.ts`). Use `devWarn(message, ...args)` instead. `devWarn` self-gates on `DEV`, so do **not** wrap it in `if (DEV) { … }` or add a `!DEV` early-return around it.
- **Don't keep a `$effect` alive solely to warn.** A reactive effect whose only job is to log re-subscribes on every state change for no runtime benefit. Warn from a plain guard at the point of misuse (e.g. right after the `$props()` destructure for a "missing required prop" check) unless the condition is genuinely reactive and a test asserts the warning fires on a specific change.
- **Enforcement:** `bun ../../packages/component-tooling/scripts/check-no-bare-console-warn.ts` (run from `components/core`; a scanned grep with an explicit allow-list, part of `lint:checks`, so `bun run lint` and CI run it) fails on any bare `console.warn` in component source. oxlint cannot express this rule because Svelte files are in its `ignorePatterns`.

## Live regions

Transient status that a screen reader should hear (a copy confirmation, a "loading suggestions" / "no results" hint, an end-of-list announcement) is delivered through an **ARIA live region**. Cinder standardizes this so components don't each re-derive the role/`aria-live`/`aria-atomic` triple and the re-announcement timing.

**Use the shared `VisuallyHiddenLiveRegion`** (`src/components/_visually-hidden-live-region.svelte`) for any **transient string** announcement. It renders a visually-hidden `role="status"` (`aria-live="polite"`) or `role="alert"` (`aria-live="assertive"`) region — both `aria-atomic="true"` so the whole message is read on every change — and owns the blank-then-set timing that makes a _repeated identical_ message re-announce (an AT only fires on a content change). Feed it a reactive `message`:

```svelte
<script lang="ts">
  import VisuallyHiddenLiveRegion from '../_visually-hidden-live-region.svelte';
  // message is '' when there is nothing to announce.
  const status = $derived(copied ? 'Copied' : '');
</script>

<VisuallyHiddenLiveRegion message={status} />
<!-- polite (default) -->
<VisuallyHiddenLiveRegion message={alertText} priority="assertive" />
```

Rules:

- **Never put `aria-live` on an interactive control** (a `<button>`, an option). The AT then announces the control's accessible name both on focus and as a live change — a double-announce — and the live-region semantics fight the control role. Put the region on a separate, non-interactive element. (This was the copy-button bug: `aria-live` on the button itself.)
- **Always `aria-atomic="true"`** on a status/alert region whose full text should be read on each change. The shared component sets it; inline regions must too.
- **`polite` vs `assertive`:** `role="status"`/polite for non-urgent updates (the default — copy confirmations, load-more end-of-list, loading hints); `role="alert"`/assertive only for genuinely interrupting messages.
- **Portaled status must announce from outside the portal.** A `role="status"` freshly mounted inside a popover/portal is not reliably announced by NVDA/JAWS. Keep an always-present `VisuallyHiddenLiveRegion` in the component's own subtree (see Autocomplete's loading/empty status).

**Not every status element is a `VisuallyHiddenLiveRegion`.** When the visible content _is_ the live region — a persistent status pill whose own text changes (StatusDot with `connectionState`), or a Toast region whose channels contain the visible toasts — keep the inline `role="status"`/`role="alert"` + `aria-atomic` on that element. The shared component is for _hidden, transient string_ announcements, not for making visible content a live region.
