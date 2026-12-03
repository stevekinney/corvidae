<script lang="ts">
  import { DurationField, PhoneInput, ScheduleBuilder, Select } from '@lostgradient/cinder';

  const options = [
    { value: 'alpha', label: 'Alpha' },
    { value: 'beta', label: 'Beta' },
  ];
  const presentations = ['native', 'listbox'] as const;
  const sizes = ['md', 'lg'] as const;
</script>

<div class="column" data-testid="select-column">
  {#each presentations as presentation (presentation)}
    {#each sizes as size (size)}
      <div data-testid="{presentation}-{size}">
        <Select
          id="touch-{presentation}-{size}"
          label="{presentation} {size}"
          labelVisible={false}
          {presentation}
          {size}
          {options}
          value="alpha"
        />
      </div>
    {/each}
  {/each}

  <!-- The controls a Select shares a row with: it keeps the other half's height there. -->
  <div data-testid="phone">
    <PhoneInput id="touch-phone" label="Phone number" />
  </div>
  <div data-testid="duration">
    <DurationField id="touch-duration" label="Time limit" />
  </div>
  <div data-testid="schedule">
    <ScheduleBuilder value={{ every: { unit: 'hours', count: 2 }, timeZone: 'UTC' }} />
  </div>
</div>

<style>
  /* Rows far enough apart that no hit area reaches into its neighbour. */
  .column {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--cinder-space-8);
    padding-block: var(--cinder-space-8);
  }
</style>
