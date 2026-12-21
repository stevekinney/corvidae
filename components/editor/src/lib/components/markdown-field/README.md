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
| `disabled` | `boolean` | no | — | Disables the field: the surface is read-only and the value is not submitted. |
| `error` | `string` | no | — | Validation error message; sets `aria-invalid="true"` and `aria-describedby`. |
| `id` | `string` | yes | — | Unique identifier — required for label association and ARIA wiring. |
| `label` | `string` | no | — | Visible label. It is also the accessible name of the editable surface. |
| `name` | `string` | no | — | Form field name. The Markdown submits with a native form under this name. |
| `optional` | `boolean` | no | — | Appends "Optional" to the visible label. Do not combine with `required`; required wins. |
| `placeholder` | `string` | no | — | Hint text shown while the field is empty. |
| `readonly` | `boolean` | no | — | Makes the surface read-only. The formatting toolbar is hidden with it. |
| `required` | `boolean` | no | — | Marks the field as required: `aria-required` on the surface and a required marker on the label. |
| `toolbarVisible` | `boolean` | no | — | Whether the formatting toolbar shows. Bindable. Defaults to `true`. |
| `value` | `string` | no | — | Bound Markdown source. Rich-text edits write Markdown here, and setting it renders it formatted. |
| `onValueChange` | `(opaque)` | no | — | Called with the Markdown after each rich-text edit settles. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Value and forms

`value` is the Markdown source and is bindable. Rich-text edits produce Markdown, and setting `value` renders it formatted; the editor normalises the Markdown it writes back (for example, it writes `_` for italics and `*` for bullet list items). A change reaches `value` shortly after the person stops typing.

Pass `name` and the Markdown submits with a native form under that name. The field renders no control for it: it adds the current Markdown to the form's data through the form's `formdata` event, which fires whenever the browser builds that data (a submit, or `new FormData(form)`). A form that submits inside the typing delay therefore still receives the live document. A `disabled` field does not submit.

Inside a `FormField` the field reads its label, description, error, `required` and `disabled` state from the surrounding field, the same way `Textarea` does. `required` marks the surface with `aria-required`; it does not run native constraint validation, because a rich-text surface is not a form control the browser validates.

## The formatting toolbar

The toolbar offers bold, italic, link and list commands, with keyboard shortcuts, and acts on the selection in the surface. A toggle button above the editor hides it ("Hide formatting") and shows it again ("Show formatting"); it exposes `aria-pressed`. `toolbarVisible` sets the initial state (`true` by default) and is bindable. A `readonly` or `disabled` field shows neither the toolbar nor the toggle.
