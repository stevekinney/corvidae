<script lang="ts" module>
  export type {
    CallToActionHeadingLevel,
    CallToActionLayout,
    CallToActionProps,
    CallToActionTone,
  } from './call-to-action.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { CallToActionProps } from './call-to-action.types.ts';
  import './call-to-action.css';

  let {
    title,
    headingLevel = 2,
    description,
    actions,
    media,
    children,
    layout = 'centered',
    tone = 'plain',
    class: customClassName,
    ...rest
  }: CallToActionProps = $props();

  const generatedId = $props.id();
  const headingId = `${generatedId}-title`;

  // Only 2, 3 and 4 are typed; an untyped caller's other value falls back to 2, never <h0> or <h9>.
  const level = $derived(headingLevel === 3 || headingLevel === 4 ? headingLevel : 2);
</script>

<section
  {...rest}
  class={classNames('cinder-call-to-action', customClassName)}
  aria-labelledby={headingId}
  data-cinder-layout={layout}
  data-cinder-tone={tone}
>
  <div class="cinder-call-to-action__inner">
    {#if tone === 'panel'}
      <div class="cinder-call-to-action__glow" aria-hidden="true"></div>
    {/if}
    <div class="cinder-call-to-action__content">
      <div class="cinder-call-to-action__copy">
        <svelte:element this={`h${level}`} id={headingId} class="cinder-call-to-action__title"
          >{title}</svelte:element
        >
        {#if description}
          <p class="cinder-call-to-action__description">{description}</p>
        {/if}
      </div>
      {#if actions || children}
        <div class="cinder-call-to-action__aside">
          {#if actions}
            <div class="cinder-call-to-action__actions">{@render actions()}</div>
          {/if}
          {#if children}
            <div class="cinder-call-to-action__extra">{@render children()}</div>
          {/if}
        </div>
      {/if}
    </div>
    {#if media}
      <div class="cinder-call-to-action__media">{@render media()}</div>
    {/if}
  </div>
</section>
