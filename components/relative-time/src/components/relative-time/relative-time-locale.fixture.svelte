<script lang="ts">
  import { setLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';

  import RelativeTime from './relative-time.svelte';

  let { locale, date }: { locale: string; date: string } = $props();

  // The locale is read once, the way a provider sets it for the subtree it wraps.
  // svelte-ignore state_referenced_locally
  setLocaleContext({ locale, direction: undefined });
</script>

<RelativeTime {date} tick={false} />
