# VideoPlayer

Native video element with playback, volume, caption, full-screen and picture-in-picture controls.

The seek slider spans the player. Playback controls sit at the start of the row and settings at the end, wrapping on narrow screens. `tracks` supplies native WebVTT caption or subtitle tracks; the viewer can select one or turn them off. Full screen and picture in picture appear when supported. `markers` draw numbered buttons on the seek track, `chapters` list sections, and `currentTime` binds the position. `poster` takes precedence over `posterTime`, which shows a frame without changing the playback position. Arrow keys seek five seconds; Home and End go to the start and end.

## Usage

```svelte
<script lang="ts">
  import { VideoPlayer } from '@lostgradient/cinder';
</script>

<VideoPlayer
  src="https://example.com/media/intro.mp4"
  label="Product introduction"
  poster="https://example.com/media/intro.jpg"
/>
```

## Guidance

### Use When

- Playing a single video from an https, http, or blob URL with accessible controls.
- Showing a poster image until the viewer starts playback.

### Avoid When

- You need streaming protocols, caption authoring, or playlists — wire those separately.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `chapters` | { time: `number`; title: `string` }[] | no | — | Sections listed as buttons under the controls, each named by its start time and title. |
| `chaptersLabel` | `string` | no | `"Chapters"` | Accessible name of the chapter group. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-video-player`. |
| `currentTime` | `number` | no | `0` | Playback position in seconds; bindable. Writing it seeks, clamped to the length, and a value written before the length is known is applied once it is. |
| `label` | `string` | yes | — | Accessible name for the player. |
| `markers` | { badge: `string`; label: `string`; time: `number` }[] | no | — | Moments drawn as buttons on the seek track once the length is known. Each seeks to its `time`; close markers overlap, and the tab order reaches them in ascending `time`. |
| `playbackRates` | `number`[] | no | `[0.5,1,1.5,2]` | Rates the playback speed menu offers. |
| `poster` | `string` | no | — | Image shown before playback starts. |
| `posterTime` | `number` | no | — | Second of the video to show before playback starts, once its length is known, so the first frame is not blank. It moves only what is shown: `currentTime`, the seek track, and the first play still start from `currentTime`. Ignored when `poster` is set. A negative, `NaN` or infinite value is ignored too: the player does not seek. A value past the end of the video shows the last frame. |
| `src` | `string` | yes | — | Media source. Only `https:`, `http:`, and `blob:` URLs load; any other scheme renders the unavailable state. |
| `actions` | `(opaque)` | no | — | Content drawn last in the controls row, given the current position. Not expressible in JSON Schema; see the component types for the signature. |
| `tracks` | `(opaque)` | no | — | Native WebVTT caption and subtitle tracks. Only the first default is selected. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
