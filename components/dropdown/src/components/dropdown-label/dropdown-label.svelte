<script lang="ts" module>
  export type { DropdownLabelProps } from './dropdown-label.types.ts';
</script>

<script lang="ts">
  import type { DropdownLabelProps } from './dropdown-label.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  let { class: customClassName, children, ...rest }: DropdownLabelProps = $props();

  /** The start edge of an element's first non-empty text, or undefined when nothing is laid out. */
  function firstTextStart(element: HTMLElement, rightToLeft: boolean): number | undefined {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    const text = walker.nextNode();
    if (text === null) return undefined;
    const range = document.createRange();
    range.selectNodeContents(text);
    if (typeof range.getBoundingClientRect !== 'function') return undefined;
    const box = range.getBoundingClientRect();
    if (box.width === 0) return undefined;
    return rightToLeft ? box.right : box.left;
  }

  /**
   * In a group of radio or checkbox items, starts the label's text where its items' text starts
   * (COR-2681): past the check column and past a leading icon of any size, measured from the group's
   * first item the way an item's reason line is. Until it is measured, and in server HTML, the
   * stylesheet's check-column offset stands.
   */
  function alignWithItems(label: HTMLElement): (() => void) | undefined {
    const group = label.parentElement;
    if (group === null || !group.classList.contains('cinder-dropdown-group')) return undefined;
    const item = group.querySelector<HTMLElement>(
      ":scope > .cinder-dropdown-item:is([role='menuitemradio'], [role='menuitemcheckbox'])",
    );
    if (item === null) return undefined;
    const measure = () => {
      const rightToLeft = getComputedStyle(label).direction === 'rtl';
      const itemBox = item.getBoundingClientRect();
      const textStart = firstTextStart(item, rightToLeft);
      if (itemBox.width === 0 || textStart === undefined) return;
      const indent = rightToLeft ? itemBox.right - textStart : textStart - itemBox.left;
      label.style.setProperty('--_cinder-dropdown-label-indent', `${Math.max(0, indent)}px`);
    };
    measure();
    // A closed menu lays nothing out, so the item is measured again when it is drawn.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(item);
    return () => observer?.disconnect();
  }
</script>

<!-- {...rest} is spread first so the intrinsic role="presentation" — DropdownLabel's
     sole correct role inside a role="menu" — cannot be overridden by a consumer. -->
<div
  {...rest}
  class={classNames('cinder-dropdown-label', customClassName)}
  role="presentation"
  {@attach alignWithItems}
>
  {#if children}
    {@render children()}
  {/if}
</div>
