<script lang="ts" module>
  export type {
    TerminalForeground,
    TerminalLine,
    TerminalOutputProps,
    TerminalTextRun,
  } from './terminal-output.types.ts';
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import type { TerminalOutputProps } from './terminal-output.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { TerminalOutputParser } from './terminal-output-parser.ts';
  import './terminal-output.css';
  let {
    class: className,
    value = '',
    followLatest = $bindable(true),
    'aria-label': ariaLabel = 'Terminal output',
    children,
    ...rest
  }: TerminalOutputProps = $props();
  const parser = new TerminalOutputParser();
  let parsedPrefix = '';
  const lines = $derived.by(() => {
    if (!value.startsWith(parsedPrefix)) {
      parser.reset();
      parsedPrefix = '';
    }
    parser.append(value.slice(parsedPrefix.length));
    parsedPrefix = value;
    return parser.lines();
  });

  let viewport: HTMLDivElement;
  let content: HTMLDivElement;
  let programmaticScroll = false;

  function isAtBottom(element: HTMLElement) {
    return element.scrollHeight - element.scrollTop - element.clientHeight < 2;
  }

  // The log takes a tab stop only while it scrolls, either way, so a keyboard can reach and scroll it
  // (a long line scrolls sideways under `white-space: pre` even when the height fits). Output
  // that fits has nothing to scroll: a stop there is a focus ring around a static block. It starts
  // focusable, so the first paint, or a browser with no ResizeObserver, never loses the stop.
  let scrollable = $state(true);

  function measureScrollable(element: HTMLElement) {
    scrollable =
      element.scrollHeight - element.clientHeight > 1 ||
      element.scrollWidth - element.clientWidth > 1;
  }

  function scrollToLatest() {
    if (!viewport || isAtBottom(viewport)) return;
    programmaticScroll = true;
    viewport.scrollTop = viewport.scrollHeight;
    void tick().then(() => {
      programmaticScroll = false;
      return undefined;
    });
  }

  function handleScroll(event: Event) {
    if (programmaticScroll) return;
    const target = event.currentTarget as HTMLElement;
    followLatest = isAtBottom(target);
  }

  // Observe both the rendered output and viewport. This preserves the user's
  // reading position while still anchoring an actively-followed stream when
  // lines append or the available viewport height changes.
  $effect(() => {
    const output = content;
    const scrollViewport = viewport;
    if (!output || !scrollViewport || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measureScrollable(scrollViewport);
      if (followLatest) scrollToLatest();
    });
    measureScrollable(scrollViewport);
    observer.observe(output);
    observer.observe(scrollViewport);
    return () => observer.disconnect();
  });

  // A line that only grows sideways resizes neither observed box (the content is as wide as the
  // viewport), so new output measures again once it renders.
  $effect(() => {
    void lines;
    const scrollViewport = viewport;
    if (!scrollViewport) return;
    void tick().then(() => {
      measureScrollable(scrollViewport);
      return undefined;
    });
  });

  let wasFollowing = followLatest;
  $effect(() => {
    const isFollowing = followLatest;
    if (isFollowing && !wasFollowing) scrollToLatest();
    wasFollowing = isFollowing;
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- Terminal text reads left to right on every page. -->
<div
  dir="ltr"
  {...rest}
  class={classNames('cinder-terminal-output', className)}
  role="log"
  aria-label={ariaLabel}
  aria-live="polite"
  tabindex={scrollable ? 0 : undefined}
  onscroll={handleScroll}
  bind:this={viewport}
>
  <div class="cinder-terminal-output__content" bind:this={content}>
    {#if value}
      {#each lines as line, i}<div class="cinder-terminal-output__line" data-line={i}>
          {#each line as run}<span
              data-cinder-foreground={run.foreground}
              data-cinder-bold={run.bold || undefined}>{run.text}</span
            >{/each}
        </div>{/each}
    {:else if children}{@render children()}{/if}
  </div>
</div>
