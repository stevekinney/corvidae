# MarkdownField

`MarkdownField` is a labelled form control that edits formatted text in place and keeps its value as Markdown. Bold, italic, links, bulleted lists and headings show formatted as they are typed; the Markdown syntax is never drawn. It wraps [`MarkdownEditor`](../markdown-editor/README.md), so it reuses that component's Milkdown and ProseMirror engine rather than adding a second editor.

## Usage

```svelte
<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';
  let notes = $state('Write **notes** here.');
</script>

<MarkdownField id="notes" bind:value={notes} label="Notes" description="Markdown is supported." />
```

## Dependencies

Add `@lostgradient/editor` as a dependency. The Editor package owns the Milkdown, ProseMirror and Cinder dependencies. `MarkdownField` lives here, not in `@lostgradient/cinder`, because it needs the editor engine and the Editor package already depends on Cinder.

## Guidance

### Use When

- Collecting long-form prose that is stored as Markdown, such as a description, a note or an instruction, and the person should see it formatted as they write.
- Placing a rich-text editor inside a form, where it needs a label, a description, an error and a submitted value.

### Avoid When

- Collecting plain multi-line text with no formatting: use `Textarea`.
- Editing a document that needs raw Markdown or preview modes, comments or template placeholders: use `MarkdownEditor`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-describedby` | `string` \| `null` | no | — | Id list of elements that describe the field, added after the description and error. |
| `class` | `string` | no | — | Extra class names merged with `.cinder-markdown-field`. |
| `description` | `string` | no | — | Helper text displayed below the editor; wired via `aria-describedby`. |
| `disabled` | `boolean` | no | — | Disables the field: the surface is read-only, nothing is submitted and nothing is required. |
| `error` | `string` | no | — | Validation error message; sets `aria-invalid="true"` and `aria-describedby`. |
| `form` | `string` | no | — | Id of the form the value submits with, when the field is not inside it. |
| `id` | `string` | yes | — | Unique identifier — required for label association and ARIA wiring. |
| `label` | `string` | no | — | Visible label. It is also the accessible name of the editable surface. |
| `name` | `string` | no | — | Form field name. The Markdown submits with a native form under this name. |
| `optional` | `boolean` | no | — | Appends "Optional" to the visible label. Do not combine with `required`; required wins. |
| `placeholder` | `string` | no | — | Hint text shown while the field is empty. There is none unless it is given. |
| `readonly` | `boolean` | no | — | Makes the surface read-only. The formatting toolbar is hidden with it. |
| `required` | `boolean` | no | — | Marks the field as required: an empty field blocks its form's submission, as a `textarea` does. |
| `rows` | `number` | no | — | Least height of the editable surface, in lines of its text. It grows with its content. Defaults to `4`. |
| `suppressRemoteImages` | `boolean` | no | — | Hold back the images the Markdown renderer's `suppressRemoteImages` holds back, so none is requested. In place of each, the field shows a note: "Remote image blocked" and the image's alternative text. The value keeps the image. Defaults to `false`. |
| `toolbarButtons` | (`"undo"` \| `"redo"` \| `"block-type"` \| `"bold"` \| `"italic"` \| `"code"` \| `"strikethrough"` \| `"link"` \| `"bullet-list"` \| `"ordered-list"` \| `"blockquote"`)[] | no | — | The formatting buttons to show, in order. All of them stay in view, wrapping in a narrow field. An empty list draws no toolbar. Keyboard shortcuts work whether or not their button shows. Defaults to the whole toolbar. |
| `toolbarLabel` | `string` | no | — | The toolbar's accessible name. Defaults to `"Formatting toolbar"`. |
| `toolbarVisible` | `boolean` | no | — | Whether the formatting toolbar shows. Bindable. Defaults to `true`. |
| `value` | `string` | no | — | Bound Markdown source. Rich-text edits write Markdown here, and setting it renders it formatted. |
| `onBeforeKeyDown` | `(opaque)` | no | — | Offered every key in the surface first. Return `true` to take the key: the editor then ignores it and prevents its default action. Propagation is not stopped. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Called with the Markdown after each rich-text edit settles. Not expressible in JSON Schema; see the component types for the signature. |
| `toolbarButtonLabels` | `(opaque)` | no | — | Names that replace the buttons' own, for each one's accessible name and tooltip. A name for `block-type` replaces the words "Block type", and the current value still follows. A button given no name keeps its own. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Value and forms

`value` is the Markdown source and is bindable. Rich-text edits produce Markdown, and setting `value` renders it formatted. A `value` the person has not edited is left exactly as it was given. Once they edit, the editor writes Markdown in its own spelling (for example `*` for new italics and bullet list items), and the change reaches `value` shortly after they stop typing.

Pass `name` and the Markdown submits with a native form under that name, through a hidden input, so it behaves as a `textarea` does:

- A form saved without touching the field submits `value` byte for byte.
- An edit is in the form's data as soon as it is made, before `value` and `onValueChange` report it.
- The `form` attribute ties the field to a form it is not inside.
- A `disabled` field, or one in a disabled `fieldset`, is omitted and its surface cannot be edited. A `readonly` field submits.
- Another control with the same `name` keeps its own entry.
- Before the field hydrates, the server's markup submits the rendered `value`.
- A form reset returns the value and the surface to the value the field mounted with.

On a page that is never hydrated there is no editing surface, because the editor exists only once a script draws it, and a form submits the `value` the field was given. Use `Textarea` on such a page.

A `required` field that is empty blocks its form: `checkValidity()` returns `false`, a submit does not go through, a message appears under the editor and focus moves to the editing surface. Empty means the submitted value is the empty string, which is what an untouched `''` or a surface with nothing in it gives; as with a `textarea`, a `value` of whitespace only is not empty. A `disabled` or `readonly` field does not block, and `novalidate` and `formnovalidate` skip the check. A reset clears the message.

Inside a `FormField` the field reads its label, description, error, `required` and `disabled` state from the surrounding field, the same way `Textarea` does. Clicking the label focuses the surface.

### Empty lines

An edited value writes no empty paragraph, never as a `<br />` line, and starts and ends with no newline: two paragraphs with an empty line between them read `one\n\ntwo`. A list item or quote with nothing in it is left out. A list item with no words of its own but a list under it keeps its bare marker, and the nested list stays under it (`* * nested`). This changes only what is written: the empty lines stay in the surface, with the caret and undo as before. A `<br />` typed as characters, or inside a block of code, is kept. A stored `<br />` on a line of its own loads as an empty line, so the next edit leaves it out.

## Focus

`focus` on the instance focuses the surface: with the caret where it was, or before the first character for `'start'` and after the last for `'end'`. It can be called as soon as the field is mounted. The focus and the caret then come once the editor has loaded, unless focus has moved to another element, or the person has pressed elsewhere, by then.

```svelte
<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';
  import { onMount } from 'svelte';

  let notes = $state('Ring the plumber');
  let field: ReturnType<typeof MarkdownField>;

  onMount(() => field.focus('end'));
</script>

<MarkdownField bind:this={field} id="notes" label="Notes" bind:value={notes} />
```

A new `value` that arrives before the editor has loaded counts: `'end'` is its end. One set later replaces the text, and the caret goes to its end. A `disabled` or `readonly` field takes no focus. Focusing the `role="textbox"` element yourself starts at the start of the text.

## Keys

One Escape in the surface closes a `Modal` or another dialog around the field. While a link panel, the "More formatting" panel or the "Block type" menu is open, that press closes only it. A visible tooltip, such as a toolbar button's, takes the first Escape itself, so what is behind it closes on the next. A `Modal` with `dismissOnEscape={false}` stays open.

`onBeforeKeyDown` is offered every key in the surface first. Return `true` to take the key, and the editor ignores it and prevents its default action. A form submits from the field with Control or Command and Enter, and clears it once sent, like this:

```svelte
<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';

  let form: HTMLFormElement;
  let sent = $state<string[]>([]);

  function send(event: SubmitEvent) {
    event.preventDefault();
    sent.push(String(new FormData(form).get('capture')));
    form.reset();
  }
</script>

<form bind:this={form} onsubmit={send}>
  <MarkdownField
    id="capture"
    name="capture"
    label="Capture"
    onBeforeKeyDown={(event) => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return false;
      form.requestSubmit();
      return true;
    }}
  />
</form>
```

Clear the field with `form.reset()`, which returns it to the value it mounted with, not by setting `value` to `''`. Right after an edit with no pause, or with only empty blocks on the page (`- ` typed, a few blank lines), `value` already is `''`, so setting it changes nothing.

## Size and frame

The field draws the frame other Cinder text fields draw: the control edge, one focus ring, the invalid edge and ring for `error` or a refused empty field, a dashed edge when disabled, and a recessed fill with a dashed edge when read-only. Its text is at least 16px on a touch screen.

`rows` is the least height of the editable surface, in lines of its text (`4` by default, as `Textarea`). The surface grows with its content. No placeholder shows unless `placeholder` is given.

`--cinder-form-field-label-font-weight`, on the field or an ancestor, sets the weight of the label (medium by default). Bold text and headings a person writes stay semibold. The heading of the link panel is semibold too; `--cinder-markdown-editor-link-panel-title-font-weight`, on the field or an ancestor, sets its weight.

## The formatting toolbar

The toolbar offers bold, italic, link and list commands, with keyboard shortcuts, and acts on the selection in the surface. In a narrow field the commands that do not fit move behind "More formatting". A toggle button on the label's row hides the toolbar ("Hide formatting") and shows it again ("Show formatting"); it exposes `aria-pressed`. Inside a `FormField`, or with no `label`, the toggle sits on its own row above the editor. On the label's row it adds no height, except with a coarse pointer: the row is taller there to hold a 44px touch target. `toolbarVisible` sets the initial state (`true` by default) and is bindable. A `readonly` or `disabled` field shows neither the toolbar nor the toggle.

### Choosing the buttons

`toolbarButtons` names the buttons to show, in the order given, and `toolbarLabel` names the toolbar for assistive technology (`Formatting toolbar` by default).

```svelte
<MarkdownField
  id="capture"
  label="Capture"
  toolbarButtons={['bold', 'italic', 'link', 'bullet-list']}
  toolbarLabel="Formatting"
/>
```

The names are `undo`, `redo`, `block-type`, `bold`, `italic`, `code`, `strikethrough`, `link`, `bullet-list`, `ordered-list` and `blockquote`. A list you give stays in view: in a narrow field it wraps onto a second line instead of moving buttons behind "More formatting". An empty list draws no toolbar and no "Hide formatting" toggle. A repeated name shows once, and a name no button has is skipped with a development warning.

The list limits what is drawn, not what can be typed. Keyboard shortcuts such as Command or Control with B, Markdown typed or pasted into the surface, and undo and redo keep working when their buttons are left out.

### Naming the buttons

`toolbarButtonLabels` replaces the names of the buttons it lists, by the names above, both as their accessible names and in their tooltips, in the toolbar and in the "More formatting" panel. A name for `block-type` replaces the words "Block type", and the current value still follows. The link panel keeps its own heading, and a button given no name keeps its own.

```svelte
<MarkdownField
  id="capture"
  label="Capture"
  toolbarButtonLabels={{ 'bullet-list': 'Bulleted list', 'block-type': 'Style' }}
/>
```

## Remote images

A remote image is fetched from its own site as soon as it is drawn, which tells that site who is reading. `suppressRemoteImages` stops the field from requesting any: typed, pasted, dropped or already in `value`. It follows the Markdown renderer's [`suppressRemoteImages`](https://www.npmjs.com/package/@lostgradient/markdown) option, so an HTTP, HTTPS or protocol-relative image is held back, and a relative or `data:` image still shows. In its place the field shows its own note, "Remote image blocked", followed by the image's alternative text when it has any. Only the display changes: `value` keeps the image as written.

```svelte
<MarkdownField id="capture" label="Capture" suppressRemoteImages />
```
