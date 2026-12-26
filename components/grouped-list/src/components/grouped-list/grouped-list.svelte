<script lang="ts" module>
  export type { GroupedListProps } from './grouped-list.types.ts';
</script>

<script lang="ts">
  import { setContext } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import type { GroupedListProps } from './grouped-list.types.ts';
  import { GROUPED_LIST_CONTEXT, type GroupedListContext } from './grouped-list-context.ts';
  import './grouped-list.css';

  let {
    header,
    footer,
    more,
    children,
    divided = true,
    edged = true,
    timeColumn = 'fixed',
    onItemAdd,
    action,
    method = 'post',
    name,
    hiddenFields = {},
    addLabel = 'Add an item',
    addPlaceholder,
    addSubmitLabel = 'Add',
    class: className,
    ...rest
  }: GroupedListProps = $props();

  // Set by every list, so a list inside a row never takes the outer list's layout.
  setContext<GroupedListContext>(GROUPED_LIST_CONTEXT, {
    get widestTimeColumn() {
      return timeColumn === 'widest';
    },
  });

  const generatedId = $props.id();
  const headerId = $derived(`${generatedId}-header`);
  let draft = $state('');

  function submit(event: SubmitEvent): void {
    // Without a callback the browser sends the row to `action`, as it does unhydrated.
    if (onItemAdd === undefined) return;
    event.preventDefault();
    const value = draft.trim();
    if (value === '') return;
    onItemAdd(value);
    draft = '';
  }
</script>

<div class={classNames('cinder-grouped-list', className)}>
  {#if header}
    <p id={headerId} class="cinder-grouped-list__header cinder-group-label">{header}</p>
  {/if}
  <ul
    {...rest}
    class="cinder-grouped-list__group"
    data-cinder-divided={divided ? undefined : 'false'}
    data-cinder-edged={edged ? undefined : 'false'}
    data-cinder-time-column={timeColumn === 'widest' ? 'widest' : undefined}
    aria-labelledby={header ? headerId : undefined}
  >
    {#if onItemAdd !== undefined || action !== undefined}
      <li class="cinder-grouped-list__add">
        <form class="cinder-grouped-list__add-form" {action} {method} onsubmit={submit}>
          {#each Object.entries(hiddenFields) as [fieldName, value] (fieldName)}
            <input type="hidden" name={fieldName} {value} />
          {/each}
          <span class="cinder-grouped-list__add-glyph" aria-hidden="true"><Plus size={18} /></span>
          <input
            class="cinder-grouped-list__add-input"
            type="text"
            {name}
            required
            aria-label={addLabel}
            placeholder={addPlaceholder ?? addLabel}
            enterkeyhint="done"
            autocomplete="off"
            bind:value={draft}
          />
          <!-- The commit cue, as Enter alone is invisible on a phone. It is in the server HTML, so it works unhydrated. -->
          <Button type="submit" size="xs" variant="ghost-accent">{addSubmitLabel}</Button>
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
