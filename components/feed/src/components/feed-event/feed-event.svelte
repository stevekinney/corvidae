<script lang="ts" module>
  export type { FeedEventProps, FeedEventTone, FeedEventVariant } from './feed-event.types.ts';
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { FeedEventProps } from './feed-event.types.ts';
  import './feed-event.css';

  const TONE_WORDS = {
    neutral: '',
    info: 'Information',
    success: 'Success',
    warning: 'Warning',
    error: 'Error',
  } as const;

  let {
    datetime,
    variant = 'icon',
    tone = 'neutral',
    class: className,
    icon,
    children,
    timestamp,
    timestampLabel,
    ...rest
  }: FeedEventProps = $props();
</script>

<li
  {...rest}
  class={classNames('cinder-feed-event', className)}
  data-cinder-variant={variant}
  data-cinder-tone={tone === 'neutral' ? undefined : tone}
>
  <span class="cinder-feed-event-rail" aria-hidden="true">
    {#if variant === 'icon'}
      <span class="cinder-feed-event-icon">{@render (icon as Snippet)()}</span>
    {:else}
      <span class="cinder-feed-event-dot"></span>
    {/if}
  </span>
  <div class="cinder-feed-event-body">
    {#if children}
      <div class="cinder-feed-event-content">
        <!-- The tone in words for assistive technology, so the marker's colour and shape are never the only signal. -->
        {#if tone !== 'neutral'}<span class="cinder-sr-only">{TONE_WORDS[tone]}:</span
          >{' '}{/if}{@render children()}
      </div>
    {/if}
    <time class="cinder-feed-event-time" {datetime}>
      {#if timestampLabel}{@render timestampLabel()}{:else if timestamp !== undefined}{timestamp}{:else}{datetime}{/if}
    </time>
  </div>
</li>
