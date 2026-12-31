<script lang="ts">
  import {
    Button,
    ConfirmDialog,
    FormField,
    Modal,
    SearchField,
    Textarea,
  } from '@lostgradient/cinder';
  import { MarkdownField, type MarkdownFieldProps } from '@lostgradient/editor';

  const SOURCE = '## Title\n\n- first\n- second';
  // `assertion` is the fields the specs drive; `states` is every state at rest in one viewport;
  // `suppressed` is the toolbar and image options; a button lets remote images load, as a control.
  // `sheet` is a form in a Modal: what Escape closes, what is submitted, and the key and name props.
  const fixture = new URLSearchParams(globalThis.location.search).get('fixture');
  const showsStates = fixture === 'states';
  const showsOptions = fixture === 'suppressed';
  const showsSheet = fixture === 'sheet';
  // `locked` is dialogs that take no Escape, around controls that use the key themselves.
  const showsLocked = fixture === 'locked';
  let keptOpen = $state(false);
  let busyOpen = $state(false);
  // `loading` is stored values whose writing differs from them, and pages that set one again.
  const showsLoading = fixture === 'loading';

  const loadingIds = ['emptied', 'ended', 'spelled', 'newlined'] as const;
  let loading = $state({
    emptied: 'one\n\n<br />\n\ntwo\n',
    ended: 'one\n',
    spelled: '- a',
    newlined: 'word',
  });
  let reports = $state<Record<string, string[]>>({});
  function report(id: (typeof loadingIds)[number], next: string): void {
    reports[id] = [...(reports[id] ?? []), next];
    loading[id] = next;
    // This page stores a final newline, and hands the stored text back afterwards, as a save does.
    // In the same task the editor would take it for its own report.
    if (id === 'newlined') setTimeout(() => (loading.newlined = `${next}\n`));
  }

  const BUTTON_NAMES: NonNullable<MarkdownFieldProps['toolbarButtonLabels']> = {
    'block-type': 'Style',
    bold: 'Heavy',
    link: 'Add link',
    'bullet-list': 'Bulleted',
  };
  let sheetOpen = $state(false);
  let lockedOpen = $state(false);
  // Search inputs their page empties on Escape, at once and a task later.
  let stateQuery = $state('');
  let timedQuery = $state('');
  let sheetBody = $state('');
  let sheetSubmitted = $state<string[]>([]);

  /** Command or Control with Enter saves, and so does Shift with Enter. */
  function saveOnEnter(event: KeyboardEvent): boolean {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey || event.shiftKey)) return false;
    (document.getElementById('sheet-form') as HTMLFormElement).requestSubmit();
    return true;
  }

  function recordSheet(event: SubmitEvent): void {
    event.preventDefault();
    const [body] = new FormData(event.currentTarget as HTMLFormElement).getAll('body');
    sheetSubmitted = [...sheetSubmitted, String(body)];
  }

  let loadsImages = $state(false);
  let initialImage = $state('Before ![A cat](https://images.example/value.png) after.');
  let receivedImages = $state('');

  let requiredForm = $state<HTMLFormElement>();

  // The required message exists only after a refused submission, so the states page makes one as
  // soon as the editor is ready, then drops the focus the refusal took.
  $effect(() => {
    const form = requiredForm;
    if (!form) return;
    let observer: MutationObserver | undefined;
    const refuse = () => {
      if (!form.querySelector('.markdown-editor-wrapper[data-ready="true"]')) return;
      observer?.disconnect();
      form.requestSubmit();
      (document.activeElement as HTMLElement | null)?.blur();
    };
    observer = new MutationObserver(refuse);
    observer.observe(form, { subtree: true, attributes: true, attributeFilter: ['data-ready'] });
    refuse();
    return () => observer?.disconnect();
  });

  let widthValue = $state(SOURCE);
  let narrowValue = $state('');
  let plain = $state(SOURCE);
  let attributed = $state('word');
  let fenced = $state('');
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

{#if showsSheet}
  <Button onclick={() => (sheetOpen = true)}>Open sheet</Button>
  <Button onclick={() => (lockedOpen = true)}>Open locked sheet</Button>
  <Modal bind:open={sheetOpen} title="Capture">
    <form id="sheet-form" onsubmit={recordSheet}>
      <MarkdownField
        id="sheet-body"
        name="body"
        label="Body"
        bind:value={sheetBody}
        onBeforeKeyDown={saveOnEnter}
        toolbarButtonLabels={BUTTON_NAMES}
      />
    </form>
    <output data-testid="sheet-value">{JSON.stringify(sheetBody)}</output>
    <output data-testid="sheet-submitted">{JSON.stringify(sheetSubmitted)}</output>
  </Modal>
  <Modal bind:open={lockedOpen} title="Locked" dismissOnEscape={false}>
    <MarkdownField id="locked-body" label="Kept open" />
  </Modal>
{:else if showsLocked}
  {#snippet controls()}
    <select aria-label="Choose" class="fixture-markdown-field-select">
      <option>One</option>
      <option>Two</option>
    </select>
    <input type="search" aria-label="Native search" />
    <SearchField id="locked-search" aria-label="Find" />
    <input
      type="search"
      aria-label="State search"
      bind:value={stateQuery}
      onkeydown={(event) => {
        if (event.key === 'Escape') stateQuery = '';
      }}
    />
    <input
      type="search"
      aria-label="Timed search"
      bind:value={timedQuery}
      onkeydown={(event) => {
        if (event.key === 'Escape') setTimeout(() => (timedQuery = ''));
      }}
    />
  {/snippet}
  <Button onclick={() => (keptOpen = true)}>Open kept</Button>
  <Button onclick={() => (busyOpen = true)}>Open busy</Button>
  <Modal bind:open={keptOpen} title="Kept" dismissOnEscape={false}>
    {@render controls()}
  </Modal>
  <ConfirmDialog
    bind:open={busyOpen}
    title="Busy"
    confirmLabel="Remove"
    busy
    options={controls}
    onConfirm={() => {}}
  />
{:else if showsLoading}
  {#each loadingIds as id (id)}
    <form id="{id}-form">
      <MarkdownField
        {id}
        name="notes"
        label={id}
        value={loading[id]}
        onValueChange={(next) => report(id, next)}
      />
    </form>
    <output data-testid="{id}-value">{JSON.stringify(loading[id])}</output>
    <output data-testid="{id}-reports">{JSON.stringify(reports[id] ?? [])}</output>
  {/each}
  <button type="button" onclick={() => (loading.spelled = '* a')}>Respell</button>
  <button type="button" onclick={() => (loading.spelled = 'new')}>Replace</button>
{:else if showsOptions}
  <div class="fixture-markdown-field-options">
    <MarkdownField
      id="held"
      label="Capture"
      bind:value={initialImage}
      toolbarButtons={['bold', 'italic', 'link', 'bullet-list']}
      toolbarLabel="Formatting"
      suppressRemoteImages={!loadsImages}
    />
    <button type="button" onclick={() => (loadsImages = true)}>Load remote images</button>
    <button
      type="button"
      onclick={() => (initialImage = '![Later](https://images.example/later.png)')}
    >
      Set later
    </button>
    <MarkdownField
      id="received"
      label="Received"
      bind:value={receivedImages}
      suppressRemoteImages={!loadsImages}
    />
    <output data-testid="received-value">{receivedImages}</output>
  </div>
{:else if showsStates}
  <div class="fixture-markdown-field-states">
    <form bind:this={requiredForm} onsubmit={(event) => event.preventDefault()}>
      <MarkdownField id="state-required" name="notes" label="Required" required rows={1} />
    </form>
    <FormField
      id="state-error"
      label="Error"
      description="Markdown is supported."
      error="A summary is required."
    >
      <MarkdownField id="state-error" value="Too short." rows={1} />
    </FormField>
    <MarkdownField id="state-disabled" label="Disabled" value="Kept as given." disabled rows={1} />
    <MarkdownField id="state-readonly" label="Read only" value={SOURCE} readonly rows={1} />
    <MarkdownField
      id="state-hidden"
      label="Toolbar hidden"
      value="Formatting is put away."
      toolbarVisible={false}
      rows={1}
    />
  </div>
  <!-- What a Cinder text field draws in the same states, for the spec to compare against. -->
  <div class="fixture-markdown-field-references">
    <Textarea id="reference-rest" label="Reference" />
    <Textarea id="reference-invalid" label="Reference invalid" error="Invalid." />
    <Textarea id="reference-disabled" label="Reference disabled" disabled />
    <Textarea id="reference-readonly" label="Reference read only" value="Kept." readonly />
  </div>
{:else}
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
    <MarkdownField
      id="required"
      name="notes"
      label="Required"
      required
      bind:value={requiredValue}
    />
    <button type="submit">Save</button>
    <output data-testid="submissions">{submissions}</output>
    <output data-testid="submitted">{submitted}</output>
  </form>
{/if}

<style>
  /* A select whose list is the page's own, which sends it the keys. */
  .fixture-markdown-field-select,
  .fixture-markdown-field-select::picker(select) {
    appearance: base-select;
  }
  .fixture-markdown-field-states {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(18rem, 100%), 1fr));
    align-items: start;
    gap: var(--cinder-space-3);
  }
  .fixture-markdown-field-references {
    margin-block-start: 100vh;
  }
  .fixture-markdown-field-320 {
    inline-size: 20rem;
  }
  .fixture-markdown-field-240 {
    inline-size: 15rem;
  }
</style>
