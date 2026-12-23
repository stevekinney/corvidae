<script lang="ts" module>
  export type { AvatarProps, AvatarShape, AvatarSize } from './avatar.types.ts';
</script>

<script lang="ts">
  import type { AvatarProps } from './avatar.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';
  import './avatar.css';

  let {
    src,
    alt,
    name,
    size = 'md',
    shape = 'circle',
    class: className,
    ...rest
  }: AvatarProps = $props();

  // Track the specific URL that failed to load so a new src automatically
  // gets a fresh chance, while a repeated failed src stays hidden.
  let failedSource = $state<string | null>(null);

  const showImage = $derived(!!src && failedSource !== src);
  const accessibleAlt = $derived(alt ?? name ?? '');

  const initials = $derived(computeInitials(name));

  // Words are split on whitespace, hyphens, underscores, dots and colons, so an identifier such as
  // `tool-runner` reads "TR". A leading `namespace:` part is dropped (`demo:echo` reads "E"), or
  // every agent in one namespace would share its letter.
  function computeInitials(value: string | undefined): string {
    if (!value) return '';
    const trimmed = value.trim();
    const local = trimmed.replace(/^[^\s:]+:(?=[^\s:])/, '');
    const parts = local
      .split(/[\s\-_.:]+/)
      .filter((part) => part !== '')
      .slice(0, 2);
    return parts.map((part) => part.charAt(0).toUpperCase()).join('');
  }
</script>

<span
  class={classNames('cinder-avatar', className)}
  data-cinder-size={size}
  data-cinder-shape={shape}
  {...rest}
>
  {#if showImage}
    <img
      class="cinder-avatar__image"
      {src}
      alt={accessibleAlt}
      onerror={() => {
        failedSource = src ?? null;
      }}
    />
  {:else if initials}
    <span class="cinder-avatar__initials" aria-hidden="true">{initials}</span>
    {#if accessibleAlt}
      <VisuallyHidden>{accessibleAlt}</VisuallyHidden>
    {/if}
  {:else}
    <!-- Fallback when neither image nor name is available: a person glyph in the avatar's own text
         colour, so the avatar reads as "someone" instead of a blank disc. -->
    <svg
      class="cinder-avatar__placeholder"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z" />
    </svg>
  {/if}
</span>
