<script lang="ts" module>
  export type { AccordionItemProps } from './accordion-item.types.ts';
</script>

<script lang="ts">
  import { getAccordionContext } from '../accordion/accordion.context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    hydratedExpandedAttribute,
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import type { AccordionItemProps } from './accordion-item.types.ts';
  import './accordion-item.css';

  let {
    id,
    title,
    meta,
    headingLevel,
    disabled = false,
    lazy = false,
    class: className,
    style,
    children,
  }: AccordionItemProps = $props();

  const context = getAccordionContext();
  const instanceId = $props.id();

  const isExpanded = $derived(context.expandedIds.includes(id));
  const headingTag = $derived(`h${headingLevel ?? context.headingLevel}`);

  const headerId = $derived(`${instanceId}-header`);
  const panelId = $derived(`${instanceId}-panel`);

  function handleClick(event: MouseEvent): void {
    // The state drives the element, so the browser's own toggle never runs here.
    event.preventDefault();
    if (disabled) return;
    context.toggle(id);
  }

  const disclosure = nativeDisclosure({
    open: () => isExpanded,
    disabled: () => disabled,
    onBrowserToggle: (next) => {
      if (context.expandedIds.includes(id) !== next) context.toggle(id);
    },
  });

  function checkMeta(element: HTMLElement): void {
    if (
      element.querySelector(
        'button, a[href], area[href], input:not([type="hidden"]), select, textarea, label, summary, details, iframe, embed, audio[controls], video[controls], img[usemap], [tabindex], [contenteditable]:not([contenteditable="false"])',
      )
    ) {
      devWarn(
        'AccordionItem meta must not contain interactive content.',
        'Keep interactive actions outside the trigger.',
      );
    }
  }
</script>

<details
  {...servedDisclosureAttributes(isExpanded)}
  {@attach disclosure}
  name={context.groupName}
  class={classNames('cinder-accordion-item', className)}
  {style}
  data-cinder-expanded={hydratedExpandedAttribute(isExpanded)}
  data-cinder-disabled={disabled ? '' : undefined}
>
  <summary
    id={headerId}
    class="cinder-accordion-item__trigger"
    aria-controls={panelId}
    aria-disabled={disabled ? 'true' : undefined}
    tabindex={disabled ? -1 : undefined}
    onclickcapture={handleClick}
  >
    <svelte:element this={headingTag} class="cinder-accordion-item__heading">
      {#if meta}
        <span class="cinder-accordion-item__label">
          <span class="cinder-accordion-item__title">{title}</span>
          <span class="cinder-accordion-item__meta" {@attach checkMeta}>{@render meta()}</span>
        </span>
      {:else}
        <span class="cinder-accordion-item__title">{title}</span>
      {/if}
    </svelte:element>
    <svg
      class="cinder-accordion-item__chevron"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill-rule="evenodd"
        d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z"
        clip-rule="evenodd"
      />
    </svg>
  </summary>

  <div id={panelId} class="cinder-accordion-item__panel">
    {#if !lazy || isExpanded}
      <div class="cinder-accordion-item__panel-inner">
        {@render children()}
      </div>
    {/if}
  </div>
</details>
