# DropZone

<!-- generated:a11y-record:required -->

`DropZone` takes files dropped anywhere in the window. While a file is dragged over the page it shows an overlay with a label, and with `paste` set it also takes files pasted from the clipboard. It hands over `File` objects only: upload progress and transport stay in the page.

## Usage

```svelte
<script lang="ts">
  import { DropZone } from '@lostgradient/cinder';

  let names = $state<string[]>([]);
  let problems = $state<string[]>([]);

  function addFiles(files: File[]) {
    names = [...names, ...files.map((file) => file.name)];
  }
</script>

<DropZone
  accept="image/*"
  paste
  label="Drop images to attach"
  onFilesAccepted={addFiles}
  onReject={(rejected) => (problems = rejected.map((entry) => entry.message))}
/>

{#each problems as problem (problem)}
  <p role="alert">{problem}</p>
{/each}

<ul>
  {#each names as name (name)}
    <li>{name}</li>
  {/each}
</ul>
```

`onFilesAccepted` receives only the files `accept` allows, using the same filter as `FileUpload`: extensions, media types and `type/*` patterns. It is not called when none of the files are allowed, and a drop the filter rejects is still cancelled, so the browser does not open the file in place of the page.

Only a drag that carries files shows the overlay. Dragging text or a link over the window leaves it hidden. The overlay never takes the pointer, so a drop lands on whatever is beneath it. When a nested drop target such as a `FileUpload` takes the drop first, `DropZone` leaves it to that target.

`onReject` receives the files `accept` refuses, from a drop or a paste, as the same `RejectedFile` records `FileUpload` reports, each with the `wrong-type` reason and a message that names the file. Say what happened in the page's own words. It is not called when every file is allowed, and `onFilesAccepted` is not called when every file is refused.

Set `foldersAllowed` to take dropped folders. Every file inside is delivered, at any depth, and `onFilesWithPaths` receives each with its `path`, such as `skill/docs/a.md`. The zone carries `aria-busy="true"` while it reads; a new drop, `disabled` or removing the zone abandons the read. A file or folder the browser cannot read is refused as `unreadable`. Without `foldersAllowed`, a dropped folder is refused as `folder`; without `onReject` too, only a development warning says so.

The label defaults to "Drop files to add them", which suits any intake: set `label` to name what the page does with them.

Set `disabled` to turn the zone off, for instance while a modal dialog is open. A disabled zone attaches no listeners: no overlay appears, nothing is delivered or rejected, and the browser keeps its own behavior for a file dropped on the page. Turning it off mid-drag closes the overlay.

With `paste` set, a paste that carries files calls `onFilesAccepted`. A paste while focus is in an `input`, a `textarea` or an editable element is left to that field, so typing and pasting text work as usual.

The window listeners attach when the component mounts and detach when it is destroyed. Dragging is a pointer gesture, so keep a `FileUpload` or a file `input` on the page for keyboard users.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `accept` | `string` | no | — | Native `accept` filter, as on `FileUpload`: extensions, media types and `type/*` patterns. Any file is taken when omitted. |
| `class` | `string` | no | — | Custom class merged with `.cinder-drop-zone`. |
| `disabled` | `boolean` | no | `false` | Turns the zone off: it attaches no listeners, so no overlay appears and nothing is delivered or rejected. Set it while a modal dialog is open. |
| `foldersAllowed` | `boolean` | no | `false` | Takes dropped folders: every file inside one is delivered, and the zone carries `aria-busy="true"` while it reads. A folder dropped when this is off is refused with the `folder` reason. |
| `label` | `string` | no | `"Drop files to add them"` | Words the overlay shows while a file is dragged over the window. |
| `paste` | `boolean` | no | `false` | Also takes files pasted from the clipboard, unless focus is in an `input`, a `textarea` or an editable element. |
| `onFilesAccepted` | `(opaque)` | yes | — | Called with the files a drop, or a paste when `paste` is set, delivered and `accept` allows. It is not called when none of them are allowed. A drop zone is a pointer shortcut: dragging a file needs a pointer, and the window has no control a keyboard can reach. Pair it with a control that picks files by keyboard, such as `FileUpload`, or set `paste` so a keyboard user can paste a file. Not expressible in JSON Schema; see the component types for the signature. |
| `onFilesWithPaths` | `(opaque)` | no | — | Called with the same files as `onFilesAccepted`, each with its `path`: the path from a dropped folder, such as `skill/run.ts`, or the file's name. Not expressible in JSON Schema; see the component types for the signature. |
| `onReject` | `(opaque)` | no | — | Called with what is refused. Without `accept` that is only a dropped folder when `foldersAllowed` is off, or a file the browser could not read. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
