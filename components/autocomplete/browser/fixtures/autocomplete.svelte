<script lang="ts">
  import { default as Autocomplete } from '@lostgradient/autocomplete/components/autocomplete/index.ts';

  const cities = [
    { value: 'Austin, Texas', description: 'United States' },
    { value: 'Auckland, New Zealand', description: 'New Zealand' },
    { value: 'Aurora, Colorado', description: 'United States' },
    { value: 'Berlin, Germany', description: 'Germany' },
    { value: 'Bristol, England', description: 'United Kingdom' },
  ];

  let value = $state('');

  async function suggestionSource(query: string, context: { signal: AbortSignal }) {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(resolve, 350);
      context.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timeout);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true },
      );
    });

    return cities.filter((city) => city.value.toLowerCase().includes(query.toLowerCase()));
  }
</script>

<section data-density="comfortable">
  <Autocomplete
    id="field"
    label="Destination city"
    placeholder="Type a city"
    appearance="filled"
    {suggestionSource}
    bind:value
  />
</section>
