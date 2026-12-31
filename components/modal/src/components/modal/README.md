# Modal

Generic modal shell for rich content, forms, and structured workflows. Use the more specialised components when the content fits their narrower contract.

See the [dialog preset boundary](https://github.com/stevekinney/cinder/blob/main/docs/decisions/dialog-presets.md) for the durable distinction from ConfirmDialog and AlertDialog.

## Body and footer

The body's children sit 16px apart, so a sentence and what follows it never touch. A page that wants another distance sets its own margin on the child.

The dialog's actions go in `footer`, which aligns them to the end, keeps them in view while the body scrolls, and lays them out on a phone. To submit a form in the body, give the form an `id` and the submit button a matching `form`. In development, a modal with no footer whose body, or whose form, ends in a row of buttons logs a warning.

## As a bottom sheet

`sheetBelow` (a CSS length; `"760px"` by default, as for ConfirmDialog, so every dialog takes one narrow-screen presentation; `false` keeps the centred card) makes the modal dock to the bottom edge below that viewport width. It reads the viewport, not a container: a dialog opens in the top layer, where the viewport is the only container it has. Docked, it has a 20px top radius with a square bottom edge, a grabber, an upward shadow, 32px of padding under the last row (more where the device reports a bottom safe area), a height capped so the body scrolls inside the sheet, and a lift above the on-screen keyboard. Footer actions wrap as needed; secondary actions keep their intrinsic width while the final confirmation fills available space and can wrap its label instead of overflowing. DOM order is unchanged, so the first action keeps initial focus. Under reduced motion the sheet cross-fades instead of sliding.

## Title size

`--cinder-modal-title-font-size` sizes the title, in the dialog and in the phone sheet. Set it on the `Modal` or an ancestor. The close button stays centered on the title's first line. Use `rem` or `px`: the button reads the value too, and `em` differs between the title and the button. Dialogs built on `Modal`, such as `ConfirmDialog`, take it.

Give a large title a smaller size on phones: at 200% text a very long one can push the close button off the screen.

```css
.capture {
  --cinder-modal-title-font-size: 1.5rem;
}
```

## Rules under the header and over the footer

A modal whose body scrolls draws a rule under its header and over its footer. `divided={false}` draws neither, centred or docked as a sheet, and whether or not the body scrolls. Content that scrolls behind the header fades out under it instead, as it already does at the body's end. Forced colors draws no fade under the header, so there the header is set apart by its own space, as the rows of a `GroupedList` with `divided={false}` are.

## Unhydrated pages

On a page that is never hydrated, no dialog is drawn, open or closed. A modal interaction needs a script, and the rest of the page stays usable without it. Content a person must reach on a page without a script belongs in the page.

## Choosing this component

- Presenting rich or structured content (forms, multi-step wizards, detail views) inside a blocking overlay.
- Collecting structured input — especially when multiple fields or widgets are involved.
- Displaying content that requires user interaction before the page can continue, but where the interaction is more than a simple yes/no.

## Choosing something else

- Two-action confirm/cancel prompts — use [`ConfirmDialog`](../../../../confirm-dialog/src/components/confirm-dialog/README.md) instead. It handles autofocus on the cancel button, `aria-describedby`, and the destructive-variant button automatically.
- Urgent blocking acknowledgements that must not be dismissed by Escape or backdrop click — use [`AlertDialog`](../../../../alert-dialog/src/components/alert-dialog/README.md) instead.
- Navigation — use a page transition or router link instead. Modals break the browser's back-button mental model.
- Persistent side content — use a [`Drawer`](../../../../drawer/src/components/drawer/README.md) or [`Sidebar`](../../../../side-navigation/src/components/sidebar/README.md) so the content stays visible while the user works.
- Displaying information that does not require a decision — use a [`Popover`](../../../../popover/src/components/popover/README.md) or inline content instead.

## Dialog model

Cinder provides three dialog-level components with distinct interaction contracts.

**`Modal`** is the generic shell. It handles focus capture/restore, body scroll lock, Escape dismissal, backdrop dismissal, and an optional close button. All three dismissal affordances are on by default (`dismissOnBackdropClick`, `dismissOnEscape`, `closeButtonVisible`). Use Modal when the content is richer than a simple prompt.

A backdrop click dismisses the modal only when the press starts and the click ends on the backdrop. In chromeless mode, the panel, body, and elements marked with `data-cinder-modal-backdrop` also qualify when the press and click target the same element.

**`ConfirmDialog`** is a preset for user-initiated binary decisions. It composes Modal + two Buttons, defaults focus to the cancel button (the industry-standard guard against accidental destructive confirms), and wires `aria-describedby` automatically. Escape, backdrop click, and the close-X all fire `onCancel`. Use it for "Delete account?", "Discard changes?", and similar two-action prompts.

**`AlertDialog`** is a preset for urgent, blocking acknowledgements. It renders Modal with `role="alertdialog"`, `dismissOnBackdropClick={false}`, `dismissOnEscape={false}`, and no close button. The user must click an explicit action button to proceed. Use it for session expiry and system-level errors — cases where the _system_ surfaces a condition that must be acknowledged before continuing. For user-initiated actions (even high-impact ones), use `ConfirmDialog` instead.

## The `role` prop and `alertdialog`

Modal accepts `role="alertdialog"` directly. This is intentional: some applications need to compose their own sticky dialog outside the `AlertDialog` preset (for example, a dialog with richer body content than `AlertDialog`'s plain-text `description` prop allows).

When composing `role="alertdialog"` on Modal directly:

- Set `dismissOnBackdropClick={false}` and `dismissOnEscape={false}` — otherwise the urgent-blocking contract is broken.
- Set `closeButtonVisible={false}` — a close-X contradicts the "must acknowledge" intent.
- Pass `describedById` pointing at a descriptive element in the body — `aria-describedby` is required for `alertdialog`.

If the content fits the plain-text `description` constraint, prefer `AlertDialog` over composing Modal + `role="alertdialog"` manually.

## Chrome modes and the `title` / `aria-label` contract

Modal's default chrome (`chrome="default"`, the default) renders a header with a visible title, a border, `max-width: min(90vw, 32rem)`, and body padding. `chrome="none"` renders a chromeless, full-bleed surface instead — no header, border, max-width, or padding — while every coordination guarantee (focus trap, scroll lock, escape-stack participation, the exit-transition lifecycle, `role="dialog"`/`aria-modal`) is unchanged.

The two chromes have complementary naming requirements, since the dialog must always have an accessible name:

- `chrome="default"` requires `title` — it's rendered as the visible heading _and_ used as the accessible name via `aria-labelledby`.
- `chrome="none"` requires `aria-label` instead — no header renders, so there's nothing to point `aria-labelledby` at.

This conditional requirement is expressed in the generated JSON Schema below via a modal-specific `allOf` branch (see `generate-component-schema.ts`'s `applyModalSchemaRules`-equivalent block) — the schema's flat `required` list can't show it directly, since a discriminated union doesn't collapse into one unconditional list. A dev-time warning fires if either chrome renders without its required name source.

## Related components

- [`ConfirmDialog`](../../../../confirm-dialog/src/components/confirm-dialog/README.md) — pre-wired confirm/cancel variant built on Modal. Use for binary decisions.
- [`AlertDialog`](../../../../alert-dialog/src/components/alert-dialog/README.md) — sticky alert dialog that cannot be dismissed by Escape or backdrop click. Use for urgent acknowledgements.
- [`Drawer`](../../../../drawer/src/components/drawer/README.md) — side-anchored overlay for supplementary content.
- [`Drawer`](../../../../drawer/src/components/drawer/README.md) with `placement="bottom"` — bottom-anchored overlay for mobile-style interactions.
- [`Popover`](../../../../popover/src/components/popover/README.md) — non-blocking floating panel for contextual content.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { Input } from '@lostgradient/cinder';
  import { Modal } from '@lostgradient/cinder';
  let open = $state(false);
  let name = $state('');
  let triggerRef: HTMLElement | null = $state(null);
</script>

<Button
  label="Rename item"
  onclick={(event: MouseEvent) => {
    triggerRef = event.currentTarget as HTMLElement;
    open = true;
  }}
/>

<Modal bind:open title="Rename item" {triggerRef}>
  <Input id="modal-name" bind:value={name} label="New name" placeholder="Enter a name…" autofocus />
  {#snippet footer()}
    <Button variant="secondary" label="Cancel" onclick={() => (open = false)} />
    <Button variant="primary" label="Save" onclick={() => (open = false)} />
  {/snippet}
</Modal>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-label` | `string` | no | — | Not used in the default chrome — the visible title supplies the accessible name instead. |
| `chrome` | `"default"` \| `"none"` | no | — | Chrome mode. `'default'` renders the header, visible title, border, `max-width: min(90vw, 32rem)`, and body padding. `'none'` renders a chromeless, full-bleed surface — the header, title, border, max-width, and padding are all suppressed, but coordination (focus trap, scroll lock, escape-stack participation, the exit-transition lifecycle, `role="dialog"` and `aria-modal`) is entirely unchanged. Default `'default'`. |
| `class` | `string` | no | — | Additional class names merged with the component's root class. |
| `closeButtonVisible` | `boolean` | no | — | When true, renders the close button in the upper corner of the modal panel. Default `true`. |
| `describedById` | `string` | no | — | When set, applied as aria-describedby on the underlying <dialog>. Pass a short, plain description ID only. |
| `description` | `string` | no | — | A line under the title that says what the dialog is for or what state it is in, such as "Paste an API key, then test it." Drawn muted in the header and wired to `aria-describedby` unless `describedById` names something else. Keep it to one short sentence. |
| `dismissOnBackdropClick` | `boolean` | no | — | When true, clicking the backdrop outside the modal panel dismisses it. Default `true`. |
| `dismissOnEscape` | `boolean` | no | — | When true, pressing Escape dismisses the modal. Default `true`. |
| `divided` | `boolean` | no | `true` | Draws a rule under the header and over the footer while the body scrolls. Set `false` for a modal with none, where content that scrolls behind the header fades out under it instead. |
| `open` | `boolean` | yes | — | Controls whether the modal is open; bindable for controlled usage. |
| `role` | `"dialog"` \| `"alertdialog"` | no | — | ARIA role applied to the underlying dialog element. Default `dialog`. |
| `sheetBelow` | `string` \| `false` | no | `"760px"` | Viewport width below which the modal opens as a bottom sheet instead of a centred card: it docks to the bottom edge with rounded top corners and, when a backdrop press can dismiss it, a grabber (an alertdialog draws none, since the handle would promise a gesture), its footer actions stack at full width, drawn at the button's painted height with the 44px reached through its hit area, with the last action (the confirmation) first, and it rides above the on-screen keyboard and the bottom safe area. A CSS length such as `"760px"`, or `false` for the centred card at every width. Ignored for `chrome="none"`. |
| `title` | `string` | no | — | Text rendered as the modal's visible heading and used as its accessible label. |
| `children` | `(opaque)` | yes | — | The body. Its children sit 16px apart. The dialog's actions go in `footer`, not here. Not expressible in JSON Schema; see the component types for the signature. |
| `footer` | `(opaque)` | no | — | The dialog's actions, such as Cancel and Save, as `Button`s with no wrapper: the footer aligns them to the end, keeps them in view while the body scrolls, and lays them out on a phone. To submit a form in the body, give the form an `id` and the submit button a matching `form`. Not expressible in JSON Schema; see the component types for the signature. |
| `headerTrailing` | `(opaque)` | no | — | Content drawn at the trailing edge of the header, on the title's line (a count such as "3 of 9 chosen"). It is not part of the dialog's accessible name. With the close button hidden it sits at the panel's own padding; with the close button shown it stays clear of it. Ignored by `chrome="none"`, which draws no header. Not expressible in JSON Schema; see the component types for the signature. |
| `onDismiss` | `(opaque)` | no | — | Fired on user-initiated dismissal. Includes: Escape key (native dialog 'cancel' event), backdrop click, and the close-X button. EXCLUDES: parent-driven open = false. Callbacks are not awaited and thrown callbacks do not block close. Not expressible in JSON Schema; see the component types for the signature. |
| `onExitComplete` | `(opaque)` | no | — | Fired once the exit transition genuinely finishes and the panel actually unmounts — not when `open` first flips false. Modal keeps its children mounted for the whole exit-transition window (via `SlidingDialogState`), so a CONSUMER that composes Modal and wraps it in its own `{#if}` keyed directly on the same condition that flips `open` false would destroy the whole component instance before this exit ever gets a chance to play. Use this callback to decouple that wrapping condition from the live open state: keep the composing consumer's own mount gate true until this fires, then clear it. Fires immediately (no animation) when `prefers-reduced-motion: reduce` collapses the transition duration to zero. Does NOT fire if `open` flips back to true before the exit transition completes (a reopen-during-close) — the panel never actually unmounts in that case, so the composing consumer's mount gate must stay on. Same pattern as `PopoverProps`/`SelectionPopoverProps`' `onExitComplete` (CIN-376). Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the modal closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `triggerRef` | `(opaque)` | no | — | Where focus returns on close; without it, the element that held focus before the dialog opened. If neither is still in the page at close (a deleted row), focus goes to the nearest element that was around the opener, such as the row's list. To choose the place yourself, point this at it before closing; an element that is not focusable of its own needs `tabindex="-1"`. In a long list, point it at the next row, so a person carries on where they were. Safari focuses no button on a press; a dialog mounted only as it opens has not seen the press, so pass this there. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-modal-backdrop`
- `--cinder-modal-edge`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
