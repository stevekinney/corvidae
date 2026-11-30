<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';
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
