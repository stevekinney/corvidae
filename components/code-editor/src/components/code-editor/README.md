# CodeEditor

<!-- generated:a11y-record:required -->

Edit source text in a highlighted CodeMirror 6 editor over a native textarea. The textarea is the form control for the component's whole life: it posts the value before the editor loads, after it loads, and if it never does.

The editor runtime and each language are separate chunks, loaded through a dynamic `import()` when a `CodeEditor` mounts. A page downloads only the language it asks for.

## Usage

```svelte
<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let value = $state('export const answer = 42;\n');
</script>

<CodeEditor id="source" name="source" label="Source" language="typescript" bind:value />
```

`language` is one of `javascript`, `typescript`, `markdown`, `yaml`, `json` or `text` (the default).

## Tab

Tab moves focus out of the editor by default. With `tabIndents`, Tab indents and Shift+Tab outdents; press Escape, then Tab or Shift+Tab, to move focus out. The textarea that serves before the editor loads never captures Tab.

```svelte
<CodeEditor id="script" label="Script" language="javascript" tabIndents />
```

## Outside changes

Setting `value` from outside replaces only the text that differs, keeps the cursor where it is when the change is after it, and stays out of the undo history, so undo still reverts what the person typed. `onValueChange` reports the person's edits only.

## Diagnostics

`diagnostics` marks lines, each `{ line, message, severity }` with a one-based line and a severity of `error` or `warning`. An error marks the field invalid. A line past the end is ignored.

```svelte
<CodeEditor
  id="workflow"
  label="Workflow"
  language="yaml"
  value={'agent: release-helper\n'}
  diagnostics={[{ line: 1, message: 'No agent with that ID.', severity: 'error' }]}
/>
```

## Moving to a line

Bind the component with `bind:this` and call `focusLine(n)` to move the cursor to a one-based line, scroll it into view and focus the editor. It works before the editor loads, in the textarea. `focus()` focuses whichever is showing.

## Before and after it loads

On the server and until the editor arrives, the field is a textarea named by `name`. An edit typed there is kept when Cinder hydrates and when the editor mounts. A form reset restores the value the field first had. Read-only fields post; disabled fields do not.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Extra class names merged onto the field wrapper. |
| `description` | `string` | no | — | Supporting text announced with the editor. |
| `disabled` | `boolean` | no | — | Disables the editor. A disabled field is not posted with its form. |
| `id` | `string` | yes | — | Unique identifier used for the label and description relationships. |
| `label` | `string` | yes | — | Visible label for the editor. |
| `language` | `"javascript"` \| `"typescript"` \| `"markdown"` \| `"yaml"` \| `"json"` \| `"text"` | no | `"text"` | The language to highlight. Only the chosen language is downloaded. Defaults to `'text'`. |
| `readonly` | `boolean` | no | — | Refuses edits. A read-only field stays focusable and selectable and posts with its form. |
| `required` | `boolean` | no | — | Marks the field as required, so an empty one blocks form submission. |
| `rows` | `number` | no | `8` | The most lines the editor shows before it scrolls. It grows with its content from a three-line minimum up to this height. Defaults to 8. |
| `tabIndents` | `boolean` | no | `false` | Whether Tab indents instead of moving focus. When on, press Escape and then Tab to move focus out of the editor. Defaults to false. |
| `value` | `string` | no | — | The source text. Bind it with `bind:value`, or read edits from `onValueChange`. |
| `wrap` | `"soft"` \| `"hard"` \| `"off"` | no | — | How a line longer than the editor is shown. Left unset, it scrolls sideways and wraps below 640px. `'off'` always scrolls; `'soft'` and `'hard'` always wrap. |
| `diagnostics` | `(opaque)` | no | — | Problems to mark at specific lines, each shown with its message under the line. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Called with the new source whenever the person edits it, never for a change to `value`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
