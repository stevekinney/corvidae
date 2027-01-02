<script lang="ts" module>
  export const title = 'Basic video player';
  export const description =
    'Play, pause, and seek from the media controls. Only https, http, and blob sources load.';
</script>

<script lang="ts">
  import { VideoPlayer } from '@lostgradient/cinder';
  import { onMount } from 'svelte';

  // An inline poster loads wherever the example renders, with no file beside it.
  const poster = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="428" viewBox="0 0 760 428"><rect width="760" height="428" fill="#0f172a"/><circle cx="380" cy="214" r="48" fill="#f1f5f9"/><path d="M366 190v48l40-24z" fill="#0f172a"/></svg>`,
  )}`;
  let captions = $state<string>();
  onMount(() => {
    captions = URL.createObjectURL(
      new Blob(
        ['WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nWelcome to the product introduction.\n'],
        { type: 'text/vtt' },
      ),
    );
    return () => {
      if (captions) URL.revokeObjectURL(captions);
    };
  });
</script>

<VideoPlayer
  src="/media/intro.mp4"
  label="Product introduction"
  {poster}
  tracks={captions ? [{ src: captions, kind: 'captions', srclang: 'en', label: 'English' }] : []}
/>
