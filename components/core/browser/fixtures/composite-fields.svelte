<!--
  Combobox, MultiSelect, TagInput, PinInput and PhoneInput in two native forms, one empty and one
  prefilled (COR-3460). It reads no browser global, so `unhydrated-composite-fields.playwright.ts`
  renders this file on the server and serves the HTML without scripts, and the fixture host mounts it
  for the hydrated case.
-->
<script lang="ts">
  import { Combobox, MultiSelect, PhoneInput, PinInput, TagInput } from '@lostgradient/cinder';

  const fruits = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
  ];
  const tools = [
    { id: 'saw', label: 'Saw' },
    { id: 'drill', label: 'Drill' },
  ];
  const forms = [
    { kind: 'empty', fruit: '', tools: [], tags: [], code: '', phone: '' },
    {
      kind: 'prefilled',
      fruit: 'banana',
      tools: ['saw'],
      tags: ['svelte'],
      code: '123456',
      phone: '+442079460958',
    },
  ];
</script>

<form id="required-pin">
  <PinInput id="required-code" name="required-code" label="Required code" required />
</form>

<PinInput id="long-code" label="Twelve characters" length={12} value="123456789012" />

{#each forms as form (form.kind)}
  <form
    id="composite-{form.kind}"
    action="/server-rendered/composite-fields/{form.kind}"
    method="post"
  >
    <div data-field="combobox">
      <Combobox
        id="{form.kind}-fruit"
        name="fruit"
        label="Fruit"
        options={fruits}
        value={form.fruit}
      />
    </div>
    <div data-field="multi-select">
      <MultiSelect
        id="{form.kind}-tools"
        name="tool"
        label="Tools"
        items={tools}
        selectedIds={form.tools}
      />
    </div>
    <div data-field="tag-input">
      <TagInput id="{form.kind}-tags" name="tag" aria-label="Topics" value={form.tags} />
    </div>
    <div data-field="pin-input">
      <PinInput id="{form.kind}-code" name="code" label="Code" value={form.code} />
    </div>
    <div data-field="phone-input">
      <PhoneInput
        id="{form.kind}-phone"
        name="phone"
        label="Phone"
        countries={['US', 'GB']}
        locale="en-US"
        value={form.phone}
      />
    </div>
    <button type="submit">Send {form.kind}</button>
  </form>
{/each}
