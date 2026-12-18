<script lang="ts" module>
  export type { SkipLinkProps } from './skip-link.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';

  import type { SkipLinkProps } from './skip-link.types.ts';

  let { target, class: className, children }: SkipLinkProps = $props();

  const motion = useReducedMotion();

  const mergedClass = $derived(classNames(className));

  // `target` is an id, but `#main` is the form people reach for: it would make the href `##main`
  // and the lookup below find nothing, so a skip link that moves nobody. The leading `#` is dropped.
  const targetId = $derived(target.startsWith('#') ? target.slice(1) : target);

  // Marks a target whose tabindex SkipLink is currently managing, so re-activating
  // before focus leaves does not recapture the temporary `-1` as the "original"
  // value or stack a second restore listener.
  const MANAGED_ATTRIBUTE = 'data-cinder-skip-link-managed';

  function handleClick(event: MouseEvent) {
    const element = document.getElementById(targetId);

    if (!element) {
      // No matching element — let the native anchor jump happen, and say so: a skip link whose
      // target is missing looks fine and silently moves nobody.
      devWarn(
        `[cinder/SkipLink] no element with id "${targetId}" exists, so activating the link moves focus nowhere. Give the main content that id.`,
      );
      return;
    }

    event.preventDefault();

    const alreadyManaged = element.hasAttribute(MANAGED_ATTRIBUTE);

    if (!alreadyManaged) {
      // First activation: capture the genuine original tabindex, mark the
      // element as managed, and arm a one-shot restore on the next blur.
      const originalTabIndex = element.getAttribute('tabindex');
      element.setAttribute(MANAGED_ATTRIBUTE, '');
      element.setAttribute('tabindex', '-1');

      element.addEventListener(
        'blur',
        () => {
          element.removeAttribute(MANAGED_ATTRIBUTE);
          if (originalTabIndex === null) {
            element.removeAttribute('tabindex');
          } else {
            element.setAttribute('tabindex', originalTabIndex);
          }
        },
        { once: true },
      );
    }

    // Focus without the browser's implicit scroll so the reduced-motion-aware
    // scrollIntoView below is the single, authoritative scroll.
    element.focus({ preventScroll: true });
    element.scrollIntoView({
      behavior: motion.current ? 'auto' : 'smooth',
      block: 'start',
    });
  }
</script>

<VisuallyHidden as="a" href="#{targetId}" focusable class={mergedClass} onclick={handleClick}>
  {#if children}
    {@render children()}
  {:else}
    Skip to main content
  {/if}
</VisuallyHidden>
