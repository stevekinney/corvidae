# MarkdownField

`MarkdownField` is a labelled form control for Markdown source. It has a Write mode (a textarea with a toolbar for bold, italic, link and bulleted list) and a Preview mode that renders the value through Cinder's `Markdown` component.

```svelte
<MarkdownField id="notes" bind:value={notes} label="Notes" />
```

## Usage

```svelte
<script lang="ts">
  import { MarkdownField } from '@lostgradient/cinder';
  let notes = $state('Write **notes** here.');
</script>

<MarkdownField id="notes" bind:value={notes} label="Notes" description="Markdown is supported." />
```

`value` is the Markdown source and is bindable. `mode` (`"write"` or `"preview"`) is bindable too, so a parent can open the editor in Preview or react to the switch. Inside a `FormField` the editor reads its label, description, error, `required` and `disabled` state from the field, the same way `Textarea` does.

The textarea stays in the document while Preview shows, hidden, so its value still submits with a native form. Extra attributes such as `name`, `placeholder` and `maxlength` pass through to the textarea.

The toolbar wraps the selection in `**` for bold and `_` for italic, turns it into `[text](https://)` for a link, and toggles a `- ` prefix on each selected line for a list. Pressing a command again on text it already wrapped removes the markers.

Preview uses `Markdown` with its defaults, so it renders synchronously and keeps dollar signs literal.

## Relation to the editor package

`MarkdownField` is a lightweight form field with Write and Preview modes: a textarea, a small formatting toolbar and a rendered preview, with no dependency beyond Cinder. For rich in-place editing, use `MarkdownEditor` from `@lostgradient/editor` (Milkdown, with WYSIWYG, source and preview modes). It depends on Cinder, so Cinder cannot import it, and it brings the Milkdown and ProseMirror runtime.
