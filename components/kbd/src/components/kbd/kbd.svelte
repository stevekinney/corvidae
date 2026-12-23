<script lang="ts" module>
  export type { KbdProps, KbdSize } from './kbd.types.ts';
</script>

<script lang="ts">
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { KbdProps } from './kbd.types.ts';
  import './kbd.css';

  // An arrow key is drawn as an icon, not a text glyph. The text face and most system fonts lack
  // the arrows, and a fallback font draws them at about half the size and weight of the letters
  // beside them, differently on every machine; an icon is the same size everywhere.
  const ARROWS = {
    '←': { name: 'left', icon: ArrowLeft },
    '→': { name: 'right', icon: ArrowRight },
    '↑': { name: 'up', icon: ArrowUp },
    '↓': { name: 'down', icon: ArrowDown },
  } as const;

  let {
    class: customClassName,
    size = 'md',
    label,
    spokenLabel,
    children,
    ...rest
  }: KbdProps = $props();

  // A symbol key ("⌘", "←", "⇧") is one character outside ASCII. The text font often lacks it and a
  // fallback font draws it at about half the size of the letters beside it, so the stylesheet sets
  // such a key in a symbol-capable stack at a size that matches the letters.
  const isSymbol = $derived(
    typeof label === 'string' && [...label].length === 1 && /[^ -~]/u.test(label),
  );
  const arrow = $derived(
    typeof label === 'string' && label in ARROWS ? ARROWS[label as keyof typeof ARROWS] : undefined,
  );
</script>

{#snippet face()}
  {#if children}{@render children()}{:else if arrow}<arrow.icon
      class="cinder-kbd__arrow"
      aria-hidden="true"
    />{:else}{label}{/if}
{/snippet}

<kbd
  class={classNames('cinder-kbd', customClassName)}
  data-cinder-size={size}
  data-cinder-symbol={isSymbol ? '' : undefined}
  data-cinder-arrow={arrow?.name}
  {...rest}
>
  {#if spokenLabel}
    <!-- A symbol key ("⌘", "←") is read as nothing or as its code point. The glyph stays for the
         eye and the words stay for the ear. -->
    <span aria-hidden="true">{@render face()}</span>
    <span class="cinder-sr-only">{spokenLabel}</span>
  {:else}{@render face()}{/if}
</kbd>
