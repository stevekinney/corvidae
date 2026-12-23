<script lang="ts" module>
  export type { GroupedListProps } from './grouped-list.types.ts';
</script>

<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import type { GroupedListProps } from './grouped-list.types.ts';
  import './grouped-list.css';

  let {
    header,
    footer,
    more,
    children,
    onItemAdd,
    addLabel = 'Add an item',
    addPlaceholder,
    addSubmitLabel = 'Add',
    class: className,
    ...rest
  }: GroupedListProps = $props();

  const generatedId = $props.id();
  const headerId = $derived(`${generatedId}-header`);
  let draft = $state('');

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    const value = draft.trim();
    if (value === '') return;
    onItemAdd?.(value);
    draft = '';
  }
</script>

<div class={classNames('cinder-grouped-list', className)}>
  {#if header}
    <p id={headerId} class="cinder-grouped-list__header cinder-group-label">{header}</p>
  {/if}
  <ul {...rest} class="cinder-grouped-list__group" aria-labelledby={header ? headerId : undefined}>
    {#if onItemAdd}
      <li class="cinder-grouped-list__add">
        <form class="cinder-grouped-list__add-form" onsubmit={submit}>
          <span class="cinder-grouped-list__add-glyph" aria-hidden="true"><Plus size={18} /></span>
          <input
            class="cinder-grouped-list__add-input"
            type="text"
            aria-label={addLabel}
            placeholder={addPlaceholder ?? addLabel}
            enterkeyhint="done"
            autocomplete="off"
            bind:value={draft}
          />
          {#if draft.trim() !== ''}
            <!-- The commit cue: once there is text, the row says how to add it, as Enter alone is invisible on a phone. -->
            <Button type="submit" size="xs" variant="ghost-accent">{addSubmitLabel}</Button>
          {/if}
        </form>
      </li>
    {/if}
    {#if children}{@render children()}{/if}
  </ul>
  {#if footer}
    <p class="cinder-grouped-list__footer">{footer}</p>
  {/if}
  {#if more}
    <p class="cinder-grouped-list__more-row">
      <Link class="cinder-grouped-list__more" href={more.href} variant="more">{more.label}</Link>
    </p>
  {/if}
</div>
