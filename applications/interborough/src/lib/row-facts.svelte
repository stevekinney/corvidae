<script lang="ts">
  /**
   * The short facts on a list row's second line ("Chat", "Tool runner", "waiting 4 min"). Each fact
   * is its own element, told from the next by a gap, and the first, which says what kind of thing
   * the row is, is one step stronger. No comma or other glyph is drawn between them (owner,
   * 2026-11-10). A fact that does not fit moves to the next line whole, and only one longer than
   * the row wraps inside itself.
   */
  import type { Snippet } from 'svelte';

  interface Props {
    /** The facts, in reading order. */
    facts: readonly string[];
    /** A last fact that is more than text, such as a cost with a name of its own. */
    last?: Snippet | undefined;
  }

  let { facts, last = undefined }: Props = $props();
</script>

<span class="ib-row-facts"
  >{#each facts as fact, index (index)}{#if index > 0}{' '}{/if}<span class="ib-row-facts__fact"
      >{fact}</span
    >{/each}{#if last !== undefined}{' '}<span class="ib-row-facts__fact">{@render last()}</span
    >{/if}</span
>

<style>
  .ib-row-facts__fact {
    display: inline-block;
    max-inline-size: 100%;
    overflow-wrap: anywhere;
  }

  .ib-row-facts__fact:not(:last-child) {
    margin-inline-end: var(--cinder-space-2-5);
  }

  .ib-row-facts__fact:first-child:not(:last-child) {
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-medium);
  }
</style>
