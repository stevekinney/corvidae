<script lang="ts" module>
  export type {
    VideoPlayerActionsContext,
    VideoPlayerChapter,
    VideoPlayerMarker,
    VideoPlayerProps,
    VideoPlayerTrack,
  } from './video-player.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    isPlayableMediaSource,
    MediaPlayerState,
  } from '../_internal/media-player-state.svelte.ts';
  import MediaControls from '../_internal/media-controls.svelte';
  import { formatMediaTime } from '../_internal/media-time.ts';
  import { Dropdown } from '@lostgradient/dropdown/components/dropdown/index.ts';
  import type { VideoPlayerProps } from './video-player.types.ts';
  import './video-player.css';

  const DEFAULT_PLAYBACK_RATES = [0.5, 1, 1.5, 2];
  const BACK_SECONDS = 5;

  let {
    src,
    label,
    poster,
    posterTime,
    markers,
    chapters,
    chaptersLabel = 'Chapters',
    playbackRates = DEFAULT_PLAYBACK_RATES,
    tracks = [],
    currentTime = $bindable(0),
    actions,
    class: customClassName,
    ...rest
  }: VideoPlayerProps = $props();

  const generatedId = $props.id();

  // The element reports its position through `onTimeChange`, which writes the bound prop; the
  // effect below seeks only when the prop differs from the element's own position, so a reported
  // position never seeks back.
  // A poster image wins over a poster frame: with both set the element is never moved to
  // `posterTime`. The player rests on the frame without writing `currentTime` or moving the seek
  // track, so the first play starts where `currentTime` says, not at `posterTime`.
  const player = new MediaPlayerState(
    () => src,
    (seconds) => {
      currentTime = seconds;
    },
    () => (poster ? undefined : posterTime),
  );

  // Only a new source resets: a parent that passes the same source again keeps the loaded length,
  // so the markers and a held position survive it.
  let resetSource: string | undefined;
  $effect(() => {
    if (src === resetSource) return;
    resetSource = src;
    player.reset();
  });

  // Declared after the reset so a source and a position given together seek the new source.
  $effect(() => {
    const requested = currentTime;
    untrack(() => {
      if (requested !== player.currentTime) player.seekTo(requested);
    });
  });

  const hasDuration = $derived(Number.isFinite(player.duration) && player.duration > 0);

  // Markers draw only once the length is known, and only those inside it, in ascending time so
  // the tab order runs along the track and a later marker paints over an earlier one it overlaps.
  const visibleMarkers = $derived(
    hasDuration && !player.unavailable && markers !== undefined
      ? markers
          .filter((marker) => Number.isFinite(marker.time) && marker.time >= 0)
          .filter((marker) => marker.time <= player.duration)
          .toSorted((first, second) => first.time - second.time)
      : [],
  );

  const markerPosition = (time: number): string => `${(time / player.duration) * 100}%`;

  // A media element throws on a negative rate, so the menu offers only positive, finite ones.
  const offeredRates = $derived(
    [...new Set(playbackRates)].filter((rate) => Number.isFinite(rate) && rate > 0),
  );

  let playbackRate = $state(1);
  const availableTracks = $derived(tracks.filter((track) => isPlayableMediaSource(track.src)));
  const defaultTrack = $derived(availableTracks.findIndex((track) => track.default));
  const trackIdentity = (track: (typeof availableTracks)[number]) =>
    JSON.stringify([track.src, track.kind, track.srclang, track.label]);
  let selection = $state<string | undefined>();
  const selectedTrack = $derived(
    selection === undefined
      ? defaultTrack
      : availableTracks.findIndex((track) => trackIdentity(track) === selection),
  );

  function selectTrack(index: number): void {
    selection = index < 0 ? '' : trackIdentity(availableTracks[index]!);
  }

  $effect(() => {
    const selected = selectedTrack;
    void availableTracks;
    const elements = player.element?.querySelectorAll('track');
    if (!elements) return;
    for (let i = 0; i < elements.length; i++) {
      const track = elements[i]?.track;
      if (track) track.mode = i === selected ? 'showing' : 'disabled';
    }
  });

  let pictureInPictureSupported = $state(false);
  let pictureInPicture = $state(false);
  $effect(() => {
    pictureInPictureSupported =
      document.pictureInPictureEnabled === true &&
      typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';
    const video = player.element;
    if (!(video instanceof HTMLVideoElement)) return;
    const sync = () => {
      pictureInPicture = document.pictureInPictureElement === video;
    };
    video.addEventListener('enterpictureinpicture', sync);
    video.addEventListener('leavepictureinpicture', sync);
    return () => {
      video.removeEventListener('enterpictureinpicture', sync);
      video.removeEventListener('leavepictureinpicture', sync);
    };
  });
  function togglePictureInPicture(): void {
    const video = player.element;
    if (!(video instanceof HTMLVideoElement)) return;
    if (document.pictureInPictureElement === video)
      void document.exitPictureInPicture().catch(() => {});
    else void video.requestPictureInPicture().catch(() => {});
  }

  const rateText = (rate: number): string => `${rate}x`;
  const speedLabel = $derived(
    `Playback speed, ${playbackRate === 1 ? 'normal' : `${playbackRate} times`}`,
  );

  function choosePlaybackRate(rate: number): void {
    playbackRate = rate;
    if (player.element === null) return;
    // A new source resets `playbackRate` to `defaultPlaybackRate`, so both carry the choice.
    player.element.defaultPlaybackRate = rate;
    player.element.playbackRate = rate;
  }

  function back(): void {
    player.seekTo(Math.max(0, player.currentTime - BACK_SECONDS));
  }

  // Full screen takes the whole player, controls included: the video has no native controls, so
  // full-screening the element alone would strand the viewer with no way to pause or leave.
  let root = $state<HTMLDivElement | null>(null);
  let fullscreenSupported = $state(false);
  let fullscreen = $state(false);

  $effect(() => {
    fullscreenSupported = document.fullscreenEnabled === true;
    const sync = () => {
      fullscreen = root !== null && document.fullscreenElement === root;
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  });

  function toggleFullscreen(): void {
    if (root === null) return;
    // Both calls reject when the browser refuses (no user activation, a policy); the
    // fullscreenchange event carries any change that did happen.
    if (document.fullscreenElement === root) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void root.requestFullscreen().catch(() => {});
    }
  }
</script>

{#snippet markerButtons()}
  <!-- Once the length is known every player draws its position as the playhead, markers or none,
       and the stylesheet hides the slider's own thumb, so one mark shows the position. -->
  {#if hasDuration && !player.unavailable}
    <div class="cinder-video-player__markers">
      {#each visibleMarkers as marker, index (index)}
        <button
          type="button"
          class="cinder-video-player__marker"
          aria-label={marker.label}
          style:--_cinder-video-player-marker-position={markerPosition(marker.time)}
          onclick={() => player.seekTo(marker.time)}
        >
          {marker.badge}
        </button>
      {/each}
      <!-- The position, drawn after the markers and above them, so it still shows over a marker
           at the current time. It takes no pointer, so a press at a marker's centre reaches the
           marker and a press elsewhere reaches the slider. -->
      <span
        class="cinder-video-player__playhead"
        aria-hidden="true"
        style:--_cinder-video-player-marker-position={`${(player.progress ?? 0) * 100}%`}
      ></span>
    </div>
  {/if}
{/snippet}

{#snippet speedMenu()}
  {#if !player.unavailable}
    <Dropdown id={`${generatedId}-speed`} placement="top-end" class="cinder-video-player__speed">
      <!-- A soft resting face, so the rate reads as a control and not as part of the time. -->
      <!-- The medium face is 32px, the height of the play button and the toggles beside it. -->
      <Dropdown.Trigger variant="soft" size="md" caretVisible={false} aria-label={speedLabel}>
        {rateText(playbackRate)}
      </Dropdown.Trigger>
      <Dropdown.Menu>
        <!-- A title for the menu, so the bottom sheet a phone opens says what the rates are. -->
        <Dropdown.Group ariaLabelledby={`${generatedId}-speed-title`}>
          <Dropdown.Label id={`${generatedId}-speed-title`}>Playback speed</Dropdown.Label>
          {#each offeredRates as rate (rate)}
            <Dropdown.Item
              itemRole="menuitemradio"
              checked={rate === playbackRate}
              onclick={() => choosePlaybackRate(rate)}
            >
              {rateText(rate)}
            </Dropdown.Item>
          {/each}
        </Dropdown.Group>
      </Dropdown.Menu>
    </Dropdown>
    <label class="cinder-video-player__volume"
      >Volume
      <input
        type="range"
        aria-label="Volume"
        min="0"
        max="1"
        step="0.01"
        value={player.volume}
        oninput={(event) => {
          if (player.element) player.element.volume = event.currentTarget.valueAsNumber;
        }}
      />
    </label>
    {#if availableTracks.length > 0}
      <label class="cinder-video-player__captions"
        >Captions
        <select
          value={selectedTrack}
          onchange={(event) => selectTrack(Number(event.currentTarget.value))}
        >
          <option value={-1}>Off</option>
          {#each availableTracks as track, index (index)}
            <option value={index}>{track.label}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if pictureInPictureSupported}
      <button
        type="button"
        class="cinder-media-controls__action"
        aria-label="Picture in picture"
        aria-pressed={pictureInPicture}
        onclick={togglePictureInPicture}>PiP</button
      >
    {/if}
  {/if}
{/snippet}

{#snippet trailingActions()}
  {#if actions}{@render actions({ currentTime: player.currentTime })}{/if}
{/snippet}

<div
  {...rest}
  bind:this={root}
  role="group"
  aria-label={label}
  class={classNames('cinder-video-player', customClassName)}
  data-cinder-unavailable={player.unavailable ? '' : undefined}
>
  <video
    bind:this={player.element}
    class="cinder-video-player__media"
    src={player.playable ? src : undefined}
    {poster}
    preload="metadata"
    playsinline
    aria-label={label}
    {...player.handlers}
  >
    {#each availableTracks as track, index (index)}
      <track
        src={track.src}
        kind={track.kind}
        srclang={track.srclang}
        label={track.label}
        default={index === defaultTrack}
      />
    {/each}
  </video>
  {#if player.unavailable}
    <!-- A source that cannot play leaves the element with no picture, so the same-sized frame says
         so in words, with the player's label, instead of an empty grey box and a small word under
         it. The element stays in the document (hidden by the stylesheet) so its error state and
         accessible name are unchanged. -->
    <p class="cinder-video-player__unavailable">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="cinder-video-player__unavailable-icon"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      </svg>
      <span>{label} isn’t available right now.</span>
    </p>
  {/if}
  <MediaControls
    class="cinder-video-player__controls"
    seekAbove
    playing={player.playing}
    replay={player.ended}
    loading={player.waiting}
    unavailable={player.unavailable}
    progress={player.progress}
    progressLabel="{label} position"
    onPlay={player.play}
    onPause={player.pause}
    onReplay={player.replay}
    onSeek={player.seek}
    onBack={back}
    elapsed={player.currentTime}
    duration={player.duration}
    muted={player.muted}
    onToggleMute={player.toggleMute}
    {fullscreen}
    onToggleFullscreen={fullscreenSupported ? toggleFullscreen : undefined}
    seekOverlay={markerButtons}
    secondary={speedMenu}
    trailing={actions && !player.unavailable ? trailingActions : undefined}
  />
  {#if chapters !== undefined && chapters.length > 0 && !player.unavailable}
    <div class="cinder-video-player__chapters" role="group" aria-label={chaptersLabel}>
      {#each chapters as chapter, index (index)}
        <button
          type="button"
          class="cinder-video-player__chapter"
          onclick={() => player.seekTo(chapter.time)}
        >
          <span class="cinder-video-player__chapter-time">{formatMediaTime(chapter.time)}</span>
          {' '}
          <span class="cinder-video-player__chapter-title">{chapter.title}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>
