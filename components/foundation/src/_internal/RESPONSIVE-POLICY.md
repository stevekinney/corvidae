# Cinder Responsive Layout Policy

Component-owned responsive behavior should use container queries. If a component changes because its own inline size is constrained, the stylesheet should set `container-type: inline-size` on the component root and query that container.

Table's `stackBelow` follows this rule (COR-2771). Its stacked forms are size container queries on `.cinder-table-container`, named `cinder-table`, which reads the table's server HTML (`data-cinder-fit`, and each cell's `data-cinder-controls`) to choose the form, so the first paint is already the stacked form on a phone. A size container query cannot read a length from a prop, so `table.css` holds the rules for the default lengths (26rem for flat rows, 640px for the control layout) and for an explicit 640px, generated from `table-stack-rules.ts`. Any other `stackBelow` brings the same rules in an inline `<style>`, keyed to the table's `data-cinder-stack-below`, whose only value is that validated length.

Viewport queries are reserved for viewport-owned behavior: app shells, drawers, and modality switches where the viewport itself is the constraint. The documented exceptions share one set of breakpoints: phones are narrower than 640px, tablets run from 640px to 1023px, and desktops start at 1024px.

- Sidebar's mobile drawer switch (`SIDEBAR_MOBILE_BREAKPOINT`, `639.98px`), so tablets keep the inline column and its icon rail.
- Modal's and ConfirmDialog's `sheetBelow`, which dock every dialog as a bottom sheet on a narrow screen. Both default to 760px (`DIALOG_SHEET_BREAKPOINT`, wider than the phone breakpoint: a 32rem card on a 640px to 759px screen leaves too little either side), so a form modal and a confirmation share one presentation. The rule reads the viewport, not a container, because a dialog opens in the top layer and has no sized ancestor.
- Popover, Dropdown, Combobox, listbox Select, and MultiSelect use `sheetBelow` to switch to a bottom sheet on a phone. A Popover whose trigger is inside an open modal dialog stays anchored at every viewport width. This keeps Combobox, listbox Select, and MultiSelect options anchored to their fields inside a Modal or modal Drawer, including a bottom sheet.
- Tabs' optional `collapseBelow` (off by default), which turns a horizontal tab bar into one select. It is a phone-form choice made in script (`useViewportBelow`), so what is not shown is not in the page.
- Breadcrumbs' `collapseBelow`, which collapses a trail to a back link to the parent and the current page on a phone. It is chosen in CSS, not in script, so the first paint is already the right form (COR-2770): both forms are in the server HTML, and a viewport `@media` rule in `breadcrumbs.css` shows one, keyed to the trail's length (`data-cinder-phone-below`). A length other than the default 640px brings the same rules in an inline `<style>`, as Sidebar's `mobileBreakpoint` does for its server fallback.
- ErrorState's phone padding, a shallower block padding below 640px of viewport, chosen in `error-state.css` so the first paint already has it (COR-3656).
- StackedListItem's `phoneWidth="viewport"`, which a caller sets for a list that fills the content column. Its phone layout is a viewport query in `stacked-list-item.css`, so server HTML already has it (COR-3656).
- Tabs' and SegmentedControl's fit. They are not viewport-owned: Tabs collapses into a select (`collapseOnOverflow`), and SegmentedControl stacks into a radio list, only when the options do not fit the room the component has, measured in script as FilterBar measures its row (content width against the container's width, remembered while the narrow form hides it). Three short tabs stay a bar on a phone.
- StackedListItem's phone form. It is not viewport-owned: below 640px of the row's own width a status moves to line two beside the kind and agent (a container query on the row, `@container cinder-stacked-list-item (max-width: 639.98px)`), and two or more trailing `actions` collapse into one menu button (one action stays a compact button; chosen in script, because CSS cannot swap the controls, from a `ResizeObserver` on the row). A row narrower than 448px is inside that range, so main's own-width 448px arrangement for a status-first row is the same rule and has no block of its own. A 360px pane in a 1280px window takes the phone form; a wide column in a narrow window does not. The shared `phoneViewport` in `phone-viewport.svelte.ts` stands in only until the row has a measurable width (the server, a test with no layout).
- JsonEditor's long lines: a line longer than the frame scrolls sideways inside the editor with the gutter fixed, and below 640px it wraps instead, because sideways scrolling is hard to use on a phone. CodeMirror's line wrapping is an editor setting rather than a stylesheet rule, so the component reads the shared `phoneViewport` and passes it in; `wrap` overrides it either way.

Each choice made in script reads the viewport through `useViewportBelow` in `viewport-below.svelte.ts` (or the shared `phoneViewport`, for the row), which wraps Svelte's `MediaQuery`, so it adds no viewport `@media` rule to component CSS. A form that must be right on the first paint is chosen in CSS instead, as Breadcrumbs' is, and its viewport `@media` rule is listed in `scripts/platform-viewport-baseline.json`.

Quality checks for responsive components should include both cases:

- a narrow component container inside a wide viewport
- a wide component container inside a narrow viewport

## Right-to-left in a `Bun.build` consumer

Bun's default CSS targets can lower `inset-inline-start`, `inset-inline-end`, asymmetric `inset-inline` values, logical corner radii, and `:dir()` selectors to a fixed list of languages. An explicit `dir="rtl"` must work independently of the page language.

Prefer symmetric insets with direction-aware alignment, or logical margins and padding. For physical insets, corners, transforms, and gradients, use `:where([dir='rtl']) .cinder-part` or an equivalent attribute selector. Reset the LTR values in a following `:where([dir='rtl']) :where([dir='ltr']) .cinder-part` rule or exclude that island from the RTL selector. These selectors read explicit `dir` attributes on the element or an ancestor. They do not infer direction from `lang`, `dir="auto"`, or a CSS `direction` declaration.

Cinder's lint command checks the source conventions. The `src/styles/rtl-lowering.test.ts` check builds the full `all.css` inventory with Bun's default targets and reports any generated `:lang(ae)` on a Cinder selector.
