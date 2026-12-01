# VideoThumbnail

Muted, control-free video that stands in for an image: it shows a chosen frame and can play a preview while the pointer or focus is on it.

`VideoThumbnail` is the video counterpart of `Image`. `src`, `label`, `ratio`, and `fit` mean what `src`, `alt`, `ratio`, and `fit` mean on `Image`; `label=""` marks the thumbnail decorative, as `alt=""` does. The element is always muted, plays inline, shows no controls, and loads only its metadata until a preview plays.

`poster` shows an image until playback starts. Without one, `posterTime` shows a frame of the video itself: the thumbnail moves to that second once the length is known, and no `#t=` fragment is added to the source, so the URL stays the one the page gave. With both set, `poster` wins and nothing seeks.

## Usage

```svelte
<script lang="ts">
  import { VideoThumbnail } from '@lostgradient/cinder';
</script>

<VideoThumbnail
  src="https://example.com/media/intro.mp4"
  label="Product introduction"
  posterTime={1}
  ratio="16 / 9"
/>
```

## Preview on hover

`previewOnHover` plays the video when the pointer enters or focus lands in the preview host and pauses it, back on `posterTime` (the start when it is unset), when the pointer leaves or focus leaves the host. Focus moving between controls inside the host keeps the preview playing. Under `prefers-reduced-motion: reduce`, or Cinder's reduced-motion setting, the preview never plays. The host is the closest `GridListItem`, because that item's stretched link takes the pointer over the thumbnail; outside one the thumbnail is its own host.

```svelte
<GridList.Item href="/recordings/intro">
  {#snippet image()}
    <VideoThumbnail
      src="https://example.com/media/intro.mp4"
      label=""
      posterTime={1}
      ratio="16 / 9"
      previewOnHover
    />
  {/snippet}
  {#snippet title()}
    Product introduction
  {/snippet}
</GridList.Item>
```

## Guidance

### Use When

- Showing a video's frame in a card or gallery where an image would sit.
- Previewing a video on hover or focus without controls, inside a GridListItem.

### Avoid When

- The viewer needs to play, pause, or seek — use VideoPlayer instead.
- The thumbnail is a still picture — use Image instead.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-video-thumbnail`. |
| `fit` | `"contain"` \| `"cover"` \| `"fill"` \| `"none"` \| `"scale-down"` | no | — | How the video fills its box, mapped onto CSS `object-fit`. Omitted, the video covers the box (`cover`). |
| `label` | `string` | yes | — | Accessible name of the video, the counterpart of `Image`'s `alt`. Pass `label=""` for a decorative thumbnail whose card already names the video. |
| `poster` | `string` | no | — | Image shown until playback starts. With it set, `posterTime` does not seek. |
| `posterTime` | `number` | no | — | Second of the video to show, once its length is known, when no `poster` is set; also where a preview rests when hover or focus ends. Defaults to the start for the resting position. A negative, `NaN` or infinite value is ignored: the thumbnail does not seek and a preview rests on the start. A value past the end of the video shows the last frame. |
| `previewOnHover` | `boolean` | no | — | Play the video while the pointer or focus is on the preview host, and pause it, back on `posterTime`, when the pointer or focus leaves it. The host is the closest `GridListItem` (the whole card, since its stretched link takes the pointer over the thumbnail), or the thumbnail itself when there is none. Nothing plays under `prefers-reduced-motion: reduce`. |
| `ratio` | `string` | no | — | CSS aspect-ratio applied to the wrapper (e.g. `'16 / 9'`) so layout is stable while the video loads. |
| `src` | `string` | yes | — | Media source. Only `https:`, `http:`, and `blob:` URLs load; any other scheme renders an empty frame. No `#t=` fragment is added: use `posterTime` to choose the frame. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
