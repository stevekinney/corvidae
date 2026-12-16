<script lang="ts" module>
  export type { KbdProps, KbdSize } from './kbd.types.ts';
</script>

<script lang="ts">
  import { classNames } from '../../utilities/class-names.ts';

  import type { KbdProps } from './kbd.types.ts';

  let {
    class: customClassName,
    size = 'md',
    label,
    spokenLabel,
    children,
    ...rest
  }: KbdProps = $props();
</script>

<kbd class={classNames('cinder-kbd', customClassName)} data-cinder-size={size} {...rest}>
  {#if spokenLabel}
    <!-- A symbol key ("⌘", "←") is read as nothing or as its code point. The glyph stays for the
         eye and the words stay for the ear. -->
    <span aria-hidden="true"
      >{#if children}{@render children()}{:else}{label}{/if}</span
    >
    <span class="cinder-sr-only">{spokenLabel}</span>
  {:else if children}{@render children()}{:else}{label}{/if}
</kbd>
