<script lang="ts" module>
  export const title = 'Model select: loading and error';
  export const description =
    'While models load, `loading` disables the trigger, sets `aria-busy` and swaps the chevron for a spinner beside the placeholder ("Loading models"). A listbox select takes the same error prop as the native one: red message, aria-invalid and aria-describedby.';
</script>

<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  const models = [
    { value: 'sonnet', label: 'Claude Sonnet 5.5', group: 'anthropic' },
    { value: 'opus', label: 'Claude Opus 5.5', group: 'anthropic' },
  ];
  let loadingValue = $state('');
  let errorValue = $state('');
</script>

<div
  style="display: flex; flex-direction: column; gap: var(--cinder-space-4); max-inline-size: 28rem;"
>
  <Select
    id="model-loading"
    label="Model"
    presentation="listbox"
    placeholder="Loading models"
    loading
    options={[]}
    bind:value={loadingValue}
  />
  <Select
    id="model-error"
    label="Model"
    presentation="listbox"
    placeholder="Choose a model"
    options={models}
    error="Choose a model before you start."
    bind:value={errorValue}
  />
</div>
