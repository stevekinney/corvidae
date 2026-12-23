<script lang="ts" module>
  export type { AudioPlayerProps } from './audio-player.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { MediaPlayerState } from '../_internal/media-player-state.svelte.ts';
  import MediaControls from '../_internal/media-controls.svelte';
  import type { AudioPlayerProps } from './audio-player.types.ts';
  import './audio-player.css';

  let { src, label, class: customClassName, ...rest }: AudioPlayerProps = $props();

  const player = new MediaPlayerState(() => src);

  $effect(() => {
    void src;
    player.reset();
  });
</script>

<div
  {...rest}
  role="group"
  aria-label={label}
  class={classNames('cinder-audio-player', customClassName)}
  data-cinder-unavailable={player.unavailable ? '' : undefined}
>
  <audio
    bind:this={player.element}
    class="cinder-audio-player__media"
    src={player.playable ? src : undefined}
    preload="metadata"
    aria-label={label}
    {...player.handlers}
  ></audio>
  <MediaControls
    class="cinder-audio-player__controls"
    layout="expanded"
    playing={player.playing}
    replay={player.ended}
    loading={player.waiting}
    unavailable={player.unavailable}
    progress={player.unavailable ? 0 : (player.progress ?? 0)}
    progressLabel="{label} position"
    onPlay={player.play}
    onPause={player.pause}
    onReplay={player.replay}
    onSeek={player.seek}
    elapsed={player.currentTime}
    duration={player.duration}
  />
  {#if player.unavailable}
    <!-- The control says only "Unavailable"; this line names the player in words a listener can use,
         not advice for the developer who wired the source. -->
    <p class="cinder-audio-player__unavailable" role="status">
      {label} isn’t available right now.
    </p>
  {/if}
</div>
