<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';

  const showTouchRows = new URLSearchParams(globalThis.location.search).has('touchRows');
  const showLoadError = new URLSearchParams(globalThis.location.search).has('loadError');
  const showDescription = new URLSearchParams(globalThis.location.search).has('description');
  const attributes = [
    'WorkflowType',
    'WorkflowId',
    'TaskQueue',
    'ExecutionStatus',
    'CustomKeywordField',
    'StartTime',
  ].map((label) => ({ value: label, label }));
  const monoOptions = showDescription
    ? attributes.map((option) =>
        option.value === 'WorkflowType'
          ? { ...option, description: 'The name registered by the worker.' }
          : option,
      )
    : attributes;
  const loadError = { title: 'Could not load', description: 'Try again in a moment.' };
  function onRetry() {}

  const fruits = [
    'apple',
    'apricot',
    'banana',
    'blackberry',
    'cherry',
    'grape',
    'mango',
    'peach',
    'pineapple',
    'raspberry',
  ].map((value) => ({
    value,
    label: value.charAt(0).toUpperCase() + value.slice(1),
    ...(value === 'apple' ? { description: 'Crisp and lightly sweet' } : {}),
  }));
  let selected = $state('');
</script>

<section aria-label="Overview preview" data-density="comfortable">
  <div id="overview-mount-basic" data-example-preview-ready="">
    <Combobox
      id="fruit"
      label="Favorite fruit"
      placeholder="Start typing…"
      options={fruits}
      appearance="filled"
      bind:value={selected}
    />
  </div>
</section>

{#if showTouchRows}
  <section class="combobox-cases" aria-label="Combobox option rows">
    <Combobox
      id="touch-plain"
      label="Attribute"
      placeholder="Search attributes"
      options={attributes}
    />
    <Combobox
      id="touch-mono"
      label="Monospace attribute"
      placeholder="Search attributes"
      options={monoOptions}
      monospace
    />
    <Combobox
      id="touch-picker"
      label="Monospace attribute picker"
      placeholder="Choose an attribute"
      options={attributes}
      presentation="picker"
      monospace
    />
  </section>
{/if}

{#if showLoadError}
  <section class="combobox-cases" aria-label="Combobox load errors">
    <Combobox id="error-only" label="No attributes loaded" options={[]} {loadError} {onRetry} />
    <Combobox
      id="error-options"
      label="Some attributes loaded"
      options={attributes}
      {loadError}
      {onRetry}
    />
    <Combobox
      id="error-empty"
      label="No matching attributes"
      options={attributes}
      {loadError}
      {onRetry}
    />
    <Combobox id="error-footer" label="Attributes with help" options={[]} {loadError} {onRetry}>
      {#snippet footer()}
        Contact your workspace administrator for help.
      {/snippet}
    </Combobox>
  </section>
{/if}

<style>
  .combobox-cases {
    display: grid;
    gap: var(--cinder-space-4);
    margin-block-start: var(--cinder-space-4);
    max-inline-size: calc(var(--cinder-space-4) * 24);
  }
</style>
