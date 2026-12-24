<script lang="ts">
  /*
   * The font stack editor (COR-489): one comma-separated field, first choice first, so a brand
   * font goes at the front by typing it there (UX audit B9: seven boxed rows, each with Move up,
   * Move down and Remove, and a new family added after sans-serif). Only fonts the browser
   * already has are drawn, and nothing is fetched or uploaded unless someone loads a family from
   * Google Fonts (UX audit B9). A named family this browser cannot find is flagged
   * "environment-dependent" under the field, with Load from Google Fonts beside it inside the
   * workbench; `environmentDependentFamilies` is the same hook the export and report surfaces use.
   */
  import { Button, Textarea } from '@lostgradient/cinder';

  import { discardIcon, downloadIcon } from './theme-action-icons.svelte';
  import { untrack } from 'svelte';

  import {
    browserFontProbe,
    ENVIRONMENT_DEPENDENT_NOTICE,
    isGenericFamily,
    type FontProbe,
  } from './theme-font-availability.ts';
  import type { FieldErrors, FoundationFields } from './theme-foundation-values.ts';
  import { VERBATIM_FIELD } from './theme-token-edit.ts';
  import { useWebFonts } from './theme-web-fonts-store.svelte.ts';
  import { isGoogleFamilyName } from './theme-web-fonts.ts';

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
  const webFonts = useWebFonts();
  const loading = (family: string): boolean =>
    webFonts?.families.some((loaded) => loaded.toLowerCase() === family.toLowerCase()) ?? false;
  const missing = $derived(
    fields.families.filter(
      (family) => !isGenericFamily(family) && !loading(family) && !probe(family),
    ),
  );
  const fromGoogle = $derived(fields.families.filter((family) => loading(family)));
  // Loading a family only changes what is drawn when it comes before the first one this device
  // has: after system-ui, a missing Segoe UI is never reached, so it gets no Load button.
  const reached = $derived.by(() => {
    const first = fields.families.findIndex(
      (family) => isGenericFamily(family) || loading(family) || probe(family),
    );
    return new Set(first === -1 ? fields.families : fields.families.slice(0, first));
  });

  const WEB_FONT_WORDS = {
    loading: 'is loading from Google Fonts.',
    loaded: 'loads from Google Fonts, here and in the exported CSS.',
    failed: 'didn’t load from Google Fonts. Check the name, or try again when you’re online.',
  } as const;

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
      {...VERBATIM_FIELD}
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
    <div class="stack__row">
      <p class="stack__notice" data-testid="environment-dependent">
        <strong>{family}</strong>: {ENVIRONMENT_DEPENDENT_NOTICE}
      </p>
      {#if webFonts !== null && reached.has(family) && isGoogleFamilyName(family)}
        <Button
          variant="secondary"
          size="sm"
          {disabled}
          onclick={() => webFonts.load(family)}
          data-testid="load-web-font"
          leadingIcon={downloadIcon}
        >
          Load from Google Fonts
        </Button>
      {/if}
    </div>
  {/each}
  {#if webFonts !== null}
    {#each fromGoogle as family (family)}
      <div class="stack__row">
        <p class="stack__notice" data-testid="web-font" role="status">
          <strong>{family}</strong>
          {WEB_FONT_WORDS[webFonts.states[family] ?? 'loading']}
        </p>
        <Button
          label="Stop loading"
          leadingIcon={discardIcon}
          variant="ghost"
          size="sm"
          {disabled}
          onclick={() => webFonts.unload(family)}
        />
      </div>
    {/each}
  {/if}
</div>

<style>
  .stack {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  /* The words, then the action at the row's end; the action wraps under them when narrow. */
  .stack__row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 4px 12px;
  }
  .stack__row .stack__notice {
    flex: 1 1 14rem;
    min-width: 0;
  }
  .stack__notice {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
</style>
