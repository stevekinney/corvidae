<!--
  Every Cinder control that takes a field `name`, for `named-controls-axe.playwright.ts` (COR-3744):
  as served, disabled, and in an error state. Several serve a native control that mounting replaces.
  `SegmentedControl` has its own page, `named-segmented-control.svelte`.
-->
<script lang="ts">
  import {
    Checkbox,
    CodeEditor,
    ColorField,
    ColorPicker,
    Combobox,
    DatePicker,
    DateRangeField,
    DurationField,
    FileUpload,
    FormField,
    Input,
    JsonEditor,
    MultiSelect,
    NumberInput,
    PhoneInput,
    PinInput,
    RadioGroup,
    Rating,
    SearchField,
    Select,
    Slider,
    TagInput,
    Textarea,
    TimeField,
    Toggle,
  } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  const options = [
    { value: 'free', label: 'Free' },
    { value: 'pro', label: 'Pro' },
  ];
  const items = [
    { id: 'apple', label: 'Apple' },
    { id: 'banana', label: 'Banana' },
  ];
  const states = [
    { state: 'plain', disabled: false, problem: {} },
    { state: 'disabled', disabled: true, problem: {} },
    { state: 'error', disabled: false, problem: { error: 'Choose another.' } },
  ];
</script>

{#snippet control(id: string, state: string, content: Snippet<[string]>)}
  <div data-control={id} data-state={state}>{@render content(`${id}-${state}`)}</div>
{/snippet}

<main>
  <h1>Named controls</h1>
  {#each states as { state, disabled, problem } (state)}
    {#snippet checkbox(id: string)}
      <Checkbox {id} name={id} label="Checkbox {state}" checked {disabled} {...problem} />
    {/snippet}
    {#snippet toggle(id: string)}
      <Toggle {id} name={id} label="Toggle {state}" checked {disabled} />
    {/snippet}
    {#snippet input(id: string)}
      <Input {id} name={id} label="Input {state}" value="a" {disabled} {...problem} />
    {/snippet}
    {#snippet textarea(id: string)}
      <Textarea {id} name={id} label="Textarea {state}" value="a" {disabled} {...problem} />
    {/snippet}
    {#snippet searchField(id: string)}
      <SearchField {id} name={id} aria-label="Search {state}" value="a" {disabled} />
    {/snippet}
    {#snippet numberInput(id: string)}
      <NumberInput {id} name={id} label="Number {state}" value={1} {disabled} {...problem} />
    {/snippet}
    {#snippet durationField(id: string)}
      <DurationField
        {id}
        name={id}
        label="Duration {state}"
        value={90000}
        {disabled}
        {...problem}
      />
    {/snippet}
    {#snippet phoneInput(id: string)}
      <PhoneInput
        {id}
        name={id}
        label="Phone {state}"
        value="+15555550100"
        {disabled}
        {...problem}
      />
    {/snippet}
    {#snippet pinInput(id: string)}
      <PinInput {id} name={id} label="Code {state}" value="123456" {disabled} {...problem} />
    {/snippet}
    {#snippet datePicker(id: string)}
      <DatePicker {id} name={id} label="Date {state}" value="2026-06-29" {disabled} {...problem} />
    {/snippet}
    {#snippet dateRangeField(id: string)}
      <DateRangeField {id} name={id} label="Dates {state}" {disabled} {...problem} />
    {/snippet}
    {#snippet timeField(id: string)}
      <TimeField {id} name={id} label="Time {state}" value="09:30" {disabled} {...problem} />
    {/snippet}
    {#snippet colorField(id: string)}
      <FormField {id} label="Color {state}" {...problem}>
        <ColorField {id} name={id} value="#3366ff" {disabled} />
      </FormField>
    {/snippet}
    {#snippet colorPicker(id: string)}
      <ColorPicker name={id} label="Picker {state}" value="#3366ff" {disabled} />
    {/snippet}
    {#snippet select(id: string)}
      <Select
        {id}
        name={id}
        label="Select {state}"
        {options}
        value="free"
        {disabled}
        {...problem}
      />
    {/snippet}
    {#snippet combobox(id: string)}
      <Combobox
        {id}
        name={id}
        label="Combobox {state}"
        {options}
        value="pro"
        {disabled}
        {...problem}
      />
    {/snippet}
    {#snippet multiSelect(id: string)}
      <MultiSelect
        {id}
        name={id}
        label="Several {state}"
        {items}
        selectedIds={['banana']}
        {disabled}
        {...problem}
      />
    {/snippet}
    {#snippet radioGroup(id: string)}
      <RadioGroup name={id} label="Radios {state}" value="us" {disabled} {...problem}>
        <RadioGroup.Option id="{id}-us" value="us" label="United States" />
        <RadioGroup.Option id="{id}-eu" value="eu" label="European Union" />
      </RadioGroup>
    {/snippet}
    {#snippet rating(id: string)}
      <Rating {id} name={id} label="Rating {state}" value={3} {disabled} />
    {/snippet}
    {#snippet slider(id: string)}
      <Slider name={id} label="Slider {state}" value={40} {disabled} />
    {/snippet}
    {#snippet tagInput(id: string)}
      <FormField {id} label="Tags {state}" {...problem}>
        <TagInput name={id} value={['one']} {disabled} />
      </FormField>
    {/snippet}
    {#snippet fileUpload(id: string)}
      <FormField {id} label="File {state}" {...problem}>
        <FileUpload {id} name={id} {disabled} />
      </FormField>
    {/snippet}
    {#snippet codeEditor(id: string)}
      <CodeEditor {id} name={id} label="Source {state}" value="a" {disabled} />
    {/snippet}
    {#snippet jsonEditor(id: string)}
      <JsonEditor {id} name={id} label="JSON {state}" value={'{}'} {disabled} />
    {/snippet}

    {@render control('checkbox', state, checkbox)}
    {@render control('toggle', state, toggle)}
    {@render control('input', state, input)}
    {@render control('textarea', state, textarea)}
    {@render control('search-field', state, searchField)}
    {@render control('number-input', state, numberInput)}
    {@render control('duration-field', state, durationField)}
    {@render control('phone-input', state, phoneInput)}
    {@render control('pin-input', state, pinInput)}
    {@render control('date-picker', state, datePicker)}
    {@render control('date-range-field', state, dateRangeField)}
    {@render control('time-field', state, timeField)}
    {@render control('color-field', state, colorField)}
    {@render control('color-picker', state, colorPicker)}
    {@render control('select', state, select)}
    {@render control('combobox', state, combobox)}
    {@render control('multi-select', state, multiSelect)}
    {@render control('radio-group', state, radioGroup)}
    {@render control('rating', state, rating)}
    {@render control('slider', state, slider)}
    {@render control('tag-input', state, tagInput)}
    {@render control('file-upload', state, fileUpload)}
    {@render control('code-editor', state, codeEditor)}
    {@render control('json-editor', state, jsonEditor)}
  {/each}
</main>
