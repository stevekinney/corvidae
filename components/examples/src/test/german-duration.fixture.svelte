<script lang="ts">
  import DurationField from '../../../duration-field/src/components/duration-field/duration-field.svelte';
  import LocaleProvider from '../../../locale-provider/src/components/locale-provider/locale-provider.svelte';

  let value = $state<number | null>(60_000);
</script>

<LocaleProvider locale="de-DE">
  <DurationField id="f" label="Delay" bind:value />
</LocaleProvider>
<output>{value}</output>
