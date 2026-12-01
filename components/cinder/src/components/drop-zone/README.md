# DropZone

<!-- generated:a11y-record:required -->

`DropZone` takes files dropped anywhere in the window. While a file is dragged over the page it shows an overlay with a label, and with `paste` set it also takes files pasted from the clipboard. It hands over `File` objects only: upload progress and transport stay in the page.

## Usage

```svelte
<script lang="ts">
  import { DropZone } from '@lostgradient/cinder';

  let names = $state<string[]>([]);

  function addFiles(files: File[]) {
    names = [...names, ...files.map((file) => file.name)];
  }
</script>

<DropZone accept="image/*" paste label="Drop images to attach" onFiles={addFiles} />

<ul>
  {#each names as name (name)}
    <li>{name}</li>
  {/each}
</ul>
```

`onFiles` receives only the files `accept` allows, using the same filter as `FileUpload`: extensions, media types and `type/*` patterns. It is not called when none of the files are allowed, and a drop the filter rejects is still cancelled, so the browser does not open the file in place of the page.

Only a drag that carries files shows the overlay. Dragging text or a link over the window leaves it hidden. The overlay never takes the pointer, so a drop lands on whatever is beneath it. When a nested drop target such as a `FileUpload` takes the drop first, `DropZone` leaves it to that target.

With `paste` set, a paste that carries files calls `onFiles`. A paste while focus is in an `input`, a `textarea` or an editable element is left to that field, so typing and pasting text work as usual.

The window listeners attach when the component mounts and detach when it is destroyed. Dragging is a pointer gesture, so keep a `FileUpload` or a file `input` on the page for keyboard users.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `accept` | `string` | no | — | Native `accept` filter, as on `FileUpload`: extensions, media types and `type/*` patterns. Any file is taken when omitted. |
| `class` | `string` | no | — | Custom class merged with `.cinder-drop-zone`. |
| `label` | `string` | no | `"Drop files to upload"` | Words the overlay shows while a file is dragged over the window. |
| `paste` | `boolean` | no | `false` | Also takes files pasted from the clipboard, unless focus is in an `input`, a `textarea` or an editable element. |
| `onFiles` | `(opaque)` | yes | — | Called with the files a drop, or a paste when `paste` is set, delivered and `accept` allows. It is not called when none of them are allowed. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
