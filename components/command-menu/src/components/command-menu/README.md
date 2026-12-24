# CommandMenu

Inline caret-anchored slash-command list for textareas, single-line text inputs and contenteditable hosts.

## Usage

```svelte
<script lang="ts">
  import { CommandItem } from '@lostgradient/cinder';
  import { CommandMenu, detectTrigger, type CommandMenuCompletion } from '@lostgradient/cinder';
  import { Textarea } from '@lostgradient/cinder';

  type Command = {
    value: string;
    label: string;
    description: string;
  };

  const commands: Command[] = [
    { value: 'summary', label: 'Summary', description: 'Insert a summary block.' },
    { value: 'decision', label: 'Decision', description: 'Insert a decision marker.' },
    { value: 'follow-up', label: 'Follow-up', description: 'Insert a follow-up item.' },
    { value: 'code', label: 'Code', description: 'Insert a fenced code block.' },
  ];

  let value = $state('Type / to open commands.\n');
  let open = $state(false);
  let query = $state('');
  let caretIndex = $state(0);
  let triggerRange = $state<{ start: number; end: number } | null>(null);
  let anchor: HTMLTextAreaElement | null = $state(null);
  let listboxId = $state<string | undefined>();
  let activeItemId = $state<string | undefined>();

  const filteredCommands = $derived(
    commands.filter((command) => command.label.toLowerCase().includes(query.toLowerCase())),
  );

  function syncTrigger(field: HTMLTextAreaElement) {
    anchor = field;
    const match = detectTrigger({
      text: field.value,
      selectionStart: field.selectionStart,
      selectionEnd: field.selectionEnd,
    });

    if (!match) {
      open = false;
      query = '';
      triggerRange = null;
      activeItemId = undefined;
      return;
    }

    open = true;
    query = match.query;
    caretIndex = match.end;
    triggerRange = { start: match.start, end: match.end };
  }

  function selectCommand(commandValue: string) {
    const command = commands.find((item) => item.value === commandValue);
    if (!command || !anchor || !triggerRange) return;

    const replacement = command.value === 'code' ? '[fenced code block]' : `[${command.label}]`;
    value = `${value.slice(0, triggerRange.start)}${replacement}${value.slice(triggerRange.end)}`;
    const nextCaretIndex = triggerRange.start + replacement.length;
    open = false;
    query = '';
    triggerRange = null;

    queueMicrotask(() => {
      anchor?.focus();
      anchor?.setSelectionRange(nextCaretIndex, nextCaretIndex);
      caretIndex = nextCaretIndex;
    });
  }

  // Ghost-text acceptance completes the typed query in place — it does not
  // select/insert the command. `remainder` is already cased to match the
  // active item's value, so it's appended as-is rather than replacing the
  // whole token with `detail.value` (which would normalize the user's own
  // typed casing).
  function completeGhostText(detail: CommandMenuCompletion) {
    if (!anchor || !triggerRange) return;

    value = `${value.slice(0, triggerRange.end)}${detail.remainder}${value.slice(triggerRange.end)}`;
    const nextCaretIndex = triggerRange.end + detail.remainder.length;
    query = detail.value;
    triggerRange = { start: triggerRange.start, end: nextCaretIndex };

    queueMicrotask(() => {
      anchor?.setSelectionRange(nextCaretIndex, nextCaretIndex);
      caretIndex = nextCaretIndex;
    });
  }
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 42rem;">
  <Textarea
    id="field"
    label="Notes"
    rows={8}
    bind:value
    aria-controls={open ? listboxId : undefined}
    aria-activedescendant={open ? activeItemId : undefined}
    aria-autocomplete="both"
    onfocus={(event) => syncTrigger(event.currentTarget as HTMLTextAreaElement)}
    oninput={(event) => syncTrigger(event.currentTarget as HTMLTextAreaElement)}
    onclick={(event) => syncTrigger(event.currentTarget as HTMLTextAreaElement)}
    onkeyup={(event) => syncTrigger(event.currentTarget as HTMLTextAreaElement)}
  />

  <p style="margin: 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
    Last query: {query || 'none'}
  </p>
</div>

<CommandMenu
  bind:open
  bind:query
  {anchor}
  {caretIndex}
  label="Slash commands"
  onSelect={(selection) => selectCommand(selection.value)}
  onComplete={completeGhostText}
  onDismiss={() => {
    open = false;
    query = '';
    triggerRange = null;
  }}
  onStateChange={(state) => {
    listboxId = state.listboxId;
    activeItemId = state.activeItemId ?? undefined;
  }}
>
  {#snippet items()}
    {#each filteredCommands as command (command.value)}
      <CommandItem value={command.value} description={command.description} selectionMode="parent">
        {command.label}
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty()}
    No commands match "{query}".
  {/snippet}
</CommandMenu>
```

## Caret source anchor

`anchor` is a text field by default. A `contenteditable` editor has no `value` or `selectionStart` to read, and the hidden-mirror measurement the menu uses for a text field cannot place its caret. For such a host, pass a caret source instead: an object with two members.

- `element` is the editing surface. It receives the keys, carries the combobox attributes while the menu is open, and keeps focus. The menu never moves focus into the list.
- `getCaretRect` returns the caret's viewport rectangle, read live on every reposition (a collapsed `Range`'s `getBoundingClientRect()` in a `contenteditable`). It may return `null`, and then the menu anchors to `element`'s box.

The host still owns the trigger: it works out the `query` from its own text, opens the menu, and replaces the typed text when `onSelect` fires. `CommandMenu` does not read a `contenteditable`'s text. The menu reads `getCaretRect` again on every input, click, key release and selection change from `element`; hand it a new caret source object to make it read at once.

```svelte
<script lang="ts">
  import { CommandItem, CommandMenu } from '@lostgradient/cinder';

  let host: HTMLDivElement | null = $state(null);
  let open = $state(false);
  let query = $state('');

  const anchor = $derived(
    host
      ? {
          element: host,
          getCaretRect: () => window.getSelection()?.getRangeAt(0).getBoundingClientRect() ?? null,
        }
      : null,
  );
</script>

<div bind:this={host} contenteditable="true" role="textbox" aria-label="Notes"></div>

<CommandMenu bind:open bind:query {anchor}>
  {#snippet items()}
    <CommandItem value="summary" selectionMode="parent">Summary</CommandItem>
  {/snippet}
</CommandMenu>
```

Arrow Up, Arrow Down, Home, End, Enter and Escape behave as they do for a text field, and keys pressed during IME composition do nothing. Tab selects the active option, exactly as Enter does: it is default-prevented and does not propagate past the host element (a text field anchor leaves Tab alone unless ghost text is visible). Shift+Tab and Tab with no active option are left to the host. Inline ghost-text completion stays a text field feature: `onComplete` and `caretIndex` together with a caret source are type errors. See `command-menu.a11y.md` for the keyboard model and `examples/slash-in-contenteditable.example.svelte` for a complete host.

## Guidance

### Use When

- Showing a contextual command list at the caret while a user types in a textarea or input.
- Showing the same list at the caret of a contenteditable editor, through a caret source the host supplies.
- Building slash-command insertion flows where the host owns text replacement.

### Avoid When

- Exposing a global app launcher — use command-palette instead.
- Selecting from a static form option list — use combobox instead.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caretIndex` | `number` | no | — | Caret offset within the anchor value. Optional — when omitted, it's derived from the anchor's live `selectionEnd`. Consumers that already track trigger-relative caret state (e.g. from `detectTrigger`) may keep passing it explicitly; the derivation exists for hosts that don't need anything more precise than "where the caret currently is." |
| `class` | `string` | no | — | Class merged with `.cinder-command-menu`. |
| `label` | `string` | no | — | Accessible listbox label. Default `'Commands'`. |
| `listboxId` | `string` | no | — | Stable listbox id. Defaults to a generated component id. |
| `offset` | `number` | no | — | Distance in px between the caret and menu. Default `6`. |
| `open` | `boolean` | no | — | Open state. Bindable. Default `false`. |
| `placement` | `"top"` \| `"bottom"` \| `"left"` \| `"right"` \| `"top-start"` \| `"top-end"` \| `"bottom-start"` \| `"bottom-end"` \| `"right-start"` \| `"right-end"` \| `"left-start"` \| `"left-end"` | no | — | Caret-relative placement. Default `'bottom-start'`. |
| `query` | `string` | no | — | Query text after the trigger character. Bindable. Default `''`. |
| `anchor` | `(opaque)` | yes | — | The caret-position anchor: a text field, or a caret source (`{ element, getCaretRect }`) for a `contenteditable` or any host that measures its own caret. `caretIndex` and `onComplete` are for text fields only. Not expressible in JSON Schema; see the component types for the signature. |
| `empty` | `(opaque)` | no | — | Optional empty state rendered after item registration settles. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | Render command items for the current query. Not expressible in JSON Schema; see the component types for the signature. |
| `onComplete` | `(opaque)` | no | — | Invoked when the user accepts inline ghost-text completion. Passing this prop is what enables the feature — omit it and no ghost text ever renders. See `command-menu.a11y.md` for the full keyboard model. Not expressible in JSON Schema; see the component types for the signature. |
| `onDismiss` | `(opaque)` | no | — | Invoked when Escape or outside pointerdown dismisses the menu. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Called with the new state when the menu closes itself. Not called when the parent sets `open`. Not expressible in JSON Schema; see the component types for the signature. |
| `onSelect` | `(opaque)` | no | — | Invoked when an enabled command is activated. Not expressible in JSON Schema; see the component types for the signature. |
| `onStateChange` | `(opaque)` | no | — | One-way state output for host-owned field ARIA. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
