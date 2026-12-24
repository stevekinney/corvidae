<script lang="ts" module>
  import type { ChatMessageAsset, ChatMessageAssetLabels } from './chat-message-assets.ts';

  export interface ChatMessageAssetsProps {
    /** The files on the row, in order. An empty list draws nothing. */
    assets: readonly ChatMessageAsset[];
    /** Which side of the transcript the row is on, so the files sit under their message. */
    role: 'user' | 'assistant';
    /** The words that name the files; any of them can be replaced. */
    labels?: Partial<ChatMessageAssetLabels> | undefined;
    /**
     * The position of the first file among every file in the transcript, so each tile names its
     * own (`Image 3`) rather than every row starting at 1. Default `1`.
     */
    firstPosition?: number | undefined;
  }
</script>

<script lang="ts">
  import { AudioPlayer, Link, VideoPlayer } from '@lostgradient/cinder';
  import type { ImageContent } from '../conversation-model.ts';
  import MessageAttachments from './message-attachments.svelte';
  import {
    DEFAULT_CHAT_MESSAGE_ASSET_LABELS,
    messageAssetKind,
    type ChatMessageAssetKind,
  } from './chat-message-assets.ts';

  let { assets, role, labels, firstPosition = 1 }: ChatMessageAssetsProps = $props();

  const words = $derived({ ...DEFAULT_CHAT_MESSAGE_ASSET_LABELS, ...labels });
  const kinds = $derived(
    assets.map((asset): ChatMessageAssetKind => messageAssetKind(asset.mediaType)),
  );

  /** The image at `index`, as the content part Chat's own attachment grid draws. */
  function imageOf(asset: ChatMessageAsset, index: number): ImageContent {
    return {
      type: 'image',
      source: { kind: 'remote-url', url: asset.url },
      mimeType: asset.mediaType,
      alt: words.image(firstPosition + index),
    };
  }
</script>

{#if assets.length > 0}
  <ul class="chat-message-assets" data-role={role} aria-label={words.list}>
    {#each assets as asset, index (index)}
      {const kind = $derived(kinds[index])}
      <li class="chat-message-asset" data-kind={kind} data-asset-url={asset.url}>
        {#if kind === 'image'}
          <!-- The grid owns the failed image's placeholder, Retry and the lightbox. -->
          <MessageAttachments images={[imageOf(asset, index)]} loading="eager" />
        {:else if kind === 'audio'}
          <AudioPlayer src={asset.url} label={words.audio(firstPosition + index)} />
        {:else if kind === 'video'}
          <VideoPlayer src={asset.url} label={words.video(firstPosition + index)} />
        {:else}
          <Link href={asset.url} download>{words.download(asset.name, asset.size)}</Link>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .chat-message-assets {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .chat-message-assets[data-role='user'] {
    align-items: flex-end;
  }

  .chat-message-assets[data-role='assistant'] {
    align-items: flex-start;
  }

  .chat-message-asset {
    max-inline-size: min(100%, 24rem);
  }
</style>
