<script lang="ts" module>
  export type { TextElement, TextProps, TextVariant } from './text.types.ts';
</script>

<script lang="ts">
  import type { Attachment } from 'svelte/attachments';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import FullTextTooltip from '@lostgradient/tooltip/_internal/full-text-tooltip.svelte';
  import { createCutText } from '@lostgradient/foundation/_internal/cut-text.svelte.ts';
  import { getTooltipTriggerContext } from '@lostgradient/foundation/_internal/tooltip-trigger-context.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import { fitMiddleHead } from './text-middle.ts';
  import type { TextElement, TextProps, TextVariant } from './text.types.ts';
  import './text.css';

  const DEFAULT_TAIL_LENGTH = 4;

  let {
    variant = 'body',
    as,
    class: className,
    children,
    clamp,
    expanded = $bindable(false),
    onExpandedChange,
    measure = false,
    actions,
    truncate,
    text,
    tailLength = DEFAULT_TAIL_LENGTH,
    ...rest
  }: TextProps = $props();

  function toggleExpanded(): void {
    const nextExpanded = !expanded;
    expanded = nextExpanded;
    onExpandedChange?.(nextExpanded);
  }

  const defaultElements = {
    display: 'h1',
    h1: 'h1',
    h2: 'h2',
    h3: 'h3',
    h4: 'h4',
    h5: 'h5',
    caption: 'p',
    body: 'p',
    code: 'code',
  } as const satisfies Record<TextVariant, TextElement>;

  const element = $derived(as ?? defaultElements[variant]);
  const generatedId = $props.id();

  const clampLines = $derived(
    typeof clamp === 'number' && Number.isFinite(clamp) && clamp >= 1
      ? Math.floor(clamp)
      : undefined,
  );
  // A text cut at its end is focusable and opens a tooltip with the whole value, like the middle cut,
  // so a keyboard or touch user reaches it too. Inside a page's own Tooltip the text is only the
  // trigger: that tooltip speaks, so the text draws no second one and carries no `title`.
  const insideTooltip = getTooltipTriggerContext() !== undefined;
  // Only a value that is actually cut takes a tab stop and a tooltip, and a cut link inside it is the
  // one stop, so the tooltip anchors to the link and the wrapper stays out of the tab order.
  const endCut = createCutText();
  const endText = $derived(
    typeof rest.title === 'string' && rest.title !== '' ? rest.title : (text ?? ''),
  );
  const isMiddle = $derived(truncate === 'middle' && typeof text === 'string');
  const rootId = $derived(typeof rest.id === 'string' && rest.id !== '' ? rest.id : generatedId);

  // Whether the clamped run is actually cut off. It is measured while the run is closed (an open run
  // has nothing to compare against) and kept while it is open, so "Show less" stays offered.
  let cutOff = $state(false);

  const measureClamp: Attachment<HTMLElement> = (node) => {
    if (clampLines === undefined || expanded) return;
    const measureCut = (): void => {
      cutOff = node.scrollHeight > node.clientHeight;
    };
    measureCut();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureCut);
    observer.observe(node);
    return () => observer.disconnect();
  };

  // `text-overflow: ellipsis` leaves up to one character of slack between the ellipsis and the tail.
  // Once the head is known to be cut, the box is set to exactly the width of the longest cut that
  // fits, so the ellipsis sits against the tail ("eu-w…3a68"). The box keeps the whole head as its
  // text, so assistive technology still reads the full value and the CSS ellipsis stays the
  // fallback until this has measured.
  const fitMiddle: Attachment<HTMLElement> = (node) => {
    const characters = middleParts === undefined ? undefined : Array.from(middleParts.head);
    const head = node.querySelector<HTMLElement>('.cinder-text__head');
    if (characters === undefined || head === null) return;

    const fit = (): void => {
      head.style.removeProperty('inline-size');
      const available = head.clientWidth;
      if (head.scrollWidth <= available) return;
      const probe = document.createElement('span');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;pointer-events:none';
      node.append(probe);
      const width = fitMiddleHead(characters, available, (candidate) => {
        probe.textContent = candidate;
        return probe.getBoundingClientRect().width;
      });
      probe.remove();
      // A pixel of room absorbs sub-pixel rounding, so the browser keeps the cut that was measured.
      if (width !== undefined) head.style.inlineSize = `${Math.min(width + 1, available)}px`;
    };

    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  };

  // The tail is counted in characters a reader sees, so a surrogate pair is never split.
  const middleParts = $derived.by(() => {
    if (!isMiddle || text === undefined) return undefined;
    const characters = Array.from(text);
    const tailSize = Math.max(0, Math.min(characters.length, Math.floor(tailLength)));
    return {
      head: characters.slice(0, characters.length - tailSize).join(''),
      tail: characters.slice(characters.length - tailSize).join(''),
    };
  });
</script>

{#if truncate === 'end' && typeof text === 'string'}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -- the text is cut, so focusing it opens the tooltip with the whole value. -->
  <svelte:element
    this={element}
    tabindex={endCut.tabbable || insideTooltip ? 0 : undefined}
    {...rest}
    title={undefined}
    class={classNames('cinder-text', className)}
    data-cinder-variant={variant}
    data-cinder-truncate="end"
    {@attach endCut.attach}>{text}</svelte:element
  >{#if !insideTooltip && endCut.cut}<FullTextTooltip
      text={endText}
      triggerRef={endCut.trigger}
    />{/if}
{:else if middleParts !== undefined && middleParts.head === ''}
  <!-- Nothing to cut: the whole value is the tail. It renders once, with no tab stop and no tooltip
    repeating the value to a screen reader or in the markup. -->
  <svelte:element
    this={element}
    {...rest}
    class={classNames('cinder-text', className)}
    data-cinder-variant={variant}
    data-cinder-truncate="middle"
  >
    <span class="cinder-text__tail">{middleParts.tail}</span>
  </svelte:element>
{:else if middleParts !== undefined}
  <!-- The cut text is focusable, so a keyboard or touch user reaches the whole value in the tooltip. -->
  <Tooltip
    text={typeof rest.title === 'string' && rest.title !== '' ? rest.title : (text ?? '')}
    class="cinder-text__tooltip"
  >
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -- the text is cut, so focusing it opens the tooltip with the whole value. -->
    <svelte:element
      this={element}
      tabindex="0"
      {...rest}
      title={undefined}
      class={classNames('cinder-text', className)}
      data-cinder-variant={variant}
      data-cinder-truncate="middle"
      {@attach fitMiddle}
    >
      <span class="cinder-text__head">{middleParts.head}</span><span class="cinder-text__tail"
        >{middleParts.tail}</span
      >
    </svelte:element>
  </Tooltip>
{:else if clampLines !== undefined}
  <svelte:element
    this={element}
    {...rest}
    id={rootId}
    class={classNames('cinder-text', className)}
    data-cinder-variant={variant}
    data-cinder-clamp={expanded ? undefined : ''}
    data-cinder-measure={measure ? '' : undefined}
    style:--_cinder-text-lines={clampLines}
    {@attach measureClamp}
  >
    {@render children?.()}
  </svelte:element>
  {#if cutOff || expanded || actions}
    <div class="cinder-text__footer">
      {#if cutOff || expanded}
        <button
          type="button"
          class="cinder-text__toggle"
          aria-expanded={expanded}
          aria-controls={rootId}
          onclick={toggleExpanded}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      {/if}
      {#if actions}
        <span class="cinder-text__actions">{@render actions()}</span>
      {/if}
    </div>
  {/if}
{:else}
  <svelte:element
    this={element}
    {...rest}
    class={classNames('cinder-text', className)}
    data-cinder-variant={variant}
    data-cinder-measure={measure ? '' : undefined}
  >
    {@render children?.()}
  </svelte:element>
{/if}
