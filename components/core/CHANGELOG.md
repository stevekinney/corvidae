# Cinder changelog

## 0.45.2

- An open `Popover` follows the window across `sheetBelow`. One opened wide docks to the bottom edge when the window narrows, where it stayed beside its trigger and could run off the screen, and it goes back to its trigger when the window widens. The docked sheet fills the window's width, whatever width your `class` gives the panel. Focus, typed text and scrolled content stay. So do the calendars, color pickers and lists that open in one. A popover that opened in a bottom `Drawer` stays in it until it closes. Styles of yours for `[data-cinder-sheet='drawer']` alone need the same for `[data-cinder-sheet='docked']`: a popover that took the focus had no docked sheet before.

- A `Popover` beside its trigger is never taller than the room it has, and scrolls when its content is. So a phone turned on its side keeps all of an open one in reach, and content taller than 28rem no longer hangs out below the panel. A panel that scrolls draws no arrow. One that took the focus covers some of its trigger where there is less than 192 pixels of room on either side, and a calendar stays whole.

- A `Citation` with `inPlace` keeps its open list when the window crosses the phone width, where the list vanished. The list stays inside its paragraph, where its rows reached 10 pixels past each side and could make the page scroll sideways.

- The caret of a `MarkdownField` or `MarkdownEditor` starts at the beginning of a value set while the editor loads too.

- "Add note" in a `ToolCallPanel` imported alone has its styles, where it lost the space after it and the outline it takes when only its icon fits.

## 0.45.1

- A link to a place on the page, such as a served tab's link to its panel, always scrolls there. Pressing Enter within half a second of Tab could leave the page short of the place or past it, because the foundation styles scrolled the page to the focused element smoothly and that scroll was still going on. They no longer do: the page moves at once to a focused element, to a link's target, and to where a script scrolls it without a `behavior`. A page that wants the old motion sets `html { scroll-behavior: smooth }` itself, which can lose a quick jump by keyboard again.

- `@lostgradient/cinder/icons` exports `ArrowUpRight`, `Circle`, `Eye`, `LineSquiggle`, `Lock`, `Menu` and `Type`.

## 0.45.0

- An open `SpeedDial` with more actions than its side of the trigger holds keeps them on the screen and scrolls to the rest, where the far ones ran off it. A row that fits on neither side scrolls sideways. An end of the list with more past it fades. A focused action of a short served or scripted dial is shown whole.

- `scrollEdgeFade` and `overflowFadeEdges` read a `column-reverse` or `row-reverse` scroller from the end it starts at, so the edge with more past it is the one marked.

- `MarkdownField` and `MarkdownEditor` have a `focus` method, as `RichComposer` does: `focus('end')` or `focus('start')` places the caret, `focus()` leaves it. A call before the editor is ready waits for it, and is dropped if the person moves the focus or presses elsewhere first. The caret it places is scrolled into view.

- On a busy page, the caret in a `MarkdownField`, `MarkdownEditor` or Chat's composer stays where Home, End, a click or a tap put it, where typing could land at the start.

- `@lostgradient/editor` needs `prosemirror-view` 1.41.3 or newer within version 1, as before, and is tested with 1.41.3 and 1.46.0.

- Breaking: `@lostgradient/editor` needs `@milkdown/ctx`, `@milkdown/kit` and `@milkdown/prose` 7.22.2 or newer within version 7, where it took 7.17.3. An older one dropped a `<br />` inside a line at any edit, and one before 7.22.0, beside `prosemirror-model` 1.25.12 or newer, a whole stored list. Such a `<br />` is now shown in the editor as those characters, as other HTML is, where it was not shown.

- An image without a title no longer stops a `MarkdownField`, `MarkdownEditor` or Chat's composer from reading its Markdown, as it did with `prosemirror-model` 1.25.12 or newer and `@milkdown/kit` older than 7.22.3.

- Loading a value in a `MarkdownField` or `MarkdownEditor` leaves nothing to undo, and `MarkdownEditor` reports no change for it, where a list with blank lines between its items did both, and with `@milkdown/kit` 7.24.0 or newer any list written with `*` or `+`. The caret starts at the beginning of such a value too.

- A `SettingRow`'s error is as large as its description, where it was smaller. `--cinder-setting-row-message-font-size`, on the row or an ancestor, sizes its description, note, warning and error.

- `--cinder-markdown-editor-link-panel-title-font-weight`, on a `MarkdownField`, `MarkdownEditor` or `Chat` or an ancestor, sets the weight of the link panel's heading (semibold by default).

- Breaking: a named `SegmentedControl` option is a `<label>` around a native radio button or checkbox, no longer a `button` element, so the control works with no script: a form submits what a person chose, and a choice made before hydration is kept. The input has the role, the state and the focus before mount and after it, and mounting replaces no element. With `selectionMode="multiple"` a named option is a `checkbox`, no longer a button with `aria-pressed`; read `checked` where you read `aria-checked` or `aria-pressed`. A named `Segment`'s `aria-*` attributes, `title`, `onfocus` and `onblur` are on the input, the rest on the label. Single-choice controls that share a `name` in one form, or outside any form on one page, are now one radio group: give each its own name. A `[role="radio"]` selector no longer matches a named option, because a native input carries no `role` attribute (select `input[type="radio"]`); the hidden `input[name]` is gone, except for a chosen disabled option with `selectionMode="multiple"`; several values submit in the order the options are drawn; a disabled `fieldset` around the control disables it; and Tab reaches a chosen disabled option of a single-choice control, which cannot be chosen again.

- Breaking: a `Select` with `presentation="listbox"` and a `Combobox` with `presentation="picker"` that have a `name` serve their list, so a page that never hydrates opens it, and a form submits what a person chose. A choice made before hydration is kept, shown and reported once, and a list left open stays open. What an application can notice:
  - The panel is no longer portaled: it stays inside the field, in the server HTML and in the page while closed. A lookup of `[role="option"]` or of the panel finds closed lists too, and the server HTML grows with every option.
  - The footer is part of the form around the field. Its named fields are submitted while the list is closed, an empty `required` one makes the form invalid, Enter in one submits the form, and so does a `<button>` with no `type`. A `<form>` in a footer is then invalid HTML.
  - Clicks on `Select`'s options, and keys and `input` events of `Combobox`'s search and of a footer, reach the elements around the field.
  - Two of these fields with one `name` in one form are one group of radio buttons until mount: an untouched form sends only the last field's value, and a choice in the second field is lost at mount. Once mounted, both are sent as before.
  - Without a `name` the list is still portaled and waits for the script. The trigger now sits in a `span.cinder-popover__trigger`, so a child selector from the field to its trigger no longer matches.

- A press on the panel of a `Popover` with a `trigger`, inside a `<label>`, no longer presses the trigger.

- A `Combobox` whose options failed to load no longer shows "Try again" before the script that answers it.

- A `SignInForm`'s `wait` error without a `retryAt` says "Wait a while, then try again.", with no claim of too many tries, because a server also sends it for other reasons. With a time the message is unchanged.

- The children of a `Modal`'s or `Drawer`'s body sit 16px apart, where they touched, so a row of buttons no longer sits against the copy above it. A chromeless `Modal` keeps no spacing, and a margin the page sets on a child wins.

- In development, an open `Modal` whose body ends in a row of two or more buttons, with no `footer`, says in the console to use `footer` or `ConfirmDialog`.

- The buttons of a centered `Modal` are 20px from its bottom edge, as they are from its side, where they were 12px. A docked phone sheet is unchanged.

- A `GroupedList` directly in a `Drawer` with `modal={false}` has equal room at both sides.

- `ToolPicker` has `itemNounSingular`, for a count of one ("1 tool"). A group nothing can be chosen from shows its `note` without a count. Its title, search field and checkboxes line up with its buttons.

## 0.44.1

- Breaking: a `Popover` with a `trigger` snippet and without the new `lazy` prop keeps its panel in the server HTML, in a closed native popover, and no longer portals it: the panel stays where it is written, renders its content while closed, cannot sit in a paragraph, and docks to the bottom edge on a phone instead of opening a `Drawer`. `portalScopeClass` does not apply to it. Spread the snippet's new argument on the button (`{#snippet trigger(attributes)}`) and it opens on a page that is never hydrated. Pass `lazy` for the behavior of 0.44. `Citation` does, so its sources cannot be opened without a script.
- A `CommandMenu` with a `left` or `right` placement is slid onto the screen before its height is capped, so near the top or bottom it keeps the height there is room for.
- Breaking: `@lostgradient/markdown` replaces the `keepRawHtmlText` render option with `rawHtml`. `keepRawHtmlText: true` is now `rawHtml: 'words'`, and `rawHtml: 'drop'`, the default, is what leaving it out did. The new `rawHtml: 'source'` shows raw HTML as escaped text exactly as typed, comments, `<script>` and `<style>` included, and raw HTML doesn't set `hadUnsafeContent` under it. A piece that stands on its own is in a `<p class="cinder-raw-html">`, which `white-space: pre-wrap` keeps in lines. No HTML is rendered under any value.
- `@lostgradient/editor`: one Escape in a `MarkdownField`, `MarkdownEditor` or Chat's composer now reaches a `Modal` or other dialog around it and closes it, when no completion list, menu or panel takes the press. `MarkdownEditor`'s link panel takes it also while the caret is back in the surface.
- A `MarkdownField`'s edited value writes no `<br />` for an empty paragraph or an empty list item, leaves out empty quotes, and starts and ends with no newline. `MarkdownEditor`'s own value is unchanged.
- A `value` that reaches a `MarkdownEditor` or `MarkdownField` from outside in another spelling of the document it already holds is not set again, so it adds nothing to Undo and leaves the caret where it is.
- A `Modal` with `dismissOnEscape={false}`, `AlertDialog` included, stays open however often Escape is pressed inside it, where the third press in a row closed it in Chromium, Firefox and WebKit. What is inside still gets the key: an open menu, dialog or select list closes.
- The link panel's URL and Link text inputs keep their own names inside a `MarkdownField` or `FormField`, where their placeholders were their only names and they took the field's description. With large text on a small screen the panel stays on the screen and scrolls.
- `MarkdownField` accepts `onBeforeKeyDown`, as `MarkdownEditor` does, and `toolbarButtonLabels`, which names its toolbar buttons.
- Eight custom properties set type that only shared tokens or internal classes could change. `--cinder-input-font-size` sizes a field's text, placeholder, leading and trailing text and unit menu; `--cinder-segmented-control-font-size` and `--cinder-segmented-control-option-color` set a segment's size and resting color; `--cinder-form-field-label-font-weight`, `--cinder-alert-heading-font-weight`, `--cinder-callout-title-font-weight` and `--cinder-collapsible-label-font-weight` set those weights; `--cinder-modal-title-font-size` sizes a `Modal`'s title. With none of them set, type is unchanged; the two joined controls below change in height.
- A button joined to an `Input` or `NumberInput` in a `ButtonGroup` is as tall as the field, where the field draws nothing visible around its control. On touch this changes the button with nothing set: from 28, 32 or 40px to the field's 44px.
- A `PhoneInput`'s country select is as tall as its number input when text grows. At 200% text on touch this changes it with nothing set, where the two halves differed.
- Breaking: a `Chat` run of tool calls, each call's details and a repeated call's list open from a `<summary>` in a `<details>`, so a page that never hydrates opens them. These triggers are no longer buttons: a lookup by the button role or a `button` selector misses `.chat-tool-call-toggle` and a `<summary>` `.chat-tool-call-row`, their `aria-expanded` is gone (find open ones with `details[open]`, or `details:not([open]) > .chat-tool-call-toggle`), and the run's trigger has no `aria-controls`. A denied call that had an approval keeps its `<div>` row. The run's `<h3>` is now inside its `<summary>`, and the run's `.chat-tool-call-list` follows the summary inside the same `<details>`. A call that opens an inspector is still a button. A call a person opened or closed no longer folds into the same call arriving after it. `DisclosureTrigger` with a `region` takes `heading`, which draws its label as a heading inside the `<summary>`. A `Chat` composer's formatting row, which only a script can show, is no longer in server HTML.
- A `Popover` that finishes closing no longer removes what the page, or an open dialog, gained after it opened, a popover opened while it was closing among them. Its portaled panel is now inside its portal scope from the start.
- `SpeedDial` opens on a page that is never hydrated: its actions are in the server HTML in a closed native popover that the trigger opens, placed by CSS anchor positioning beside the trigger (up to `40rem` wide, a `left` or `right` dial is a column below or above it), and a dial opened before hydration stays open and reports `open` once. A served trigger has no `aria-expanded`, and one that starts `open` is served closed. An action that only calls a function does nothing without a script.
- In WebKit, a press on the words or an icon inside a `Dropdown`, `MultiSelect`, `Navigation` or `SpeedDial` trigger no longer makes Tab skip what it opened. What such a trigger holds no longer takes the pointer; an element that needs it sets `pointer-events: auto`.
- A `SchemaForm` with `action` or `method` sends the validated value on the first submit. A click, or Enter in Chromium and WebKit, sent nothing, and the next submit sent an empty value. A submit listener on the form no longer sees the unvalidated submit.
- On a page with no script, every `Carousel` slide can be scrolled to, with the row's scrollbar showing until mount, and a slide scrolled to before hydration stays current.
- Breaking: a `SegmentedControl` tab `Segment` is a link to the panel its `controls` names, no longer a `button`, so it opens the panel with no script. Hide the other panels with `hidden="until-found"` and select one on `beforematch`, as the README shows.
- `SchemaForm`'s Submit is `disabled` in server HTML until the form mounts, so an early click or Enter no longer sends an empty value. With JavaScript off the form cannot be submitted.
- Breaking: a named `SegmentedControl` option is a `<label>`, no longer a `button` element, so the control works with no script: until mount its options are native radio buttons and checkboxes, a form submits what a person chose, and a choice made before hydration is kept.
- Breaking: a running `Carousel` with `slidesPerView="auto"` no longer collapses or makes `inert` the slides beyond the current one, so the slides in view stay in view and the row keeps the height of its tallest slide.
- A `SchemaForm` shows and sends what was answered before its script arrived (text, numbers, durations, checkboxes, switches, menus, tags and JSON), leaves the text and cursor of a field still being typed in alone, and its Submit stays disabled after a reload until it is ready. A validator that cannot load says to reload the page, not "Invalid JSON Schema".
- Breaking: `name` has no effect on a single-choice `SegmentedControl` whose `variant` is `navigation` or `tablist`. A named `tablist` no longer renders a hidden input or submits.
- A mouse click on a link, button or disclosure works inside a `Carousel` slide and a `ScrollArea` with `dragToScroll`, where the scroller took every click. A press is captured only once it has moved far enough to drag, and a drag no longer depends on `movementX`.
- Inside a `SchemaForm`, `NumberInput` and `DurationField` call `onValueChange` with an answer given before mount. On their own they still do not.
- A press on anything `draggable="true"`, a range input, audio or video stays with it inside a `Carousel` or a `ScrollArea` with `dragToScroll`.
- Inside a `Carousel` or a dragging `ScrollArea`, a widget that takes the pointer keeps the drag (`ImageCompare`, `ColorPicker`, `ZoomPanViewer`, a `DataGrid` column resize, a page's own slider). A press that stops a flicked row lets it finish. Right to left, Next, Previous and the page buttons of a `Carousel` line slides up by their right edges, so Next moves one slide with several in view, and a centered slide is centered. A slide far out of view no longer changes the row's height during a drag.
- A date `Input` takes a whole date typed before hydration as its value and reports it once. A served date with one part taken out keeps the other two, and `SchemaForm` says it is unfinished.
- A blank date `Input` is served with no `value` attribute, so a date half typed before hydration keeps its segments, in a `SchemaForm` and outside one. After Back a `SchemaForm` sends a duration whose unit was changed.
- A `TagInput` that has focus as it hydrates keeps what was typed as a draft, where it made a tag of a half-typed word.
- Focus shows on a `SegmentedControl`'s chosen disabled option and, in forced colors, on an unchosen one.
- A mouse drag in a `Carousel` goes to the slide nearest to where it is let go, and at least one on, where a drag was thrown on by its speed, often to the end of the row and back again. A drag of under 10 pixels goes back. The slide it goes to is current, and can be used, from the release on, and a second drag counts from there. A press on the row while it moves by itself, after Next or a page button, holds it there until it is let go. `ScrollArea` is thrown as before.
- Breaking: every `Carousel` slide in view is drawn, also beside a centered or the last slide and through a drag, and a slide fully in view beside the last can be used: with `slidesPerView` above 1 the `slide` snippet's `active` is true for it. A slide out of view no longer changes the row's height at rest. A slide with `data-cinder-collapsed` is as tall as the row and painted, where it was hidden and one pixel tall.
- The current page button of a `Carousel` names the slide at rest after a scroll by arrow key or script, and in a centered `Carousel` still on its first slide.
- A `SignInForm` that mounts with an error puts focus on the field the error belongs to, the recovery code included, or on its alert when no field takes the error, at the code step too. A served form, with an error or without, takes focus as it hydrates only when nothing else on the page has it, the code step's field included. A form the running page adds always takes it, and an error given to a mounted form moves no focus. The alert has `tabindex="-1"`, in server HTML too.
- A `SignInForm` given an error name outside its types draws no message, and one given such a purpose uses the words for signing in.
- The READMEs of `SignInForm`, `PasskeyList` and `SessionList` name what the server checks: who an `id` belongs to, what a code was sent for, and which site and browser started a request.
- `ApprovalCard`'s `noteDescription` sets the words under the note field in every layout. A host's `approval` facts in `Chat` accept it, and `decisionNoteCaption`.
- With `labelsVisible`, a `KeyFacts` label and value read as one run of text, so a fact too long for its row continues from the row's edge instead of splitting into two columns. A fact with an icon is unchanged.
- A `KeyFact` takes `monospace`, which sets its value in the code face.
- A page that loads `@lostgradient/cinder/panel` is as tall as its content: its `body` no longer keeps the foundation's `min-height: 100dvh`, so a host that sizes the frame to its content can shrink it.

## 0.44.0

- `Chat` accepts `sendNowUnavailable`, for a host that is reading a run again after its stream broke: "Send now" is not offered, and follow-ups waiting under Up next are held until the run is read or ends.
- `Dropdown`'s compound menu is in the server HTML as a closed native popover, so on a page that is never hydrated its trigger opens it, Tab reaches its items and an item with `href` works. A menu opened before hydration stays open with its focus, a served phone menu is docked from the start, and a legacy `trigger` menu is in the server HTML, closed unless it starts with `open`, and on a phone one that does docks only when the script arrives. A served trigger has no `aria-expanded`. In forced colors a disabled item is now `GrayText`, with the script too. Breaking: server HTML now holds every menu's items, about 1,390 bytes for each menu of four (33 gzipped, on a page of 100).
- `Popover` wraps its `trigger` in a `<span>` where it was a `<div>`, so a `Citation` in a paragraph is valid server HTML. CSS of your own that selects the wrapper as a `div` no longer matches.
- Breaking: `ErrorState`'s detail, `ApprovalCard`'s disclosures and a `StackedListItem`'s details open from a `<summary>` in a `<details>`, so a page that never hydrates opens them. If you used 0.43.0, these triggers are no longer buttons: a lookup by the button role or `button` selector misses them, and their `aria-expanded`, `aria-controls`, region IDs and `data-cinder-open` are gone (find open ones with `details[open]`). `DisclosureTrigger` takes a `region` snippet that draws the same, and `DisclosureTriggerProps` is now a union of the two forms, so a type that extends or spreads it has to pick one. A `StackedListItem` `row` opens from its whole time cell, and its trigger's name includes the time. Its `<details>` holds the trigger alone and what it opens follows line two, so reading and Tab order match the screen; a selector for the details inside the `<details>` no longer finds them, and served HTML carries no `hidden` on them. Popover, Alert, Banner, DescriptionList, DataGrid, Tree, ZoomPanViewer, Carousel, Combobox, HoverCard, ListDetail and toolbars now treat a `<summary>` as a control. A `StackedListItem` with `phoneWidth="viewport"` takes its phone layout from a media query, so it is right before any script. A quick double press on a trigger selects no text. A band `StackedListItem` puts its label under the title where large text leaves no room beside it. Unhydrated, `ApprovalCard` shows every input row and no "Show all". `ErrorState`'s phone padding is in its stylesheet, so a phone's page no longer shrinks as it hydrates; its root drops the `data-cinder-phone` attribute.
- One press of Escape closes one layer. A `Popover` inside a `Modal` or `Drawer` closes on the first press and the dialog on the second, where one press closed both. So does a focused toast.
- A `Modal` or `Drawer` whose opener is gone when it closes, such as after a delete, leaves focus on the nearest element that was around the opener, not on the page's body. It waits two frames, past `onExitComplete`, and does so only if focus is still on the body, so a page that names a better place keeps it. It does this for an opener that went away while its page stayed: if the path (or a `#/` route) changed since the overlay was opened, it does nothing. A change of query or anchor is the same page while something around the opener inside `main` survives; if the page was rebuilt and only `main` is left, it does nothing. Point `triggerRef` at another element before closing to choose it. After a keyboard delete that element shows its focus ring, inside its edge (with `trackInputModality` installed).
- A wrapped `StatusDot` label keeps its dot on the first line.
- A `FilterBar` chip for a `select` or `choice` facet names the chosen option by its label, where a narrow chip showed the option's value. This also reaches the chips of `menuOnly` facets.
- A narrow `FilterBar` chip with a long value wraps the value beside its label, where the label broke into single letters, and keeps a little room above and below it.
- `CodeBlock`, `TerminalOutput`, the `Terminal` search excerpt and inline `code` read left to right on a right-to-left page. A code block's header bar still follows the page; floating Copy stays at the code's right edge.
- `@lostgradient/cinder/icons` exports `LocateFixed`.
- `--cinder-search-field-icon-size`, on a `SearchField` or an ancestor, sizes its magnifying glass and clear glyph. Unset, both stay `1rem`.
- A height the page sets through `--cinder-button-height-*` now holds on a touch screen, at every size, icon-only buttons and `touchFace` included (`touchFace` still draws at least 44px). With none set, a `Button` keeps its painted height. Breaking: on a coarse pointer those four tokens now default to the painted height (24, 28, 32 and 40px; 24, 32, 40 and 48px comfortable) instead of 44px or more, so CSS of your own that reads one for a 44px target should read `--cinder-control-height-*`. An exported theme stylesheet declares these tokens, so its `Button` heights now apply on touch. On touch a `ListDetail`'s rail is narrower, the button is now centered in the rail, and the open handle and the row text move with it. Its divider is grabbed on the line or in the 44px square below the handle, which the handle no longer covers.
- A `GroupedListItem` action accepts `variant: 'ghost-danger'` and an `icon`, drawn before its label and hidden from assistive technology. On a narrow row, a `ghost-danger` action that starts a line has its icon on the text edge; in forced colors, where it draws a border, the border is on the text edge.
- A `WorkerList` action accepts `destructive`, which draws it as ghost-danger, and `icon`. A Worker accepts `standing: { label, tone }`, the host's words and dot tone in place of the status's. It is display only.
- `WorkerList` accepts `unreportedVisible={false}`, which leaves a location, last-seen time, eligibility or capabilities out of a row when its Worker is given without them. By default the row still says they aren't known. A Worker's `location` is now optional.
- A `Modal` title that is one long word wraps instead of running past the dialog's edge.
- `Skeleton`'s `grouped` rows draw the leading slot with `timed` too, so the bars start where the loaded text does. It accepts `leadingKind`, as `GroupedListItem` does.
- In a time-led `GroupedList`, an `action` button with words shares the name's first baseline.
- A time-led list with a picture and an `action` in its rows puts every time above its name under `23rem`, so a wide font no longer breaks a word of the name or drops the button under it. With enlarged text in the narrowest list, "Suggested" wraps instead of widening its row.
- A narrow time-led row with text `actions` has more room above them, and ends its trailing value 16px from the group's edge where no chevron or `action` stands there.
- The `GroupedListItem` README's example of `--cinder-grouped-list-item-time-column-width` is `6.75rem`: its `6.5rem` was too narrow for "11 pm–2 am" at a 19px window.
- `--cinder-grouped-list-item-lead-font-variant-numeric` sets the figures of a `GroupedListItem`'s lead, time window and caption, `tabular-nums` by default. A typeface that widens the colon with its tabular figures can set `proportional-nums`.
- `Footer`'s legal links are `--cinder-space-4` apart, and no item of the lists the footer draws itself carries a margin, so its columns, centred links and social icons are spaced by their gaps alone.
- `DescriptionList variant="facts"` draws each value in the default text colour, under its muted term.
- The `cinder-article` class styles a long article that is already HTML with the reading roles and their measure, from the stylesheet alone. Components inside it keep their own type and spacing. It shares its rules with `cinder-markdown-content`, which looks as it did.
- The static markup reference covers `CodeBlock`, `Table`, `Link` and `Pagination` with links, and keeps the line breaks inside `<pre>`.
- A `SegmentedControl` that scrolls fades each end that hides options, on any background. A focused option and the chosen one are scrolled clear of the fade, without scrolling the page.
- On the `PageHeader` accent band the eyebrow and description are a translucent white. On the accent and night bands no `SegmentedControl` pill drops a shadow and radios are drawn for the band. The dot pattern ends above the actions row.
- In forced colors every disabled `SegmentedControl` label is `GrayText`, and a disabled chosen option no longer takes the selection fill. A chosen tab keeps its bar there, enabled or disabled.
- `PageHeader`'s `actionsNote` has a column at least 6rem wide, so it no longer wraps a few letters per line under an icon button. With a note, the create "+" keeps the edge it has without one.
- A `PageHeader` title shown in full in a face taller than its line no longer gets a tooltip and a tab stop.
- Comfortable density no longer darkens the light inset fill: wells, filled fields and borderless lists draw the shared `--cinder-surface-inset`, `oklch(95.5% 0.002 265)`, in place of 92.5%. Dark is unchanged.
- A linked or clickable `plain` `Card` now shows hover and press: a tint behind it, 12px past its words on both sides. In forced colors the card's own edge thickens in the highlight color instead. At rest it draws nothing, as before.
- `AppBar`'s back chevron points right on a right-to-left page, where it pointed into the title. A left-to-right region inside one keeps it pointing left.
- `WeekSchedule` keeps each time readable in a right-to-left container, where "2:00 pm" was drawn as "pm 2:00". Each `<time>` now takes its direction from its own words (`dir="auto"`); the two ends of a range still follow the container.
- Breaking: `Sidebar` is one `<aside popover>` in the server HTML, no longer a `Drawer` on a phone, so a `popovertarget` button opens it with no script. Below `mobileBreakpoint` it now starts closed and sets a bound `collapsed` to `true`. Styles aimed at the old drawer no longer match, and neither does a `dialog[open]` check: an open sidebar is found by `[aria-modal="true"]`. While it is open the rest of the page is `inert`, and above the breakpoint it is no longer a popover, so a `popovertarget` button does nothing there.
- Breaking: a collapsible `SideNavigationGroup` is a `<details>` and `<summary>`, so a closed one opens with no script. The trigger is no longer a `button`, and a disabled one carries `aria-disabled`.
- Breaking: `MegaMenu` keeps every section and link in the server HTML, one `<details>` each, so they open with no script. The triggers are `<summary>` elements, not buttons, and closed panels stay in the page.
- In a right-to-left page a phone `Sidebar` opens from the right, the edge reading starts at, where the drawer it replaces opened from the left.
- A focus trap and a roving toolbar skip what a closed `<details>` holds, so Tab no longer leaves a `Modal`, `Drawer` or sidebar that ends in a closed `Collapsible`, `AccordionItem` or group.
- Forced colors draws none of the shared scroll fades, on any edge, and none over a bottom `Drawer`'s footer. A scrolling box whose fade was on painted a themed band over the reader's own colors. A bottom `Drawer` that draws dividers now draws one over its footer there.
- What scrolls under a `Drawer` or `Modal` body's fade now passes beneath it. Grouped rows, checkboxes, a multi-select's clear button and other raised controls painted over the bottom fade and ended hard at the footer. Keyboard focus also scrolls a control clear of that fade.
- On a phone, a `Modal` sheet and a bottom `Drawer` now lay out their footer actions alike. The `Modal` leaves 32px (or the safe area) under its last button, where it left 44px, and below 760px a bottom `Drawer` stretches its last footer action and wraps it above the others when they do not fit, as the `Modal` does. A lone action fills the row.
- `SignInForm` signs a person in with an emailed code, a passkey, another service or a recovery code. Its forms and links work before the page hydrates and without JavaScript, and it never calls WebAuthn: the application passes `onPasskey`.
- `PasskeyList` lists passkeys, adds one through `onAdd` and removes one through a form, after a confirmation that names the ways to sign in that would remain. It refuses the last one.
- `SessionList` lists where a person is signed in, marks the current session, and ends one session or all the others through forms.
- A popover, tooltip or other anchored panel in a `Modal` or `Drawer` is placed right the first time. Its first position was off by the dialog's own offset until a second pass moved it.
- A popover no longer jumps between two places for as long as it is open. It is now as wide as its content, up to its cap, wherever it lands, so one near an edge is no longer squeezed narrow.
- A `left` or `right` popover or tooltip that fits on neither side, as on a phone, goes below or above its trigger instead of running off the screen. One that is too tall to centre on its trigger stays beside it and is moved onto the screen.
- A `HoverCard` in a `Modal` or `Drawer` is shown above it, not behind it.
- A `DatePicker` or `DateRangeField` calendar in a `Modal` or `Drawer` on a phone stays on the screen. Where it fits neither below nor above its field, it covers the field, and it still leaves the screen with the field when the dialog scrolls. On a touch screen its days no longer spill out of the panel; on a 320px screen they are a little narrower than the touch target.
- An open `Combobox`, `MultiSelect`, `Select` or `Autocomplete` list is no taller than the room on its side of its field or trigger, or than a height limit its stylesheet sets, and scrolls inside it, instead of running off the screen. It always shows at least one option, with whatever stands above and below the options (a label, a search field, a footer). Where the screen has less room than that, the panel passes its edge, or, for a `Select`, a `MultiSelect` and a `Combobox` picker, covers its trigger. A `Combobox` footer stands above the options of a list that is that short and above its field. On a phone screen too short for an option, the docked sheet of one of these lists scrolls. A list that moved to the other side of its field while filtering can stay there after the text is cleared.
- A `ContextMenu` near the edge of the page can open elsewhere: near a side edge of a narrow page it goes below or above the point, where it ran off the screen, and near the bottom it stays beside the point and is moved up, where it opened upward from it.
- A `SpeedDial` that fans `left` or `right` chooses its side and shape once, when it opens or the window changes size. Where neither side has room its actions stand in a column below or above the trigger, on the screen, with round buttons.
- Cinder no longer installs `@lucide/svelte` 1.97.0, whose published `exports` name files that are not in the package, so every `@lucide/svelte/icons/…` import failed. The accepted range is now `>=1.56.0 <1.97.0`; later versions stay out until a release's icons resolve.
- A section that sets `--cinder-ring-color`, `--cinder-ring-width` or `--cinder-ring-offset` now changes the focus ring of every component inside it. Most components read the page's own values before, so a ring could be dark on a dark section.
- A `Combobox` or `Select` option's `suffix`, a `ToolPicker` group's count and a `PayloadInspector` field's count are set off by a space and a step in weight or color. No comma is drawn before them, so a test that reads "Chat with an agent, built in" from the page now finds "Chat with an agent built in". The option's accessible name keeps its comma.
- A linked `GridList.Item` accepts `current`, which marks the one card being viewed: it puts `aria-current` on the card's link and draws an accent outline, with no checkbox. A card that is also selected has a thicker outline.
- A highlighted `GridList.Item` keeps its accent bar in forced colors, where the bar disappeared.

## 0.43.0

- `PayloadInspector` accepts an `empty` snippet, which keeps the card and its header when there is no payload and says why in the body. A card's header is as tall without its switch as with it, so two cards side by side line up.
- `PayloadInspector` counts its fields once: the header says "4 fields", and only the end of the Fields list says how many more are in JSON. In the one-line layout a field's label is muted, so it no longer reads as one phrase with its value.
- A `DescriptionList` `tags` definition draws its counted system tags and its "Add a tag" at the size of the other values, and "Add a tag" is an underlined link. An absent value takes that size too.
- A `Button` with `variant="link"` has no border, so its words start on the edge of the text above it.
- New token `--cinder-fill-track-quiet`: a fainter `--cinder-fill-track`, for a list that repeats one bar on every row.
- A `Timeline` with `variant="list"` whose events are all `plain` starts every row at the list's own edge. Its past runs kept room for a marker no row drew, and its band kept a dot in that room. What a band opens then starts under the band's title, and in every list a rule closes it when another row follows.
- `Timeline` accepts `dateSize`, the least width of a date in a `variant="list"` row, so what follows the dates starts on one line. The dates a band opens are regular weight.
- The line beside a `Timeline`'s Now marker is always 2px. It was 1.5px, which drew as one pixel or two depending on where the row fell.
- On a phone, the title of a `StackedListItem` band (and of a `Timeline` band) wraps instead of ending in an ellipsis, and the muted reason sits directly under it.
- A `Tooltip` closes when its trigger is pressed, by mouse, touch or keyboard, until the pointer or focus leaves and returns. Only a press of a button, link or other control counts. `closeOnPress={false}` keeps it open, for a tooltip that announces what the press did or a button that only shows it; `CopyButton`, `PolicyLock` and the composer's read-only notice already pass it.
- `PageHeader` accepts `narrowActions="hidden"`, which shows `actions` on a wide header only. A narrow one gives them no room, focus stop or announcement.
- The `Tooltip` README says why axe's `region` rule is wrong about an open tooltip, and gives the `regionMatcher` that handles it.
- `Section` accepts `size="large"`: a 24px title, and 20px when the section is narrower than 30rem, as on a phone. Its actions keep their size, centred on the title's line.
- `Card` accepts `edged`: with `edged={false}` a `card` or `well` card is one fill with no line or shadow. A linked or clickable one deepens its fill on hover and press, and forced colors keeps an edge. A muted region there takes no tint or extra space.
- `AppBar`: the focus ring of a link in the `title` snippet is no longer cut off.
- `Tabs` accepts `collapseWidth`: with `"auto"` the select that stands in for a bar that does not fit is as wide as the current tab's label, in body text, instead of a full field. With `collapseHidden` it leaves that select out while the open panel shows something with a way back of its own.
- `PayloadInspector` accepts `viewSwitch`: with `viewSwitch={false}` it draws no Fields and JSON switch, so one switch outside can set the `view` of several.
- `SelectableRow` keeps its `leading` mark level with the title when the row is taller than its words, as a one-line row is at touch height.
- `GroupedList` accepts `timeColumn`. With `timeColumn="widest"` a time-led list has one time column as wide as its widest window or caption (each time-led row then draws its lead beside its content element, not inside it), so a long window no longer runs past a fixed width. In a narrow box a window wraps after its dash so names keep their words whole, and with enlarged text every time goes above its name. `--cinder-grouped-list-item-time-column-min-width` sets its least width, and `Skeleton`'s timed rows accept the same `timeColumn`.
- `GroupedListItem`'s stale age shares a baseline with the trailing value beside it, where the smaller age sat higher.
- `Navigation` and `Footer` can line their contents up with a page's column while their surfaces still span it: set `--cinder-navigation-content-max-inline-size` or `--cinder-footer-content-max-inline-size`, and `--cinder-navigation-padding-inline` or `--cinder-footer-padding-inline` for the column's side padding.
- A `DescriptionList` `definition` snippet receives its item, so rows built from data can share one.
- A `breakable` `Chip` centers its leading icon on the label's first line; with a `leadingIcon`, its icon and label are wrapped in `cinder-chip__content`. On one line the icon sat at the top of the chip.
- `SelectableRow` accepts `opensDetail`. While its `ListDetail` shows one pane at a time, as on a phone, the row ends in an arrow that says pressing it opens the item.
- A link in the `facts` of a hero `PageHeader`, such as a `KeyFacts` value with an `href`, is white on the accent and night bands, where it was too faint to read.
- `SegmentedControl` accepts `divided`: with `divided={false}` an attached control draws no line between its options, and keeps its track.
- `WeekSchedule` puts the "On now" pill directly after its window's time range, not in front of the description, so a live row's description starts and wraps where the others do. The pill drops under the range where the two do not fit. Each range and its pill now sit in a new `cinder-week-schedule__when` element.
- `Skeleton variant="grouped"` accepts `edged`: with `edged={false}` the placeholder draws no edge and takes the `--cinder-surface-inset` tint, as a `GroupedList` with `edged={false}` does.
- `ButtonGroup` keeps the dividers beside a button that is hovered or was just clicked, and its outline has no gap where two buttons meet.
- The accent bar on a selected `SelectableRow`, `ActionRow` and `TransferList` row, and on the active `Autocomplete` option, runs the row's full height.
- An open `SpeedDial` draws no box behind its actions, and the empty space beside them no longer takes a press.
- `ShareCard` puts copy and share beside the value as icon buttons. A copy that fails still says "Copy failed". A page's own `actions` keep their labels.
- `AudioPlayer` and `VideoPlayer`: the play button is an icon in every state, so buffering and ending no longer move the controls beside it.
- `VideoPlayer` keeps its buttons on one row on a 390px phone, where the full-screen button dropped to a line of its own.
- `InvocationRuleBuilder` is redrawn: each rule reads as a sentence, and pressing a condition or an action opens a small editor, or a sheet on a phone. The `label` is now shown as a heading. Rules can be dragged, a rule that holds anything asks before it is removed, and a yes-or-no value is chosen with Yes and No. The fixed operators read "is", "is more than", "is less than", "is at least" and "is at most". The props, the data and the change descriptors are the same.
- Breaking: `InvocationRuleBuilder` drops the class names of its old rows, such as `cinder-invocation-rule-builder__condition`, `__icon-btn` and `__add-btn`, and the `data-irb-add-condition`, `data-irb-condition-remove` and matching action attributes.
- `Popover` accepts `closeButtonVisible`. With `closeButtonVisible={false}` its phone sheet draws no X, for content that ends in its own Done button.
- `SortableList` accepts `handlePlacement`. With `handlePlacement="content"` a row places its own drag handle through the `handleButton` snippet in its context.
- On a touch screen the parts of an `InvocationRuleBuilder` sentence are drawn 32px tall, as the buttons beside them are, and still take a 44px press.
- An `AppliedFilter` accepts `chipVisible`. With `chipVisible: false` a narrow `FilterBar` draws no chip for a filter the page already shows, and its Filter button still counts it. `count` says how many filters one entry stands for, such as the conditions of one query.
- A resting toggle `Chip` of any `variant` is outlined with no fill, and a pressed status chip is its status's tint with an edge, not a solid fill. A mouse press darkens a chip further than hover.
- A `FilterBar` on a 320px phone keeps its select, Filter and search buttons on one line while a filter is applied. Filter shows its icon and its count there.
- A `Combobox` whose value is longer than its field ends it with an ellipsis.
- The grabber on a `Dropdown` phone sheet is one even bar. Its ends were drawn darker than its middle.
- A `Callout` with `actionLayout="beside"` keeps a one-word button whole on a phone, and its message wraps instead, with each line starting under the first. The button's word broke into pieces.
- `ShortcutField` clears with a mark inside the field, as `SearchField` does, and focus then goes to the field.
- `TagInput` chips sit on the field's centre and the first one no longer makes the field taller. Two short tags no longer leave an empty second line on a phone.
- The Markdown editor's link and comment popovers are inside a phone's screen from their first frame.
- `NewsletterSignup` draws no required mark on its one field.
- `Toolbar` sets two groups further apart than the controls inside one.
- `ParameterField` draws its bar only beside a value that was changed. An inherited value has none.
- `SelectableRow`'s trailing actions line up with its words when they drop under them on a phone. Beside a leading mark they started under the mark.
- `AudioPlayer`, `VideoPlayer` and `VideoThumbnail` keep a relative source in server HTML. The server had called it unavailable.
- `MarkdownEditor` and `MarkdownField` no longer delete what was selected, such as a picture just dropped, when a key pressed right after a click runs before the browser has reported where the click put the caret, as it can on a busy page.
- A `Tabs` bar collapsed into a select shows only the open tab's name, where it read "Tab: Access". `collapseLabel` is still the select's accessible name and is no longer drawn.
- `ListDetail` draws no rule under its header or its way back, and rows that scroll behind the header fade out under it. A list drawn by `listBody` doesn't fade.

## 0.42.0

- `Drawer` and `Modal` accept `divided`: with `divided={false}` neither draws a rule under its header or over its footer, scrolling or not, and content that scrolls behind the header fades out under it instead. Forced colors draws no line and no fade under the header, as for a `GroupedList` with `divided={false}`.
- A time-led `GroupedListItem` with no chevron, chevron column or action ends its subtitle and trailing value 16px from the group's edge, as it starts, where it ended 8px short of it. `Skeleton variant="grouped" timed trailing` ends its bars there too.
- Breaking: `NavigationBar` is now `Navigation`, with no alias. Its types, the `@lostgradient/cinder/navigation-bar` subpaths, the `cinder-navigation-bar` classes and the container name are renamed the same way; `MIGRATION.md` lists each. `Navigation` from the package root is now the component, where it was the icon; `@lostgradient/cinder/icons` keeps the icon under that name.
- `Navigation`'s collapsed menu opens with no script: it is a native popover, the toggle's attributes carry `popovertarget`, and the server HTML writes no `aria-expanded`. The open menu is no longer moved to `document.body`, so the `__portal-scope` and `__items-owner` elements are gone. A press outside the menu now closes it, and in the collapsed menu the first Escape closes an open `MegaMenu` panel before the second closes the menu.
- `Navigation` accepts `overflow="wrap"`, so a bar with no `menuToggle` wraps its links instead of running off a narrow screen.
- `Dropdown` returns focus to its trigger on Escape when it is opened inside another open popover, where focus used to land on `body`.
- A notification's action, such as Undo or View, is now a filled button in Cinder's pill shape: a light tint of the notification's text color, darker or lighter under the pointer and on press, with no underline. It looks the same on every tone, answers over at least 44 by 44 on touch, wraps a long label instead of squeezing the message, and keeps an edge, a hover and a press in forced colors.
- A turning spinner no longer makes a small box scroll. `Spinner`'s ring is drawn by a pseudo-element inside a still box, so restyle it with `--cinder-spinner-track` and `--cinder-spinner-indicator`; a `border` set on `.cinder-spinner` now draws a second, still ring. `RestartState`, `MediaPlayer`, `ConnectionIndicator` and `Steps` no longer turn a box that reaches past its slot either, and `RestartState` draws a circular mark while restarting.
- `ChatInput`'s sending spinner turns: it is now a `Spinner`.
- `--cinder-toast-reserve-padding` is `0px` rather than `0` while no notification stays open, so a `calc()` that adds it to a length is valid.
- `DotPlot` draws every observation as a dot by category, spreading equal values apart, joins values paired across neighboring categories, and draws estimates as a point with an interval.
- `GanttChart` draws rows of bars on an elapsed or a time-zone-aware time axis, each bar with a status of pending, running, succeeded, failed or skipped.
- `GroupedList` accepts `edged`: with `edged={false}` the group draws no line around it and takes the `--cinder-surface-inset` tint, so it stands apart from the page.
- `GroupedListItem`'s time-led column can be sized with `--cinder-grouped-list-item-time-column-width`, and its caption with `--cinder-grouped-list-item-time-caption-font-size`.
- `StackedListItem`, `PageHeader` (`overflow`), `AppBar` and `EmptyState` actions accept `key`. A keyed action keeps its button and focus while its key stays; without one a button is tied to its position, so a list that changes can hand a focused button another action. When a focused action goes away, focus goes to the open menu that held it, the menu's button, or the component.
- `DataList` keeps focus on a row it moves, gives it to a row whose focused control goes, and gives it to the list when the focused row is taken out.
- A held Enter or Space that reaches a menu button focus was handed to does not open the menu.
- A `SegmentedControl` in the actions of an accent or night `PageHeader` hero is readable: a translucent track with no border or separators, a white pill with the primary button's indigo label for the chosen option, and white labels for the rest, dimmed and in regular weight when disabled. A wholly disabled control keeps a fainter track, a press darkens the accent band and lightens the night one, and asking for more contrast brings the edges back. A tab list there draws white labels too, with a white indicator under the chosen tab.
- `SelectableRow` accepts `selectedIndicator`. `tint` draws a selected row with its tint and no accent bar, with a `Highlight` border under forced colors. The default, `bar`, looks as before.
- `Footer` and `DescriptionList` accept `divided`, `true` by default. With `divided={false}` a `Footer` draws no line across its top or above its legal row, and a `DescriptionList` draws none between or around its rows in any variant, a narrow `framed` group's edge included. Forced colors draws no line either, but keeps a border around a `framed` group, whose tint it drops. The default `DescriptionList` then reads as bold terms above muted definitions.
- The icon set and the package root export `ListChecks`, `Folder`, `Users` and `Library`, Lucide glyphs for a task application's navigation.
- `ThemeSwitch` inside a disabled `fieldset` now draws itself disabled. Its positions could not be pressed, but it looked the same as a working one. Its disabled look follows the positions rather than the `disabled` prop alone, and a switch disabled by the prop looks as it did.
- `NumberInput`, `TimeField`, `ColorField`, `Slider`, `Rating`, `Toggle` and `DurationField` submit what the person entered from server HTML that is never hydrated, and keep what was entered before hydration.
- Breaking: `Slider` thumbs are `<input type="range">`, `Rating` options are `<input type="radio">`, and `Toggle` is an `<input type="checkbox" role="switch">` inside a `<span class="cinder-toggle">` that takes `class` and the `data-cinder-*` state. Their hidden inputs are gone, an unrated `Rating` submits nothing instead of `0`, a `required` `Rating` blocks native submission, and a `DurationField` whose unit can be chosen also submits `name.unit`.
- `CodeEditor` edits JavaScript, TypeScript, Markdown, YAML, JSON and plain text, loading only the chosen language. It is a `textarea` that posts with its form until CodeMirror loads, takes `diagnostics`, and keeps Tab for moving focus unless `tabIndents` is set.
- `JsonEditor` is built on `CodeEditor`. It now lays out its label and description as `Textarea` does, shows a read-only field and a focused invalid one as `Textarea` does, turns its frame red for a line marked through `diagnostics`, and draws a caret and selection that can be seen in the dark theme.
- New entry point `@lostgradient/cinder/enhance`: `enhance(root)` adds copying a code block, as text or as an image, and copying a table to Cinder markup in static HTML, without Svelte.
- `CodeBlock`'s server HTML keeps the copy button's place but leaves the button out until hydration (or `enhance`) fills it, so a page that never hydrates has no dead control. A copyable block is marked with `data-cinder-copy`.
- A copyable `CodeBlock` that wraps and has no filename header leaves room for two floating buttons (and its language label, when that floats too) beside its first line, hydrated or not, so its first line wraps a little sooner than before. A block that scrolls reserves its floating label's width in the server HTML.
- `CopyButton` announces "Copy failed" to screen readers when the clipboard write fails. Nothing visible changes.
- `Combobox`, `MultiSelect`, `TagInput`, `PinInput` and `PhoneInput` submit what was entered in server HTML that is never hydrated, and keep it through hydration. Once mounted, `name` carries the same entries as before. New entries are `name.text` (`Combobox`'s visible text) and `name.country` and `name.national` (`PhoneInput`'s two controls), always sent. `MultiSelect`'s options are native checkboxes in a native popover, and `TagInput`'s draft submits as one more tag until mount.
- Breaking: `PinInput` is one input with the character cells drawn behind it. The per-character inputs, their `id-segment-n` ids and "Character n of m" labels, and the hidden input are gone. `.cinder-pin-input__segment` is now a drawn cell, and the input, which has the field's `id` and `name`, is `.cinder-pin-input__input`. A long code in a narrow container closes its gaps and then narrows its cells, so every character stays visible.

## 0.41.0

- New `--cinder-reading-*` tokens set long text for reading: seven roles, each with a size, line height, weight and letter spacing, and `--cinder-reading-measure`, a line of about 68 letters. The theme builder edits them.
- Breaking: `Collapsible`, `AccordionItem` and `Faq` are a native `<details>` and `<summary>`, so a page that runs no script opens them, and closed content is in the server HTML. The trigger is no longer a `button`: it carries no `aria-expanded`, and a disabled one carries `aria-disabled`. `lazy` on `Collapsible` and `AccordionItem` mounts content only while open.
- Breaking: every `TabPanel` is in the page, the inactive ones hidden until found, and each `Tab` is a link, so a disabled one carries `aria-disabled` rather than `disabled`. `lazy` on `TabPanel` mounts content only while active. `Tabs` accepts `links`, which draws the bar as a list of the caller's links.
- `LoadMore` accepts `href` and `Table` accepts `sortLinks`, so a page that runs no script can page and sort.
- `Input` and `NumberInput` accept `units`, `unit`, `unitLabel` and `onUnitChange`: a menu of units inside the field, at its end, so a number and its unit read as one control. It takes the place of `trailing`, and converting the value is the page's.
- `NumberInput` asks for a keyboard with a minus key when `min` is below zero. An iPhone's decimal keypad has none.
- `ColorPicker`: a swipe up or down that starts on the hue or alpha slider scrolls the page instead of changing the color. A slider whose drag the browser cancels puts the earlier color back, and `onValueChange` reports it.
- `ColorPicker`: a handle at the end of its track stays inside it, and all of it can be dragged. Its swatch, and `ColorField`'s, show a see-through color solid on one half.
- `ColorPicker`: black, white and gray keep the hue chosen for them when the page hands the same color back.
- `PricingCard` accepts `formAction`, and a `PricingComparison` tier's `callToAction` accepts `formAction` in place of `href`: a button in a form that sends a `POST`, with or without JavaScript. The `FormAction` type is exported. `PricingCard` also accepts `selectedLabel`.
- `PlanSummary` shows a person's current plan and its status, and `UpgradePrompt` says which plan opens a locked feature.
- A word too long for a `PricingCard` feature now wraps instead of being cut off, a price period keeps its own spaces, and each `PricingComparison` call to action stands further from its price. `PricingComparison` accepts `featuresLabel`.
- `PricingCard` draws check marks instead of dots, its plan name larger, and `selected` as a sentence-case badge. It accepts `headingLevel`.
- `PricingComparison`'s table header has a row each for name, price, description and call to action, so every plan's price and action line up whatever wraps, and a plan's price is a column header of its own. The header sticks again and group labels are start aligned. In a wide stacked card a call to action takes its own width. A link and a form button are now the same height.
- A wrapped `Button` label is now centred on a link as it is on a button.
- `DatePicker` and `DateRangeField` accept `name` and `required`, so a native form submits them, including in server HTML that is never hydrated. `DateRangeField` submits `name.start` and `name.end`.
- A form reset now empties the value of `DateRangeField` along with its text, and its text follows the value when a clamp keeps it. A reset button now empties the value of `DatePicker` too.
- `DropZone` and `FileUpload` accept `foldersAllowed` and `onFilesWithPaths`: a dropped folder delivers every file inside it with its path, and `FileUpload` shows a "Choose folder" button.
- Breaking: `RejectedFile.file`, `FileUploadRejection.file` and `FileUploadEntry.file` are optional, because a folder or an unreadable entry has no `File`. `RejectedFile` and `FileUploadRejection` carry a `path`, and `FileUploadRejectionReason` adds `folder` and `unreadable`. A folder dropped where folders are not allowed is now refused instead of arriving as an empty file.
- `LineChart`, `AreaChart` and `BarChart` accept `referenceLines`, and `minimum` and `maximum` on a numeric axis. `LineChart` and `AreaChart` also accept `markers`, a series `lineStyle`, and a `scrub` interaction mode with a bindable `selectedX`. `LineChart` accepts `endLabelsVisible`.
- `NavigationBar` accepts `divided`: with `divided={false}` the bar draws no line. A page that ends in `placement="bottom"` is no longer 5 pixels taller than its screen, and a focused tab's ring stays inside the tab.

## 0.40.0

- Breaking: callbacks are named one way across Cinder. A callback that reports a bindable prop is `on<Prop>Change`, `on<Prop>ChangeRequest` can refuse the change, `onDismiss` means the person closed it, `onExitComplete` means the closing animation finished, and a lowercase name is always the DOM's own event. The old names are gone:
  - `Checkbox` and `Toggle`: `onValueChange` is `onCheckedChange`, and `onValueChangeRequest` is `onCheckedChangeRequest`.
  - `Collapsible`, and the detail of a `RunStepTimeline` step: `onToggle` is `onOpenChange`.
  - `Carousel`: `onSlideChange` is `onActiveIndexChange`.
  - `KeyValueEditor`: `onValueChange` is `onEntriesChange`.
  - `Citation`: `onCloseComplete` is `onExitComplete`. `CommandPalette`: `onClose` is `onExitComplete`.
  - `SelectionPopover`: `onClose` is `onDismiss`.
  - `DataTable`: `onReachEnd` is `onEndReached`.
  - `DropZone`: `onFiles` is `onFilesAccepted`.
  - `StackedListItem`: `onRetryClick` is `onRetry`. `TerminalFrame`: `onReloadRequest` is `onReload`.
  - `Image`: `onLoad` and `onError` are `onload` and `onerror`.
- More components say when they change a bindable prop, so a page can listen without binding. Each callback runs only when the component makes the change, never when the page does or when a form resets.
  - `onOpenChange`: `AlertDialog`, `CommandMenu`, `CommandPalette`, `ConfirmDialog`, `Drawer`, `Dropdown`, `InlineConfirm`, `Modal`, `Popover`, `SpeedDial`, `ToolCallPanel`, `ToolCallRail` and `ToolPicker`. `NavigationBar` has `onMobileMenuOpenChange`.
  - `onExpandedChange`: `SideNavigationGroup`, `StackedListItem` and `Text`. `Accordion` and `Tree` have `onExpandedIdsChange`, and `Sidebar` has `onCollapsedChange`.
  - Selection: `ChoiceGrid` has `onValueChange` and `onValuesChange`, `DataTable` has `onSelectedRowIdsChange`, `MultiSelect` and `Tree` have `onSelectedIdsChange`, `RadioGroup` has `onValueChange`, and `ToolPicker` has `onSelectedChange`.
  - `Pagination` has `onCurrentPageChange`, and `Textarea` has `onValueChange`.
- `Slider` accepts `rangeVisible`, to hide the filled part of the track for a position rather than an amount, and `snapToTicks`, so a `ticks` array can mark values without limiting input to them.
- `Knob` accepts `icon`, drawn above the dial and before the label. Its keyboard focus ring now takes `--cinder-ring-color` instead of the accent.
- A `ColorSwatch` accepts `secondaryColor`, splitting the swatch diagonally, and `value`, its identity for selection, duplicate removal and `onValueChange` in place of `color`.
- A `FeatureList` item accepts `titleHref`, which links its title, and `links`, a row of `{ label, href }` links under its description (`FeatureListLink`). The title's font, size, weight, letter spacing and line height can be set with custom properties such as `--cinder-feature-list-title-font-family`.
- `ArticleCard` accepts `layout="plain"`, with no box and the date in a column of its own, and custom properties for the title's font, size, weight, letter spacing and line height, such as `--cinder-article-card-title-font-size`.
- `Hero` and `ArticleHeader` titles can be set at display sizes with custom properties for the font, size, weight, letter spacing, line height and widest width, such as `--cinder-hero-title-font-size` and `--cinder-hero-title-max-inline-size`. Unset, they look as before.
- A word too long for a `Hero` title, an `ArticleCard` title or a `FeatureList` item now wraps instead of running out of its box.
- `NewsletterSignup` accepts `action`, `method`, `emailName` and `hiddenFields`, and the quick-add row of `GroupedList` accepts `action`, `method`, `name` and `hiddenFields`, so both submit natively, including in server HTML that is never hydrated. Both forms post by default, so a form with no `action` no longer puts the address in the URL.
- The `GroupedList` quick-add button is always in the row, and the input is `required`, instead of the button appearing once there is text.
- `Pagination` renders real links: `buildHref` with `totalPages` links previous, next and every page number, and `previousHref` and `nextHref` link previous and next for a caller with cursors. They work in server HTML that is never hydrated. The types reject mixing them with each other or with the button and callback props.
- `Image` accepts `sources`, drawn as a `<picture>` around the image, and the `image` of `ArticleHeader` and `ArticleCard` accepts `sources`, `srcset` and `sizes`.
- `Image`, and the pictures in `ArticleHeader`, `ArticleCard` and `PersonCard`, show in server HTML before any script runs. They were transparent until hydration. An image the script finds still loading carries `data-cinder-loading` and fades in as before.
- `RelativeTime` writes a calendar date in server HTML, such as "December 22, 2026", where it wrote nothing. It changes to the relative label on hydration.
- `NavigationItem` keeps its padding and corners, and draws no line under itself, when a page loads the shared row styles after it. This also holds for every other component built on those rows.

## 0.39.0

- A named subpath import such as `import { Button } from '@lostgradient/cinder/button'` keeps its component's styles in a production build. Vite drops a stylesheet that only the subpath's entry imports, so each component file now imports its own.
- The base stylesheet, Table's and Button's are much smaller. Themed tokens are declared once instead of three times, and a light section nested in a dark one, or the reverse, now resolves every token for its own theme.
- The base stylesheet no longer carries the styles only Cinder's components use, such as input frames and option rows. Each component brings what it needs. `_control-item.css` is gone.
- Breaking: these tokens, which nothing read, are gone: `--cinder-duration-instant`, `--cinder-duration-slow`, `--cinder-ease-accelerate`, `--cinder-gap-inline`, `--cinder-opacity-faint`, `--cinder-status-danger-muted`, `--cinder-status-danger-subtle`, `--cinder-status-info-muted`, `--cinder-status-info-solid-active`, `--cinder-status-info-solid-hover`, `--cinder-status-info-subtle`, `--cinder-status-success-muted`, `--cinder-status-success-solid-active`, `--cinder-status-success-solid-hover`, `--cinder-status-success-subtle`, `--cinder-status-warning-muted`, `--cinder-status-warning-solid-hover`, `--cinder-status-warning-subtle`, `--cinder-tracking-normal`.
- Table writes the form it stacks into on `<table data-cinder-stack-form>` in server HTML, so a narrow table has its final layout before scripts run.
- A component's stylesheet now loads after those of the components it is built from, so its own overrides apply however a page imports them. Styles that were written but lost to load order now show: ShortcutField's Clear shares the field's corner, FilterBar's search icon is tinted while a query is active, DateRangeField's calendar button has its border, and ListDetail's divider is one pixel wide.
- A pressed icon-only ghost `Button` shows its pressed fill while hovered, and an icon-only `ghost-danger` one hides its border under the focus ring, as every other variant does. Two compact icon-only buttons, one in a Tooltip and one not, no longer overlap their touch targets.
- A `flush` ghost button keeps its word on one line inside a `Banner` and any other container that fits its content. It no longer wraps a word such as "Dismiss" one letter early, or leaves a gap at the end of a wide banner.
- Under reduced motion, animations and transitions last `0s` instead of `0.01ms`. A transition of `0s` sends no `transitionend`, so code that waits for one from a Cinder element must also handle no transition. Fades that follow the scroll position still show. An open `Popover` now focuses its first control under reduced motion, as it always did otherwise; before, that control was still hidden and the panel itself took focus.
- A `Button` that is `loading` carries `aria-busy` and no longer `aria-disabled`, so a form's submit button can use `loading` without a reason beside it. It still ignores presses and Enter, keeps focus and looks the same. A test that looks for `aria-disabled` on a loading button should look for `aria-busy`. A loading link still carries `aria-disabled`.
- Breaking: `GroupedListItem` loses `largeActions`, `Select` loses `flush`, and `StackedListItem` loses `compactTimeBeforeTitle`. On a touch screen a row's compact buttons reach the touch size through their hit area.
- `DescriptionList` accepts `density="compact"`, which draws `two-column` rows a line apart. `SchemaForm` accepts `size`, the size of its text, number and choice controls. `ApprovalCard` accepts `requiresSecondPress`, for an approval that takes a second press although it can be undone.
- An external `Link` and an external `EmptyState` action tell screen readers that they open a new tab. `newTabLabel` translates the words.
- `SchemaView` marks a required field with the shared asterisk instead of a red dot, and a code block has the same quiet edge as a panel.

## 0.38.0

- `ThemeSwitch` accepts `aria-invalid` and `aria-describedby`, and takes both from a surrounding `FormField` or `SettingRow` with an `error`, so it can show and announce that a choice wasn't saved. An invalid switch draws the danger edge.
- The edge of the `ThemeSwitch` track, and the edge of its selected thumb, clear 3:1 against what is behind them in light and dark. `--cinder-theme-switch-sky-border` is darker in light, and `--cinder-theme-switch-night-border` is lighter in dark.
- `ThemeSwitch` keeps its own width in a column that stretches its children, such as a narrow `SettingRow`, and on touch screens its track lines up with what is around it instead of sitting 15px in.
- `EventCalendar` accepts `layout="days"`: `dayCount` days from `startDate`, side by side, and a list in a narrow container. Timed, all-day and `marked` entries look different, an event can name its `kind`, and `toolbar`, `toolbarVisible`, `emptyDaysVisible`, `dayLabel` and `timeLabel` fit it to a page. The month and agenda look as before.
- `EventCalendar` accepts `timeZone`, which every layout places and times events in, including across a clock change.
- `ScheduleBuilder` can offer two more repeats, named in `repeatsOptions`: `calendar-interval` counts days or weeks from a start date, and `after-completion` counts them from the last completion. With one option it draws no Repeats field. `timeZoneVisible` hides the zone field. `afterCompletionUnits` and `afterCompletionText` set the units and the words of an after-completion repeat.
- `ScheduleValue` gains `{ calendarInterval, timeZone }` and `{ afterCompletion, timeZone }`. A builder emits them only when it offers those repeats, but code that reads a `ScheduleValue` must narrow it further than "`every`, or else `cron`".
- `describeSchedule` is exported, and returns the sentence a schedule reads back as.
- `CommandPalette` accepts `status`, a loading, info, success, warning or error message beside its rows, with an optional action. `listLabel` names the list, `closeButtonVisible` closes it with an icon button at every width, and `onShiftEnter` handles Shift+Return apart from Return.
- `DatePicker` centres the icon in its calendar button, and its field has the height and label gap of the other fields. Its focus ring wraps the whole field.

## 0.37.0

- Every component compiles without warnings on Svelte 5.61.1 through 5.63.0, so an application that fails its build on compiler warnings can use Svelte 5.62 and later. The `{@const}` tags, `class:` directives and `use:` actions that Svelte 5.62 deprecated are gone from the package, and the usage examples show `{const}` declarations.
- `MarkdownField` moved to `@lostgradient/editor`. Import it from there: Cinder no longer exports it.
- `@lostgradient/cinder/native-select` exports the native select alone, without the listbox and its positioning code.
- Checkbox, radio, rating, ChoiceGrid and select marks draw without `data:` images, so they show under a Content Security Policy that blocks images.

## 0.34.0

- `Slider` adds typed `onValueCommit` and `onValueCancel` callbacks for reversible pointer and keyboard previews, with one settlement per changed gesture.

- `TableRow` accepts `attached` for a row that belongs to the row before it, such as a full-width note about it: no divider falls between the two, hovering either row tints both, and an open or current row's tint covers its attached row. In a selectable table an attached row takes no selection props.
- `Table` and `TableCell` accept `verticalAlign` (`'top'` or `'middle'`, the default). A `top` table puts every body cell's first line at the top of its row, and a cell's own value overrides its table's. `TableVerticalAlign` is exported.
- FilterBar's `FacetOption` accepts `code`, as `SelectOption` does, for an option whose label is an identifier. A select facet draws it in the monospace face in its list and on its control, and a choice facet's popover row and the Filter menu draw its label so too.
- `Statistic` accepts `loadingCaption`, which keeps a placeholder line for the caption while `loading`, so a captioned statistic is as tall while it loads, and `loadingValueWidth`, a CSS length for the value's placeholder bar (`3rem` by default, as before).
- A FilterBar select facet holding a value other than its clearing row reads as set: its `Select` takes `tone="accent"` and the control carries `data-cinder-applied`. A facet at its clearing row renders as before.
- The icon set exports `ArrowDownWideNarrow` and `ArrowUpDown`, for a control that opens a sort menu and a sort whose direction is not chosen yet.

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
