<script lang="ts" module>
  /*
   * Backdrop is a low-level primitive: it dims/captures pointer events and locks
   * body scroll (`scrollLocked`, default true). It does not trap focus, but by
   * default (`isolated`) it marks everything outside its own branch of the page
   * `inert` while it is open, so a keyboard user cannot Tab to, or a screen reader
   * reach, the content it dims. Pass `isolated={false}` to manage that yourself.
   * Escape dispatches through the shared overlay stack and invokes the scrim's
   * click path when an `onclick` callback is provided.
   */
  export type { BackdropProps } from './backdrop.types.ts';
</script>

<script lang="ts">
  import { fade } from 'svelte/transition';
  import type { BackdropProps } from './backdrop.types.ts';
  import { lockBodyScroll, pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import './backdrop.css';

  const DEFAULT_TRANSITION_DURATION = 200;

  let {
    open,
    invisible = false,
    scrollLocked = true,
    isolated = true,
    transitionDurationMilliseconds = DEFAULT_TRANSITION_DURATION,
    onclick,
    class: className,
    children,
    ...rest
  }: BackdropProps = $props();

  // Respect prefers-reduced-motion: collapse the fade to an instant show/hide so
  // the scrim does not animate for users who have opted out of motion.
  const reducedMotion = useReducedMotion();
  const effectiveDuration = $derived(reducedMotion.current ? 0 : transitionDurationMilliseconds);

  // SSR/hydration gate (overlay contract — see _internal/overlay.ts / OVERLAY-POLICY.md).
  // `$effect` runs only on the client, so `hydrated` stays false through SSR and the
  // server emits no scrim. Wrapping the element in `{#if hydrated}` keeps SSR HTML free
  // of a dimmer whose scroll lock (a client-only effect) has not yet run.
  let hydrated = $state(false);
  $effect(() => {
    hydrated = true;
  });

  $effect(() => {
    if (!open || !scrimElement) return;
    return pushEscapeHandler((event) => {
      if (event.defaultPrevented || !onclick) return false;
      event.preventDefault();
      scrimElement?.click();
      return true;
    });
  });

  // Lock body scroll while the scrim is present — including the fade-out outro, so
  // the page can't scroll under a still-visible dimmer. We track the rendered scrim
  // element rather than keying on `open`: the {#if open} block sets `scrimElement` on
  // intro (bind:this) and clears it on a genuine close (guarded onoutroend), so the
  // lock is held for the element's full visible lifetime. Counted lock — safe to
  // nest with other overlays.
  let scrimElement: HTMLElement | undefined = $state();
  $effect(() => {
    if (!scrimElement || !scrollLocked) return;
    const release = lockBodyScroll();
    return release;
  });

  // Isolate the page behind the scrim: every sibling along the scrim's path up to <body> is
  // marked inert (only those this effect marked are restored), so focus and assistive technology
  // cannot reach the content the scrim dims.
  $effect(() => {
    if (!scrimElement || !isolated) return;
    const marked: Element[] = [];
    let branch: Element = scrimElement;
    while (branch.parentElement && branch !== document.body) {
      for (const sibling of branch.parentElement.children) {
        if (sibling === branch || sibling.hasAttribute('inert')) continue;
        if (['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE'].includes(sibling.tagName)) continue;
        sibling.setAttribute('inert', '');
        marked.push(sibling);
      }
      branch = branch.parentElement;
    }
    return () => {
      for (const element of marked) element.removeAttribute('inert');
    };
  });
</script>

{#if hydrated && open}
  <!--
    The scrim itself is decorative chrome. With no children it is hidden from
    assistive technology (aria-hidden). But when `children` are rendered — e.g. a
    loading <Spinner role="status">"Loading…"</Spinner> — the wrapper must NOT be
    aria-hidden, or that announced content is silenced for screen readers.
  -->
  <div
    bind:this={scrimElement}
    {...rest}
    aria-hidden={children ? undefined : 'true'}
    class={classNames('cinder-backdrop', invisible && 'cinder-backdrop--invisible', className)}
    data-cinder-invisible={invisible ? '' : undefined}
    {onclick}
    transition:fade={{ duration: effectiveDuration }}
    onoutroend={() => {
      // Only clear on a genuine close. If `open` flipped back to true during the
      // outro, a keyless {#if} reuses this node and cancels the outro — but guard
      // against any late/zero-duration outro callback releasing the lock while the
      // scrim is still open and visible.
      if (!open) scrimElement = undefined;
    }}
  >
    {#if children}
      {@render children()}
    {/if}
  </div>
{/if}
