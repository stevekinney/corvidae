<script lang="ts" module>
  import type { Snippet } from 'svelte';

  export type {
    AppBarAction,
    AppBarBackAction,
    AppBarHeadingLevel,
    AppBarProps,
  } from './app-bar.types.ts';

  /**
   * One icon-only control in the bar: Back, or one of the actions. Declared in the module script
   * because the snippet that draws it is hoisted there.
   */
  type IconControl = {
    label: string;
    href?: string | undefined;
    onclick?: ((event: MouseEvent) => void) | undefined;
    disabled?: boolean | undefined;
    icon?: Snippet;
    /** Set on an action of the list, so focus can follow it; Back has none. */
    identity?: string;
  };
</script>

<script lang="ts">
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';

  import {
    actionIdentity,
    followActionFocus,
    keyActions,
  } from '@lostgradient/foundation/_internal/action-focus.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import type { AppBarProps } from './app-bar.types.ts';
  import './app-bar.css';

  let {
    title,
    titleVisible = true,
    titleWrap = false,
    headingLevel,
    back,
    leading,
    trailing,
    actions,
    class: className,
    ...rest
  }: AppBarProps = $props();

  // Clamp to 1–6 so an out-of-range value from an untyped caller never builds <h0>/<hNaN>; with no
  // level the title is plain text, because a PageHeader below carries the page's heading.
  const resolvedHeadingLevel = $derived(
    headingLevel === undefined || !Number.isFinite(Math.trunc(Number(headingLevel)))
      ? undefined
      : Math.min(6, Math.max(1, Math.trunc(Number(headingLevel)))),
  );
  const titleTag = $derived(
    resolvedHeadingLevel === undefined ? 'span' : `h${resolvedHeadingLevel}`,
  );
  const hasLeading = $derived(back !== undefined || leading !== undefined);
  const hasTrailing = $derived(trailing !== undefined || (actions?.length ?? 0) > 0);

  const barId = $props.id();
  const keyedActions = $derived(keyActions(actions ?? []));
  let bar: HTMLDivElement | undefined;

  followActionFocus({
    scope: barId,
    track: () => {
      for (const { key, href } of actions ?? []) void [key, href];
    },
    owner: () => bar,
  });
</script>

{#snippet iconControl(control: IconControl)}
  <Tooltip text={control.label} describe={false}>
    {#if control.href !== undefined}
      <Button
        variant="ghost"
        iconOnly
        href={control.href}
        data-cinder-action={control.identity}
        aria-label={control.label}
        aria-disabled={control.disabled ? 'true' : undefined}
        onclick={control.onclick}
        class="cinder-app-bar__action"
      >
        {#if control.icon}
          {@render control.icon()}
        {:else}
          <ChevronLeft class="cinder-icon-md cinder-app-bar__back-icon" aria-hidden="true" />
        {/if}
      </Button>
    {:else}
      <Button
        variant="ghost"
        iconOnly
        data-cinder-action={control.identity}
        aria-label={control.label}
        aria-disabled={control.disabled ? 'true' : undefined}
        onclick={control.onclick}
        class="cinder-app-bar__action"
      >
        {#if control.icon}
          {@render control.icon()}
        {:else}
          <ChevronLeft class="cinder-icon-md cinder-app-bar__back-icon" aria-hidden="true" />
        {/if}
      </Button>
    {/if}
  </Tooltip>
{/snippet}

<div
  bind:this={bar}
  class={classNames('cinder-app-bar', className)}
  data-cinder-title-visible={titleVisible ? '' : undefined}
  data-cinder-title-wrap={titleWrap ? '' : undefined}
  {...rest}
>
  {#if hasLeading}
    <div class="cinder-app-bar__leading">
      {#if back}
        {@render iconControl({
          label: back.label ?? 'Back',
          href: back.href,
          onclick: back.onclick,
        })}
      {/if}
      {#if leading}{@render leading()}{/if}
    </div>
  {/if}

  <div class="cinder-app-bar__title" aria-hidden={titleVisible ? undefined : 'true'}>
    {#if title}
      <svelte:element this={titleTag} class="cinder-app-bar__title-text">
        {#if typeof title === 'string'}
          {title}
        {:else}
          {@render title()}
        {/if}
      </svelte:element>
    {/if}
  </div>

  {#if hasTrailing}
    <div class="cinder-app-bar__trailing">
      {#if trailing}{@render trailing()}{/if}
      {#each keyedActions as { action, eachKey } (eachKey)}
        {@render iconControl({ ...action, identity: actionIdentity(barId, eachKey) })}
      {/each}
    </div>
  {/if}
</div>
