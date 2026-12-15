<script lang="ts" module>
  export const title = 'Description list editable properties';
  export const description =
    'A detail page property group: label and value columns, each value opening its own control in place, with unset values reading "Not set".';
</script>

<script lang="ts">
  import {
    DatePicker,
    DescriptionList,
    DurationField,
    Select,
    type DescriptionListItem,
  } from '@lostgradient/cinder';

  const contexts = [
    { value: 'home', label: '@Home' },
    { value: 'computer', label: '@Computer' },
    { value: 'errands', label: '@Errands' },
  ];
  const energies = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ];

  let context = $state<string | undefined>('computer');
  let energy = $state<string | undefined>();
  /** Milliseconds, as `DurationField` reports them. */
  let duration = $state<number | null>(25 * 60_000);
  let due = $state<string | undefined>('2026-12-18');
  let start = $state<string | undefined>();
  let reminder = $state<string | undefined>();

  const labelFor = (options: { value: string; label: string }[], value: string | undefined) =>
    options.find((option) => option.value === value)?.label;

  const items = $derived<DescriptionListItem[]>([
    {
      term: 'Context',
      definition: { type: 'editable', value: labelFor(contexts, context), editor: contextEditor },
    },
    {
      term: 'Time',
      definition: {
        type: 'editable',
        value: duration === null ? undefined : `${duration / 60_000} min`,
        editor: timeEditor,
      },
    },
    {
      term: 'Energy',
      definition: { type: 'editable', value: labelFor(energies, energy), editor: energyEditor },
    },
    { term: 'Due', definition: { type: 'editable', value: due, editor: dueEditor } },
    {
      term: 'Start',
      definition: { type: 'editable', value: start, emptyLabel: 'Add', editor: startEditor },
    },
    { term: 'Reminder', definition: { type: 'editable', value: reminder, editor: reminderEditor } },
  ]);
</script>

{#snippet contextEditor({ close }: { close: () => void })}
  <Select
    id="property-context"
    label="Context"
    options={contexts}
    {...context === undefined ? {} : { value: context }}
    size="sm"
    onValueChange={(next) => {
      context = next;
      close();
    }}
  />
{/snippet}

{#snippet energyEditor({ close }: { close: () => void })}
  <Select
    id="property-energy"
    label="Energy"
    options={energies}
    {...energy === undefined ? {} : { value: energy }}
    size="sm"
    onValueChange={(next) => {
      energy = next;
      close();
    }}
  />
{/snippet}

{#snippet timeEditor({ close }: { close: () => void })}
  <DurationField
    id="property-time"
    label="Time"
    value={duration}
    units={[
      { value: 'min', label: 'min', milliseconds: 60_000 },
      { value: 'h', label: 'h', milliseconds: 3_600_000 },
    ]}
    size="sm"
    onValueChange={(next) => (duration = next)}
    onblur={close}
  />
{/snippet}

{#snippet dueEditor({ close }: { close: () => void })}
  <DatePicker
    id="property-due"
    label="Due"
    value={due}
    onValueChange={(next) => {
      due = next;
      close();
    }}
  />
{/snippet}

{#snippet startEditor({ close }: { close: () => void })}
  <DatePicker
    id="property-start"
    label="Start"
    value={start}
    onValueChange={(next) => {
      start = next;
      close();
    }}
  />
{/snippet}

{#snippet reminderEditor({ close }: { close: () => void })}
  <DatePicker
    id="property-reminder"
    label="Reminder"
    granularity="minute"
    value={reminder}
    onValueChange={(next) => {
      reminder = next;
      close();
    }}
  />
{/snippet}

<DescriptionList {items} variant="fields" />
