<script lang="ts">
  import EventCalendar from './event-calendar.svelte';
  import type { EventCalendarEvent } from './event-calendar.types.ts';

  let {
    initialMonth = '2026-06',
    events = [],
  }: { initialMonth?: string; events?: EventCalendarEvent[] } = $props();

  // svelte-ignore state_referenced_locally
  let month = $state(initialMonth);
</script>

<EventCalendar bind:month today="2026-06-17" {events} />
<output data-testid="bound-month">{month}</output>
