<script lang="ts" module>
  export type {
    DividerLabelAlign,
    DividerOrientation,
    DividerProps,
    DividerTone,
  } from './divider.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { DividerProps } from './divider.types.ts';
  import './divider.css';

  let {
    class: customClassName,
    orientation = 'horizontal',
    inset = false,
    tone = 'subtle',
    decorative = true,
    children,
    labelAlign = 'center',
    ...rest
  }: DividerProps = $props();

  const mergedClass = $derived(classNames('cinder-divider', customClassName));
</script>

<!--
  `{...rest}` is spread first so the component's own accessibility/identity
  attributes (aria-hidden, role, aria-orientation, data-cinder-*) win against
  any caller overrides — Svelte 5 attribute order is "last wins."
-->
{#if children && orientation !== 'vertical'}
  <!--
    A role="separator" element's children are presentational, which would hide the label or
    button. The wrapper therefore has no role; the line segments are the aria-hidden decoration.
  -->
  <div
    {...rest}
    class={mergedClass}
    data-cinder-orientation="horizontal"
    data-cinder-tone={tone}
    data-cinder-inset={inset || undefined}
    data-cinder-content=""
    data-cinder-label-align={labelAlign}
  >
    {#if labelAlign !== 'start'}
      <span class="cinder-divider__line" aria-hidden="true"></span>
    {/if}
    <span class="cinder-divider__content">{@render children()}</span>
    {#if labelAlign !== 'end'}
      <span class="cinder-divider__line" aria-hidden="true"></span>
    {/if}
  </div>
{:else if decorative}
  {#if orientation === 'vertical'}
    <span
      {...rest}
      class={mergedClass}
      aria-hidden="true"
      data-cinder-orientation={orientation}
      data-cinder-tone={tone}
      data-cinder-inset={inset || undefined}
    ></span>
  {:else}
    <div
      {...rest}
      class={mergedClass}
      aria-hidden="true"
      data-cinder-orientation={orientation}
      data-cinder-tone={tone}
      data-cinder-inset={inset || undefined}
    ></div>
  {/if}
{:else if orientation === 'vertical'}
  <span
    {...rest}
    class={mergedClass}
    role="separator"
    aria-orientation="vertical"
    data-cinder-orientation={orientation}
    data-cinder-tone={tone}
    data-cinder-inset={inset || undefined}
  ></span>
{:else}
  <hr
    {...rest}
    class={mergedClass}
    data-cinder-orientation={orientation}
    data-cinder-tone={tone}
    data-cinder-inset={inset || undefined}
  />
{/if}
