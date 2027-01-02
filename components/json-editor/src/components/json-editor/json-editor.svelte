<script lang="ts" module>
  export type { JsonEditorProps } from './json-editor.types.ts';

  // Kept once fetched, as CodeEditor keeps its runtime: importing a loaded module again still waits
  // for a turn of the event loop.
  let enhancementChunk: Promise<typeof import('./json-editor-enhancement.ts')> | undefined;
</script>

<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Check from '@lucide/svelte/icons/check';
  import Lock from '@lucide/svelte/icons/lock';
  import Braces from '@lucide/svelte/icons/braces';
  import { untrack } from 'svelte';
  import CodeEditor from '@lostgradient/code-editor/components/code-editor/code-editor.svelte';
  import { setCodeEditorHost } from '@lostgradient/code-editor/components/code-editor/code-editor-host.ts';
  import type { CodeEditorProps } from '@lostgradient/code-editor/components/code-editor/code-editor.types.ts';
  import { composeDescribedBy } from '@lostgradient/foundation/_internal/field-control.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import { formatJson, isBlankJson } from './json-editor-format.ts';
  import { locateJsonProblem } from './json-editor-problem.ts';
  import type { JsonEditorProps } from './json-editor.types.ts';
  import './json-editor.css';

  let {
    id,
    value,
    label,
    description,
    error,
    rows = 8,
    validFeedbackVisible = true,
    statusLabel,
    invalidStatusLabel,
    parserStopVisible = false,
    diagnostics,
    example = '{ "key": "value" }',
    schema,
    required = false,
    placeholder,
    disabled = false,
    readonly = false,
    onValueChange,
    class: className,
    autofocus = false,
    wrap,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    ...rest
  }: JsonEditorProps = $props();

  let draftValue = $state(untrack(() => value));
  let previousValue = untrack(() => value);
  let codeEditor: CodeEditor | undefined = $state();
  // The mounted CodeMirror view. It stays undefined until the editor has loaded, and for good if a
  // chunk fails to load, and the textarea serves meanwhile.
  let view: EditorView | undefined = $state.raw();
  // The JSON language, completion and Format keys, in a chunk of their own.
  let enhancement: typeof import('./json-editor-enhancement.ts') | undefined = $state.raw();

  $effect(() => {
    if (value === previousValue) return;
    previousValue = value;
    draftValue = value;
  });

  let loading: Promise<void> | undefined = $state.raw();

  $effect(() => {
    const load = async (): Promise<void> => {
      enhancement = await (enhancementChunk ??= import('./json-editor-enhancement.ts').catch(
        (failure: unknown) => {
          enhancementChunk = undefined;
          throw failure;
        },
      ));
    };
    const started = load();
    // CodeEditor keeps the textarea when this fails; it may also unmount before it looks.
    started.catch(() => undefined);
    loading = started;
  });

  const extensions = $derived(enhancement?.jsonEditorExtensions(schema));

  const descriptionId = $derived(description ? `${id}-description` : undefined);
  const externalError = $derived(error || undefined);
  const blank = $derived(isBlankJson(draftValue));
  // An empty optional field is valid and reads "Empty": it earns no error and no "Valid JSON."
  const emptyIsValid = $derived(!required && blank);
  // Where the source stops parsing, located by the editor rather than read from an engine message.
  // With an external error the draft is not parsed: the caller has already said what is wrong, and
  // a document too large to accept should not be scanned for nothing.
  const parseProblem = $derived(blank || externalError ? undefined : locateJsonProblem(draftValue));
  const parseIsValid = $derived(blank ? !required : parseProblem === undefined);
  const feedbackIsError = $derived(Boolean(externalError) || !parseIsValid);
  const normalizedConsumerInvalid = $derived(consumerInvalid ?? undefined);
  const consumerMarksInvalid = $derived(
    normalizedConsumerInvalid !== undefined &&
      normalizedConsumerInvalid !== false &&
      normalizedConsumerInvalid !== 'false',
  );
  const parserStopLine = $derived(
    parseProblem ? draftValue.slice(0, parseProblem.parserPosition).split('\n').length : undefined,
  );
  // The lines the editor marks: the line where the source stops parsing, else the caller's lines.
  const problems = $derived(
    parseProblem
      ? [
          {
            line: parseProblem.line,
            message:
              parserStopVisible &&
              parserStopLine !== undefined &&
              parserStopLine > parseProblem.line
                ? `${parseProblem.detail} The parser stopped at line ${parserStopLine}.`
                : parseProblem.detail,
          },
        ]
      : (diagnostics ?? []),
  );
  const status = $derived.by(
    (): { tone: 'muted' | 'success' | 'danger'; text: string; line?: number } | undefined => {
      if (readonly) return { tone: 'muted', text: 'Read only' };
      if (emptyIsValid) return { tone: 'muted', text: 'Empty' };
      if (blank) return { tone: 'danger', text: 'Enter valid JSON' };
      if (externalError) return undefined;
      if (parseProblem) {
        return {
          tone: 'danger',
          text: invalidStatusLabel ?? `Line ${parseProblem.line}: ${parseProblem.summary}`,
          line: parseProblem.line,
        };
      }
      // A document that parses but has a line the caller marked is not "Valid JSON": the status
      // names the first marked line, in the danger tone, and takes the caret to it.
      const firstDiagnostic = diagnostics?.[0];
      if (firstDiagnostic) {
        return {
          tone: 'danger',
          // The text parses, so the parse-failure label does not apply; the caller's own status does.
          text: statusLabel ?? `Line ${firstDiagnostic.line}: ${firstDiagnostic.message}`,
          line: firstDiagnostic.line,
        };
      }
      if (!validFeedbackVisible || consumerMarksInvalid) return undefined;
      return { tone: 'success', text: statusLabel ?? 'Valid JSON' };
    },
  );
  const statusId = $derived(status ? `${id}-status` : undefined);
  const feedbackId = $derived(externalError ? `${id}-feedback` : undefined);
  const describedBy = $derived(
    composeDescribedBy(descriptionId, statusId, feedbackId, consumerDescribedBy),
  );
  // A document that parses but has a line the caller marked is still a problem the person has to
  // fix, so the field reports it (and a form's Save can move focus here) while the status keeps
  // saying what the editor itself knows.
  const hasDiagnostics = $derived((diagnostics?.length ?? 0) > 0);
  const ariaInvalid = $derived(
    feedbackIsError || hasDiagnostics ? 'true' : normalizedConsumerInvalid,
  );
  const placeholderText = $derived(placeholder ?? `e.g. ${example}`);
  // The frame goes red for what the caller says is wrong, a marked line included since it may be
  // below the fold. A parse problem alone is marked at its line.
  const frameInvalid = $derived(
    Boolean(externalError) || consumerMarksInvalid || (!parseProblem && hasDiagnostics),
  );
  // With an external error the draft is not parsed, so Format stays available and simply does
  // nothing for source that is not valid JSON.
  const canFormat = $derived(
    !disabled && !readonly && (externalError ? true : parseIsValid && !blank),
  );

  function formatDraft(): void {
    if (readonly) return;
    if (view) {
      enhancement?.formatJsonDocument(view);
      return;
    }
    const formatted = formatJson(draftValue);
    if (formatted === undefined || formatted === draftValue) return;
    draftValue = formatted;
    onValueChange?.(formatted);
  }

  /**
   * Move the caret to the start of a one-based line and focus the editor, scrolling the line into
   * view. A line past the end goes to the last line. Use it to take a person to a problem the page
   * found, such as when a Save button is pressed over invalid JSON.
   */
  export function focusLine(line: number): void {
    codeEditor?.focusLine(line);
  }

  /**
   * Focus the first marked line: the line where the source stops parsing, else the first line a
   * caller marked through `diagnostics`. While an `error` is set the editor does not mark the
   * parse problem, but this still finds it, so a Save pressed over a field the caller has refused
   * lands at the line to fix. With nothing to point at it focuses the editor.
   */
  export function focusProblem(): void {
    const first = problems[0] ?? (blank ? undefined : locateJsonProblem(draftValue));
    if (first) {
      focusLine(first.line);
    } else {
      codeEditor?.focus();
    }
  }

  setCodeEditorHost({
    classPrefix: 'cinder-json-editor',
    get loading() {
      return loading;
    },
    get extensions() {
      return extensions;
    },
    get toolbar() {
      return actions;
    },
    get message() {
      return feedback;
    },
    get describedBy() {
      return describedBy;
    },
    get ariaInvalid() {
      return ariaInvalid;
    },
    get frameInvalid() {
      return frameInvalid;
    },
    onViewChange: (next) => {
      view = next;
    },
  });

  // One typed object: spreading the caller's textarea attributes among separate props makes a union
  // too complex for the compiler to represent.
  const editorProps: Omit<CodeEditorProps, 'value'> = $derived({
    ...rest,
    id,
    label,
    description,
    rows,
    required,
    disabled,
    readonly,
    autofocus,
    wrap,
    language: 'json',
    placeholder: placeholderText,
    diagnostics: problems.map((problem) => ({ ...problem, severity: 'error' })),
    class: className,
    onValueChange,
  });
</script>

{#snippet statusIcon(tone: 'muted' | 'success' | 'danger')}
  {#if readonly}
    <Lock size={14} aria-hidden="true" />
  {:else if tone === 'success'}
    <Check size={14} aria-hidden="true" />
  {:else if tone === 'danger'}
    <CircleAlert size={14} aria-hidden="true" />
  {/if}
{/snippet}

{#snippet actions()}
  <!-- The status and Format sit in a toolbar row above the code, never over it. They come first in the DOM, so the tab order is the status action, Format, then the
       text. The live region is always mounted, so a status that appears or changes is announced. -->
  <div class="cinder-json-editor__actions">
    <div
      id={statusId}
      class={classNames(
        'cinder-json-editor__status',
        status && `cinder-json-editor__status--${status.tone}`,
      )}
      role="status"
    >
      {#if status}
        {#if status.tone === 'success'}
          <Tooltip text={status.text} describe={false}>
            <span>{@render statusIcon(status.tone)}</span>
          </Tooltip>
        {:else}
          {@render statusIcon(status.tone)}
        {/if}
        {#if status.line !== undefined}
          {const problemLine = $derived(status.line)}
          <button
            type="button"
            class="cinder-json-editor__status-action"
            {disabled}
            onclick={() => focusLine(problemLine)}
          >
            {status.text}
          </button>
        {:else}
          <span
            class={classNames(
              'cinder-json-editor__status-text',
              status.tone === 'success' && 'cinder-sr-only',
            )}>{status.text}</span
          >
        {/if}
      {/if}
    </div>
    {#if !readonly}
      <Tooltip text="Format JSON" describe={false}>
        <Button
          type="button"
          variant="ghost-accent"
          size="sm"
          label="Format"
          iconOnly
          disabled={!canFormat}
          onclick={formatDraft}
        >
          {#snippet leadingIcon()}<Braces />{/snippet}
        </Button>
      </Tooltip>
    {/if}
  </div>
{/snippet}

{#snippet feedback()}
  {#if externalError}
    <p
      id={feedbackId}
      class="cinder-json-editor__feedback cinder-json-editor__feedback--error"
      role="alert"
    >
      <CircleAlert size={14} aria-hidden="true" />
      <span>{externalError}</span>
    </p>
  {/if}
{/snippet}

<!-- Validity lives in the frame's status, in its toolbar row. Only the caller's `error` prop is
     rendered below the field, through the message slot because it carries a glyph FormFieldFrame's
     plain error slot has no room for. -->
<CodeEditor bind:this={codeEditor} bind:value={draftValue} {...editorProps} />
