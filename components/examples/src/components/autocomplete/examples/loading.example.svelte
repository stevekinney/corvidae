<script lang="ts" module>
  export const title = 'Slow source';
  export const description =
    'A source that takes several seconds to answer: the panel shows a loading row for as long as the request is in flight, and typing again cancels it.';
</script>

<script lang="ts">
  import { Autocomplete } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  const cities = [
    { value: 'Austin, Texas', description: 'United States' },
    { value: 'Auckland, New Zealand', description: 'New Zealand' },
    { value: 'Aurora, Colorado', description: 'United States' },
  ];

  let value = $state('');

  async function slowSuggestionSource(query: string, context: { signal: AbortSignal }) {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(resolve, 8000);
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

<div style="max-inline-size: 24rem;">
  <Autocomplete
    id={fieldId}
    label="Departure city"
    placeholder="Type a city"
    suggestionSource={slowSuggestionSource}
    bind:value
  />
</div>
