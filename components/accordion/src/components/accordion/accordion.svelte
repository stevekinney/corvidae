<script lang="ts" module>
  export type { AccordionContext, AccordionProps } from './accordion.types.ts';
</script>

<script lang="ts">
  import { createMultiSelection } from '@lostgradient/foundation/_internal/collection.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { setAccordionContext } from './accordion.context.ts';
  import type { AccordionProps } from './accordion.types.ts';
  import '../accordion-item/accordion-item.css';
  import './accordion.css';

  let {
    multiple = false,
    headingLevel = 3,
    expandedIds = $bindable([]),
    onExpandedIdsChange,
    class: className,
    children,
  }: AccordionProps = $props();

  const instanceId = $props.id();

  function setExpandedIds(next: string[]): void {
    expandedIds = next;
    onExpandedIdsChange?.(next);
  }

  // Multi-mode delegates to the shared collection helper; single-mode keeps the
  // "open one at a time" invariant local. Both update `expandedIds` in place so
  // the bindable parent prop sees the change.
  const multi = createMultiSelection<string>(() => expandedIds, setExpandedIds);

  function toggle(id: string): void {
    if (multiple) {
      multi.toggle(id);
    } else {
      setExpandedIds(expandedIds.includes(id) ? [] : [id]);
    }
  }

  setAccordionContext({
    get headingLevel() {
      return headingLevel;
    },
    get expandedIds() {
      return expandedIds;
    },
    // A caller may seed two ids into a single-open accordion. A shared name would make the browser
    // close one of them, so the group has a name only while at most one is open.
    get groupName() {
      return !multiple && expandedIds.length <= 1 ? `${instanceId}-group` : undefined;
    },
    toggle,
  });
</script>

<div class={classNames('cinder-accordion', className)}>
  {@render children()}
</div>
