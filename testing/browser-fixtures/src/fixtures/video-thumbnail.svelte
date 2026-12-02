<script lang="ts">
  import { onMount } from 'svelte';

  import { GridList, VideoThumbnail } from '@lostgradient/cinder';

  // No local test video exists in the fixtures, so the resting frame is a poster image: a still
  // that stands in for the frame a `posterTime` seek shows. The source is a silent 8 kHz mono PCM
  // blob: URL, so the fixture needs no network.
  function silentWavUrl(seconds: number): string {
    const sampleRate = 8000;
    const samples = sampleRate * seconds;
    const buffer = new ArrayBuffer(44 + samples);
    const view = new DataView(buffer);
    const write = (offset: number, text: string) => {
      for (let index = 0; index < text.length; index += 1) {
        view.setUint8(offset + index, text.charCodeAt(index));
      }
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + samples, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    write(36, 'data');
    view.setUint32(40, samples, true);
    new Uint8Array(buffer, 44).fill(128);
    return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  }

  const posterImage =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='600' height='338' viewBox='0 0 600 338'%3E%3Crect width='600' height='338' fill='%23f1f5f9'/%3E%3Cpath d='M0 260 150 120l100 90 90-70 260 198H0Z' fill='%230f172a'/%3E%3Ccircle cx='455' cy='92' r='34' fill='%230f172a'/%3E%3C/svg%3E";

  let source = $state<string | undefined>(undefined);

  onMount(() => {
    const url = silentWavUrl(4);
    source = url;
    return () => URL.revokeObjectURL(url);
  });
</script>

<!-- The cases stand apart so no two thumbnails touch. -->
<div class="video-thumbnail-cases">
  {#if source !== undefined}
    <div class="video-thumbnail-case" data-testid="video-thumbnail-resting">
      <VideoThumbnail
        src={source}
        label="Walkthrough recording"
        poster={posterImage}
        ratio="16 / 9"
      />
    </div>
  {/if}

  <div class="video-thumbnail-case" data-testid="video-thumbnail-unavailable">
    <VideoThumbnail src="javascript:void(0)" label="Blocked recording" ratio="16 / 9" />
  </div>

  <div class="video-thumbnail-case" data-testid="video-thumbnail-grid-item">
    {#if source !== undefined}
      <GridList minColumnWidth="16rem" aria-label="Recordings">
        <GridList.Item href="#recording">
          {#snippet image()}
            <VideoThumbnail
              src={source!}
              label=""
              poster={posterImage}
              ratio="16 / 9"
              previewOnHover
            />
          {/snippet}
          {#snippet title()}
            Walkthrough recording
          {/snippet}
        </GridList.Item>
      </GridList>
    {/if}
  </div>
</div>

<style>
  .video-thumbnail-cases {
    display: grid;
    gap: var(--cinder-space-8);
  }

  /* Each case at a card's width, not the whole pane. */
  .video-thumbnail-case {
    max-inline-size: var(--cinder-content-width-reading);
  }
</style>
