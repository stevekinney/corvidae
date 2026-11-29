<script lang="ts">
  /**
   * The tooltip of text that is cut with an ellipsis (Text `truncate="end"`, Badge `truncate`,
   * TableCell `truncate`): it opens with the whole value on hover and on keyboard focus, which a
   * tap gives too. The cut element keeps its place and takes the focus; this holds only the panel.
   * The panel lives in `document.body`, so the whole value is not read again as part of the text
   * around it (a cell's `textContent`, a row's text).
   *
   * The host is made in `document.body` from the start and the tooltip is mounted into it, rather
   * than rendered beside the cut element and moved: a table has a `:has()` guard on every stacked
   * rule, so each element inserted into one restyles the whole table, and a hundred cut cells that
   * each insert a host, then ask the page for its computed style to place it, took 40 seconds to
   * mount. Nothing is inserted into the table here, and the host copies the four attributes the
   * panel inherits (`dir`, `lang`, `data-theme`, `data-cinder-theme`) from the cut element's
   * ancestors by attribute alone, with no computed-style read, each time the value is about to show.
   */
  import { mount, unmount, untrack } from 'svelte';

  import { closestAcrossShadow } from '../components/portal/portal.utilities-events.svelte.ts';
  import Tooltip from '../components/tooltip/tooltip.svelte';

  let { text, triggerRef }: { text: string; triggerRef: HTMLElement | null } = $props();

  const INHERITED_ATTRIBUTES = [
    ['dir', '[dir]'],
    ['lang', '[lang]'],
    ['data-theme', '[data-theme]'],
    ['data-cinder-theme', '[data-cinder-theme]'],
  ] as const;

  function inheritAttributes(host: HTMLElement, source: HTMLElement | null): void {
    for (const [name, selector] of INHERITED_ATTRIBUTES) {
      const value = source ? closestAcrossShadow(source, selector)?.getAttribute(name) : null;
      if (value === null || value === undefined) host.removeAttribute(name);
      else if (host.getAttribute(name) !== value) host.setAttribute(name, value);
    }
  }

  let host: HTMLElement | undefined;

  $effect(() => {
    const element = document.createElement('span');
    element.className = 'cinder-full-text-tooltip';
    document.body.appendChild(element);
    host = element;
    const instance = untrack(() =>
      mount(Tooltip, {
        target: element,
        props: {
          get text() {
            return text;
          },
          get triggerRef() {
            return triggerRef;
          },
        },
      }),
    );
    return () => {
      void unmount(instance);
      element.remove();
      if (host === element) host = undefined;
    };
  });

  // The host takes the attributes of where the value sits, as it is bound and again just before
  // the value can show (hover or focus), so a theme or direction that changed since is followed.
  $effect(() => {
    const trigger = triggerRef;
    if (trigger === null) return;
    const sync = (): void => {
      if (host) inheritAttributes(host, trigger);
    };
    sync();
    trigger.addEventListener('mouseenter', sync);
    trigger.addEventListener('focusin', sync);
    return () => {
      trigger.removeEventListener('mouseenter', sync);
      trigger.removeEventListener('focusin', sync);
    };
  });
</script>
