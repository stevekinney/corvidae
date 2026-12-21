<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';

  const SOURCE = '## Title\n\n- first\n- second';

  let widthValue = $state(SOURCE);
  let narrowValue = $state('');
  let plain = $state(SOURCE);
  let attributed = $state('word');
  let fenced = $state('word');
  let doubled = $state('word');
  let disabledValue = $state('word');
  let readonlyValue = $state('word');
  let requiredValue = $state('');
  let fieldsetDisabled = $state(true);
  let submissions = $state(0);
  let submitted = $state('');

  function record(event: SubmitEvent): void {
    event.preventDefault();
    submissions += 1;
    submitted = JSON.stringify(
      new FormData(event.currentTarget as HTMLFormElement).getAll('notes'),
    );
  }
</script>

<div class="fixture-markdown-field-320">
  <MarkdownField id="wide" label="Release notes" bind:value={widthValue} />
</div>
<div class="fixture-markdown-field-240">
  <MarkdownField id="narrow" label="Narrow notes" bind:value={narrowValue} />
</div>

<form id="plain-form">
  <MarkdownField id="plain" name="notes" label="Plain" bind:value={plain} />
  <button type="reset">Reset</button>
</form>

<form id="attributed-form"></form>
<MarkdownField
  id="attributed"
  name="notes"
  form="attributed-form"
  label="Attributed"
  bind:value={attributed}
/>

<form id="fieldset-form">
  <fieldset disabled={fieldsetDisabled}>
    <MarkdownField id="fenced" name="notes" label="Fenced" required bind:value={fenced} />
  </fieldset>
  <button type="button" data-testid="enable" onclick={() => (fieldsetDisabled = false)}>
    Enable
  </button>
</form>

<form id="doubled-form">
  <input type="hidden" name="notes" value="other" />
  <MarkdownField id="doubled" name="notes" label="Doubled" bind:value={doubled} />
</form>

<form id="disabled-form">
  <MarkdownField
    id="disabled"
    name="notes"
    label="Disabled"
    disabled
    required
    bind:value={disabledValue}
  />
</form>

<form id="readonly-form">
  <MarkdownField
    id="readonly"
    name="notes"
    label="Read only"
    readonly
    required
    bind:value={readonlyValue}
  />
</form>

<form id="required-form" onsubmit={record}>
  <MarkdownField id="required" name="notes" label="Required" required bind:value={requiredValue} />
  <button type="submit">Save</button>
  <output data-testid="submissions">{submissions}</output>
  <output data-testid="submitted">{submitted}</output>
</form>

<style>
  .fixture-markdown-field-320 {
    inline-size: 20rem;
  }
  .fixture-markdown-field-240 {
    inline-size: 15rem;
  }
</style>
