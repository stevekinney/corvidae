<script lang="ts" module>
  export const title = 'Filled appearance';
  export const description =
    'Autocomplete passes the shared Input appearance through to its editable field.';
</script>

<script lang="ts">
  import { Autocomplete } from '@lostgradient/cinder';

  let value = $state('');
  const suggestions = [{ value: 'Denver' }, { value: 'Detroit' }];
</script>

<div style="max-inline-size: 24rem;">
  <Autocomplete
    id="city"
    label="City"
    placeholder="Start typing a city"
    appearance="filled"
    suggestionSource={(query: string) => suggestions.filter((item) => item.value.startsWith(query))}
    bind:value
  />
</div>
