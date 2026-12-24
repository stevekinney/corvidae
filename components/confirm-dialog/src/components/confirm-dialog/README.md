# ConfirmDialog

Pre-wired modal dialog for user-initiated binary decisions: "proceed" or "cancel". Focus defaults to the cancel button — the industry-standard guard against accidental destructive confirms.

See the [dialog preset boundary](https://github.com/stevekinney/cinder/blob/main/docs/decisions/dialog-presets.md) for the preserved role, acknowledgement, and dismissal contract.

Below a 760px viewport, the dialog is a bottom sheet with a grabber. Cancel stays compact and shares a row with confirmation when it fits; a long confirmation wraps inside the available sheet instead of overflowing it. Both have a 44px hit area and Cancel keeps initial focus. Escape closes the sheet. Set `sheetBelow` to a CSS length to adjust the breakpoint or to `false` for the centred dialog at every width.

## Dialog model

ConfirmDialog is one of three dialog-level components:

- **`Modal`** — generic shell for rich content and forms. Use when the interaction requires more than two actions or rich body content.
- **`ConfirmDialog`** — this component. Preset for user-initiated yes/no decisions. Escape, backdrop click, and the close-X all fire `onCancel`.
- **`AlertDialog`** — preset for urgent blocking acknowledgements. Cannot be dismissed by Escape or backdrop click. No close button. The user _must_ click an action button.

The key distinction between ConfirmDialog and AlertDialog is _who initiates_ the interruption:

- ConfirmDialog is for user-initiated actions that need a safety gate ("You clicked Delete — are you sure?"). Escape is a safe exit; cancel is the default focus.
- AlertDialog is for system-initiated or out-of-band urgency ("Your session expired", "A background process failed"). Escape is blocked; acknowledgement is mandatory.

## Choosing this component

- Asking the user to confirm before deleting, discarding, or publishing something that cannot easily be undone.
- Any two-action flow where the only choices are "proceed" and "cancel" — ConfirmDialog saves you from composing Modal + two Buttons manually.
- Destructive actions: set `destructive` to apply the danger variant to the confirm button.

## Choosing something else

- When the dialog body needs rich content beyond a list, a note and a few labelled controls (a long form of many fields, several sections, markup around controls) — compose [`Modal`](../../../../modal/src/components/modal/README.md) directly instead. A plain list, a short note, or one or two labelled controls that change what the confirmation does (a checkbox, a reason field) go in `options`; see [A list or a note in `options`](#a-list-or-a-note-in-options).
- When more than two actions are needed — use [`Modal`](../../../../modal/src/components/modal/README.md) with a custom `footer` snippet.
- When the dialog is triggered by a system event or out-of-band condition requiring mandatory acknowledgement — use [`AlertDialog`](../../../../alert-dialog/src/components/alert-dialog/README.md) instead.
- Non-blocking notifications — use a toast or inline alert that does not interrupt the flow.

## Related components

- [`Modal`](../../../../modal/src/components/modal/README.md) — the underlying primitive; use directly when you need more control over content or actions.
- [`AlertDialog`](../../../../alert-dialog/src/components/alert-dialog/README.md) — sticky blocking acknowledgement; cannot be dismissed by Escape or backdrop click.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { ConfirmDialog } from '@lostgradient/cinder';

  let open = $state(false);
  let triggerRef: HTMLElement | null = $state(null);
  let lastAction = $state('');
</script>

<div style="display: flex; flex-direction: column; gap: 1rem; align-items: flex-start;">
  <Button
    label="Delete item"
    variant="danger"
    onclick={(event: MouseEvent) => {
      triggerRef = event.currentTarget as HTMLElement;
      open = true;
    }}
  />

  {#if lastAction}
    <p style="margin: 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
      Last action: <strong>{lastAction}</strong>
    </p>
  {/if}
</div>

<ConfirmDialog
  bind:open
  {triggerRef}
  title="Delete item?"
  description="This permanently removes the item. This action cannot be undone."
  destructive
  confirmLabel="Delete"
  onConfirm={() => (lastAction = 'confirmed')}
  onCancel={() => (lastAction = 'cancelled')}
/>
```

## A list or a note in `options`

Put what each choice does in `options`. A plain `<ul>` as a direct child is drawn as flat rows: no bullets, a hairline between rows, and long words wrap. Each `<li>` is one item, usually a `<strong>` name and one sentence; join them with a full stop or a colon. A `<p>` as a direct child is a note and takes the description's muted, small treatment. Do not wrap the list in a card, callout, or tinted panel: the dialog is already the surface, and the page adds no CSS for the list.

```svelte
<ConfirmDialog
  bind:open
  title="Disable the plugin?"
  description="These stop working until you enable it again."
  confirmLabel="Disable"
  onConfirm={disable}
>
  {#snippet options()}
    <ul>
      <li><strong>Agents.</strong> Two agents stop running.</li>
      <li><strong>Tools.</strong> Three tools leave the catalog.</li>
    </ul>
    <p>Nothing is deleted.</p>
  {/snippet}
</ConfirmDialog>
```

Cancel keeps the first focus. The exception is a form in `options` that the person fills in before anything can be confirmed: put `data-cinder-initial-focus` on its first field and that field, which comes before Cancel in the dialog, takes the first focus instead. `autofocus` does the same, but a browser blocks it in a cross-origin frame.

## Waiting for the answer: `pending`

Set `pending` while what the dialog confirms is still being worked out, such as a count the server has not answered. The description and options regions show a skeleton that keeps the room the answer will take, `pendingLabel` is announced once as a status, and the confirm button cannot be pressed. Cancel stays enabled and keeps the first focus, so a person can leave while the answer is in flight. The typed field waits with the rest of the body, and entering `pending` clears what was typed, so a new answer is confirmed afresh. Nothing describes the dialog while it waits; `aria-describedby` returns with the description.

```svelte
<ConfirmDialog
  bind:open
  title="Purge finished workflows?"
  description="Permanently deletes {matched} finished workflows matching this filter. This can’t be undone."
  destructive
  {pending}
  pendingLabel="Counting the workflows a purge would delete"
  typeToConfirm="purge {matched} workflows"
  confirmLabel="Purge {matched} workflows"
  onConfirm={purge}
/>
```

## A different next step after a failure: `errorAction`

By default a failure keeps the confirm button armed, so pressing it again is the retry. When that is the wrong next step, set `errorAction` to `{ label, onAction }`: the action is drawn in the failure callout and the confirm button is not drawn while the failure shows. Use it for a preview that must be counted again, or work that cannot be repeated as it was. `errorTone="warning"` draws a refusal nothing was done about, such as a stale preview, as a warning instead of a danger callout. Clear `error` and the confirm button returns. Below the sheet breakpoint a lone action normally fills the footer row, but here Cancel (relabel it "Close" with `cancelLabel`) is the only button of the row and the callout's action is what leads, so Close is compact at the inline end instead of a full-width button that outweighs it (an owner exception to the lone-action rule, 2026-11-21). A dialog with nothing to confirm and no failure action keeps the full-width Close.

```svelte
<ConfirmDialog
  bind:open
  title="Purge finished workflows?"
  description="Permanently deletes {count} finished workflows matching this filter. This can’t be undone."
  destructive
  confirmLabel="Purge {count} workflows"
  closeOnConfirm={false}
  error={stale ? 'Nothing was purged. Check the new count before you purge.' : undefined}
  errorTitle={stale ? 'The matching workflows changed' : undefined}
  errorTone="warning"
  errorAction={{ label: 'Refresh preview', onAction: refresh }}
  onConfirm={purge}
/>
```

## A form that is not valid yet, and nothing to confirm

`confirmEnabled={false}` disables the confirm button while the answer it confirms is incomplete, such as a form in `options` that is not valid yet. `confirmVisible={false}` draws no confirm button when there is nothing to confirm, such as the answer to a finished action: Cancel is then the one action, so name it with `cancelLabel` ("Close").

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `busy` | `boolean` | no | `false` | True while the confirmed work is in flight. The confirm button shows `busyLabel` and a spinner and ignores presses (it stays focusable), Cancel is inert, the typed field is read-only, and the dialog cannot be dismissed (Escape, the backdrop and the close button do nothing) until the work answers. Pair it with `closeOnConfirm={false}`, so the dialog stays open to show the answer. |
| `busyLabel` | `string` | no | — | Confirm button label while `busy`, such as "Restoring…" or "Deleting…". Defaults to `confirmLabel`, so the words stay put and only the spinner shows. |
| `cancelLabel` | `string` | no | `"Cancel"` | Label for the cancel button, which ALWAYS renders. |
| `class` | `string` | no | — | Optional extra class on the underlying <Modal>. Destructured as `class: className` per repo convention. |
| `closeOnConfirm` | `boolean` | no | `true` | Whether the dialog closes itself when the confirm button is pressed. Set `false` when the confirmed work can fail and the page needs the dialog to stay open to show it: the page then closes the dialog with `open = false` once the work succeeds. |
| `confirmEnabled` | `boolean` | no | `true` | Whether the confirm button can be pressed. Set `false` while the answer it confirms is incomplete, such as a form in `options` that is not valid yet. The typed confirmation and `pending` disable it as well. |
| `confirmLabel` | `string` | yes | — | Confirm button label. Required — no default. Name the action being confirmed: - Destructive: "Delete", "Discard changes", "Remove from organization". - Non-destructive: "Save", "Continue", "Publish". Never use "OK" or "Confirm" in production — they don't describe the action. |
| `confirmVisible` | `boolean` | no | `true` | Whether the confirm button is drawn. Set `false` when there is nothing to confirm, such as the answer to a finished action: Cancel is then the one action, so name it with `cancelLabel` ("Close"). |
| `destructive` | `boolean` | no | — | When true, the confirm button uses variant="danger". The cancel button still receives default focus regardless — color is never the sole destructive signal. |
| `error` | `string` | no | — | Why the confirmed work failed, in a danger callout between the body and the actions that is announced as it appears: "Nothing was deleted." The dialog stays open, the typed text stays, and the confirm button stays armed under its own label, so pressing it again is the retry. Clear it to hide the callout. |
| `errorTitle` | `string` | no | — | Title of the failure callout, such as "Couldn’t delete the agent.", drawn on its own line above `error` as every Callout title is. Shown only with `error`. |
| `errorTone` | `"danger"` \| `"warning"` | no | `"danger"` | Tone of the failure callout: `danger` (the default) for work that failed, `warning` for a refusal that nothing was done about, such as a preview that went stale before it was confirmed. |
| `open` | `boolean` | yes | — | Controls visibility. Bindable. |
| `pending` | `boolean` | no | `false` | True while what the dialog confirms is still being worked out, such as a count the server has not answered: the description and options show a skeleton, the typed field waits, and the confirm button cannot be pressed. Cancel stays enabled and focusable. Entering `pending` clears the typed text, so a new answer is confirmed afresh. |
| `pendingLabel` | `string` | no | `"Loading"` | What the skeleton is waiting for, announced once as a status when `pending` starts, such as "Counting the workflows a purge would delete". |
| `sheetBelow` | `string` \| `false` | no | `"760px"` | Viewport width below which the dialog is a bottom sheet. Cancel stays compact when both actions fit on one row. When the actions stack, both fill the row width, with confirmation above Cancel. Both have 44px hit areas and Cancel keeps initial focus. A CSS length such as `"760px"`, or `false` for the centred dialog at every width. |
| `title` | `string` | yes | — | Modal title; passed through to <Modal>. |
| `typeToConfirm` | `string` | no | — | When set, renders a labelled text input and disables the confirm button until the trimmed input matches this value case-insensitively. The input sits in the footer, above the buttons it gates and outside the scrolling body, so a long description or list never pushes it out of view and it is always in view with the confirm button. |
| `typeToConfirmLabel` | `string` | no | — | Visible label for the typed-confirmation input. Defaults to `Type "<value>" to confirm`. |
| `confirmIcon` | `(opaque)` | no | — | Glyph at the start of the confirm button, such as a restart, stop or trash icon. Decorative: the label names the action. Not expressible in JSON Schema; see the component types for the signature. |
| `description` | `(opaque)` | no | — | Optional body description — a short sentence or two. Rendered as a single <p> and wired to aria-describedby. A string is plain text; a snippet may add phrasing content inside the sentence, such as a key in `<code>`. Anything bigger than a sentence (a list, a code block, a checkbox) goes in `options`, below it. Screen readers announce aria-describedby targets as one continuous run, so keep the description short either way. Not expressible in JSON Schema; see the component types for the signature. |
| `errorAction` | `(opaque)` | no | — | An action in the failure callout, in place of the confirm button. Without it, the failure keeps the confirm button armed and pressing it again is the retry. With it, the confirm button is gone while the failure shows, because pressing it again is the wrong next step (a preview that must be counted again, work that cannot be repeated as it was), and the callout offers the right one: `label` names it and `onAction` runs it. Shown only with `error`. Not expressible in JSON Schema; see the component types for the signature. |
| `onCancel` | `(opaque)` | no | — | Called when the user cancels (cancel button, Escape, or backdrop per the dialog's policy). Not expressible in JSON Schema; see the component types for the signature. |
| `onConfirm` | `(opaque)` | yes | — | Fired when the user activates the confirm button. Required. The component closes itself after, unless `closeOnConfirm` is `false`. Not expressible in JSON Schema; see the component types for the signature. |
| `onExitComplete` | `(opaque)` | no | — | Fired once the underlying modal's exit transition has completed. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the dialog closes itself, before `onConfirm` or `onCancel`. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `options` | `(opaque)` | no | — | Content rendered below the description and above the typed confirmation: a checkbox that changes what the confirmation does, or the exact command about to run in a code block. The description says what the dialog does; the options say what each choice does. Keep the description short, and keep controls here labelled. Cancel keeps the first focus unless a control here carries `data-cinder-initial-focus`: it comes before Cancel in the dialog, so it takes the first focus instead. Use that for a form the person fills in before anything can be confirmed. `autofocus` does the same, but a cross-origin frame blocks it. Not expressible in JSON Schema; see the component types for the signature. |
| `triggerRef` | `(opaque)` | no | — | Forwarded to <Modal>; focus is restored here on close. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
