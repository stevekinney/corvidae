<script lang="ts">
  /*
   * The font stack editor (COR-489): one comma-separated field, first choice first, so a brand
   * font goes at the front by typing it there (UX audit B9: seven boxed rows, each with Move up,
   * Move down and Remove, and a new family added after sans-serif). Only fonts the browser
   * already has are drawn and nothing is fetched or uploaded; a named family this browser cannot
   * find is flagged "environment-dependent" under the field, and `environmentDependentFamilies`
   * is the same hook the export and report surfaces use.
   */
  import { Textarea } from '@lostgradient/cinder';
  import { untrack } from 'svelte';

  import {
    browserFontProbe,
    ENVIRONMENT_DEPENDENT_NOTICE,
    isGenericFamily,
    type FontProbe,
  } from './theme-font-availability.ts';
  import type { FieldErrors, FoundationFields } from './theme-foundation-values.ts';

  type Stack = Extract<FoundationFields, { kind: 'fontFamily' }>;

  type Props = {
    fields: Stack;
    errors: FieldErrors;
    idBase: string;
    label: (part: string) => string;
    disabled: boolean;
    onchange: (next: Stack) => void;
    onenter: () => void;
    probe?: FontProbe;
  };
  let {
    fields,
    errors,
    idBase,
    label,
    disabled,
    onchange,
    onenter,
    probe = browserFontProbe(),
  }: Props = $props();

  /** The families as a person types them: names separated by commas, quotes optional. */
  const textOf = (families: readonly string[]): string => families.join(', ');
  const familiesOf = (text: string): string[] =>
    text
      .split(',')
      .map((part) =>
        part
          .trim()
          .replace(/^(["'])(.*)\1$/, '$2')
          .trim(),
      )
      .filter((part) => part !== '');

  // The field keeps what was typed, a trailing comma included; it is rewritten only when the
  // families change from outside it (Discard, Reset, another token).
  let text = $state(untrack(() => textOf(fields.families)));
  $effect.pre(() => {
    const families = fields.families;
    if (textOf(familiesOf(untrack(() => text))) !== textOf(families)) text = textOf(families);
  });

  const error = $derived(
    errors['families'] ??
      Object.entries(errors).find(([key]) => key.startsWith('family-'))?.[1] ??
      undefined,
  );
  const missing = $derived(
    fields.families.filter((family) => !isGenericFamily(family) && !probe(family)),
  );

  // Enter applies, as in every other field of the editor; a family list never needs a new line.
  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      onenter();
    }
  }
</script>

<div class="stack" role="group" aria-label={label('font stack')}>
  <div onkeydown={keydown} role="presentation">
    <Textarea
      id={`${idBase}-families`}
      rows={2}
      label={label('font families')}
      description="In order of preference, separated by commas. The first one this device has is used; end with a generic name such as sans-serif."
      autocomplete="off"
      spellcheck={false}
      {disabled}
      value={text}
      {...error === undefined ? {} : { error }}
      oninput={(event) => {
        text = event.currentTarget.value;
        onchange({ ...fields, families: familiesOf(text) });
      }}
    />
  </div>
  {#each missing as family (family)}
    <p class="stack__notice" data-testid="environment-dependent">
      <strong>{family}</strong>: {ENVIRONMENT_DEPENDENT_NOTICE}
    </p>
  {/each}
</div>

<style>
  .stack {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  .stack__notice {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
</style>
