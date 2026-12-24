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
    /** Draws one fact as more than its text, such as an identifier in code. */
    fact?: Snippet<[string, number]> | undefined;
    /** A first fact that is more than text, such as a status. */
    first?: Snippet | undefined;
    /** A last fact that is more than text, such as a cost with a name of its own. */
    last?: Snippet | undefined;
    /**
     * Whether a fact may break across lines like prose. It suits a line that holds a sentence, and
     * one its row cuts with an ellipsis, which would drop a fact kept whole altogether. A line that
     * wraps instead sets `--ib-later-fact-display: inline-block`, so only its first fact breaks: a
     * name broken after the first would read as two facts.
     */
    prose?: boolean;
    /**
     * Whether the first fact says what kind of thing the row is, and so is one step stronger. A line
     * whose facts are all of one sort ("4 steps", "1 run") says `false`, so none stands out.
     */
    kindFirst?: boolean;
  }

  let {
    facts,
    fact = undefined,
    first = undefined,
    last = undefined,
    prose = false,
    kindFirst = true,
  }: Props = $props();
</script>

<span
  class="ib-row-facts"
  data-prose={prose ? '' : undefined}
  data-kind-first={kindFirst ? '' : undefined}
  >{#if first !== undefined}<span class="ib-row-facts__fact">{@render first()}</span
    >{/if}{#each facts as text, index (index)}{#if index > 0 || first !== undefined}{' '}{/if}<span
      class="ib-row-facts__fact"
      >{#if fact === undefined}{text}{:else}{@render fact(text, index)}{/if}</span
    >{/each}{#if last !== undefined}{' '}<span class="ib-row-facts__fact">{@render last()}</span
    >{/if}</span
>

<style>
  .ib-row-facts__fact {
    display: inline-block;
    max-inline-size: 100%;
    overflow-wrap: anywhere;
  }

  .ib-row-facts[data-prose] .ib-row-facts__fact {
    display: var(--ib-later-fact-display, inline);
  }

  .ib-row-facts[data-prose] .ib-row-facts__fact:first-child {
    display: inline;
  }

  .ib-row-facts__fact:not(:last-child) {
    margin-inline-end: var(--cinder-space-2-5);
  }

  .ib-row-facts[data-kind-first] .ib-row-facts__fact:first-child:not(:last-child) {
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-medium);
  }
</style>
