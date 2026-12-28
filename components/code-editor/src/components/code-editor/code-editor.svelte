<script lang="ts" module>
  export type { CodeEditorProps } from './code-editor.types.ts';
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { composeDescribedBy } from '@lostgradient/foundation/_internal/field-control.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import { phoneViewport } from '@lostgradient/foundation/_internal/phone-viewport.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { minimalChange, normalizeLineBreaks } from './code-editor-change.ts';
  import { getCodeEditorHost } from './code-editor-host.ts';
  import { codeEditorLoaders, languageLoaders } from './code-editor-loaders.ts';
  import type { CodeEditorDynamicOptions, CodeEditorHandle } from './code-editor-runtime.ts';
  import type { CodeEditorProps } from './code-editor.types.ts';
  import '@lostgradient/foundation/components/_input-frame.css';
  import './code-editor.css';

  let {
    id,
    value = $bindable(''),
    label,
    language = 'text',
    description,
    rows = 8,
    disabled = false,
    readonly = false,
    required = false,
    placeholder,
    wrap,
    diagnostics,
    tabIndents = false,
    autofocus = false,
    onValueChange,
    class: className,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    ...rest
  }: CodeEditorProps = $props();

  const host = getCodeEditorHost();

  // Server HTML can be edited before Cinder hydrates it. This runs before hydration touches the
  // textarea, so it reads what the person typed there; only a server-rendered textarea carries
  // the marker.
  const found = typeof document === 'undefined' ? null : document.getElementById(untrack(() => id));
  const served =
    found?.tagName === 'TEXTAREA' && found.hasAttribute('data-cinder-server')
      ? (found as HTMLTextAreaElement)
      : undefined;
  const initialValue = served?.defaultValue ?? untrack(() => value);
  const editedBeforeHydration =
    served && served.value !== served.defaultValue ? served.value : undefined;
  // The HTML parser drops a newline that opens a textarea, so server HTML doubles it.
  const isServer = typeof window === 'undefined';
  // The textarea holds every line break as one newline, so it is given them that way.
  const textareaValue = $derived(normalizeLineBreaks(value));
  const markupValue = $derived(
    isServer && textareaValue.startsWith('\n') ? `\n${textareaValue}` : textareaValue,
  );

  let textareaNode: HTMLTextAreaElement | undefined = $state();
  let editorHostNode: HTMLElement | undefined = $state();
  // The mounted CodeMirror view. It stays undefined during server rendering, until the editor
  // chunk has loaded, and for good if a chunk fails to load, and the textarea serves meanwhile.
  let editorHandle: CodeEditorHandle | undefined = $state.raw();
  let resetSyncTimeout: ReturnType<typeof setTimeout> | undefined;
  // Below 640px a long line wraps instead of scrolling sideways, unless `wrap` says otherwise.
  const wrapsLines = $derived(wrap === undefined ? phoneViewport.current : wrap !== 'off');

  onMount(() => {
    // Hydration removes the server's text child, which is the textarea's reset value.
    if (textareaNode && rest.defaultValue === undefined) textareaNode.defaultValue = initialValue;
    if (editedBeforeHydration !== undefined) commit(editedBeforeHydration);
  });

  function commit(next: string): void {
    value = next;
    onValueChange?.(next);
  }

  // An outside change replaces only what differs, so the textarea keeps its cursor as the editor
  // does. It runs before Svelte writes `value`, which then finds nothing to change.
  $effect.pre(() => {
    const next = textareaValue;
    const textarea = untrack(() => textareaNode);
    if (!textarea) return;
    const change = minimalChange(textarea.value, next);
    if (change) textarea.setRangeText(change.insert, change.from, change.to, 'preserve');
  });

  const descriptionId = $derived(description ? `${id}-description` : undefined);
  const listedDiagnostics = $derived(host ? [] : (diagnostics ?? []));
  const diagnosticsId = $derived(listedDiagnostics.length > 0 ? `${id}-diagnostics` : undefined);
  const tabHintId = $derived(!host && tabIndents && editorHandle ? `${id}-tab-hint` : undefined);
  const describedBy = $derived(
    host
      ? host.describedBy
      : composeDescribedBy(descriptionId, diagnosticsId, tabHintId, consumerDescribedBy),
  );
  const ariaInvalid = $derived(
    host
      ? host.ariaInvalid
      : (consumerInvalid ??
          (listedDiagnostics.some((diagnostic) => diagnostic.severity === 'error')
            ? 'true'
            : undefined)),
  );
  // The frame goes red for an error marked below the fold too, where the marked line is not seen.
  const frameInvalid = $derived(
    host
      ? host.frameInvalid
      : (consumerInvalid !== undefined &&
          consumerInvalid !== null &&
          consumerInvalid !== false &&
          consumerInvalid !== 'false') ||
          listedDiagnostics.some((diagnostic) => diagnostic.severity === 'error'),
  );
  // What the textarea reserves for the line numbers, so no text moves when the editor loads.
  const lineCount = $derived(textareaValue.split('\n').length);
  const editorAttributes = $derived.by(() => {
    const attributes: Record<string, string> = { 'aria-labelledby': `${id}-label` };
    // The editable area takes over the field's id once it is mounted, so the label and every
    // caller's reference to the id reach the editor and the hidden textarea is not a second match.
    if (editorHandle) attributes['id'] = id;
    if (describedBy) attributes['aria-describedby'] = describedBy;
    if (ariaInvalid === true || ariaInvalid === 'true') attributes['aria-invalid'] = 'true';
    if (required) attributes['aria-required'] = 'true';
    if (readonly) attributes['aria-readonly'] = 'true';
    if (disabled) attributes['aria-disabled'] = 'true';
    return attributes;
  });

  function editorOptions(): CodeEditorDynamicOptions {
    return {
      disabled,
      readonly,
      wrap: wrapsLines,
      tabIndents,
      placeholder: placeholder ?? undefined,
      attributes: editorAttributes,
      extensions: host?.extensions ?? [],
    };
  }

  $effect(() => {
    const parent = editorHostNode;
    if (!parent) return;
    // A host's chunk and the runtime are fetched together. In series the editor mounts late enough
    // that a page acting on it just after it renders finds only the textarea.
    const hostLoading = host?.loading;
    if (host && !hostLoading) return;

    let cancelled = false;
    let created: CodeEditorHandle | undefined;
    const mountEditor = async (): Promise<void> => {
      try {
        const [{ createCodeEditor }, languageExtension] = await Promise.all([
          codeEditorLoaders.runtime(),
          hostLoading ? hostLoading.then(() => []) : languageLoaders[untrack(() => language)](),
        ]);
        if (cancelled) return;
        const textarea = untrack(() => textareaNode);
        const hadFocus = textarea !== undefined && document.activeElement === textarea;
        created = untrack(() =>
          createCodeEditor({
            parent,
            document: value,
            language: languageExtension,
            classPrefix: host?.classPrefix ?? 'cinder-code-editor',
            ...editorOptions(),
            onChange: commit,
          }),
        );
        if (hadFocus && textarea) {
          const length = created.view.state.doc.length;
          created.view.dispatch({
            selection: {
              anchor: Math.min(textarea.selectionStart, length),
              head: Math.min(textarea.selectionEnd, length),
            },
          });
        }
        editorHandle = created;
        host?.onViewChange(created.view);
        if (hadFocus || untrack(() => autofocus)) created.focus();
      } catch {
        // The textarea is already a complete editor; a chunk that fails to load leaves it in place.
        created?.destroy();
        created = undefined;
      }
    };
    void mountEditor();

    return () => {
      cancelled = true;
      if (created) host?.onViewChange(undefined);
      created?.destroy();
      created = undefined;
      editorHandle = undefined;
    };
  });

  $effect(() => {
    editorHandle?.setDocument(value);
  });

  $effect(() => {
    editorHandle?.update(editorOptions());
  });

  $effect(() => {
    editorHandle?.setDiagnostics(diagnostics ?? []);
  });

  $effect(() => {
    const handle = editorHandle;
    const name = language;
    if (!handle || host) return;
    let superseded = false;
    const change = async (): Promise<void> => {
      // A language that fails to load leaves the text unhighlighted.
      const extension = await languageLoaders[name]().catch(() => []);
      if (!superseded) handle.setLanguage(extension);
    };
    void change();
    return () => {
      superseded = true;
    };
  });

  function syncAfterFormReset(): void {
    if (resetSyncTimeout !== undefined) clearTimeout(resetSyncTimeout);
    resetSyncTimeout = setTimeout(() => {
      resetSyncTimeout = undefined;
      if (textareaNode) value = textareaNode.value;
    }, 0);
  }

  $effect(() => {
    const form = textareaNode?.form;
    if (!form) return;

    form.addEventListener('reset', syncAfterFormReset);
    return () => {
      form.removeEventListener('reset', syncAfterFormReset);
      if (resetSyncTimeout !== undefined) {
        clearTimeout(resetSyncTimeout);
        resetSyncTimeout = undefined;
      }
    };
  });

  /** Move keyboard focus into the editor. */
  export function focus(): void {
    if (editorHandle) editorHandle.focus();
    else textareaNode?.focus();
  }

  /**
   * Move the cursor to the start of a one-based line, scroll it into view and focus the editor. A
   * line past the end goes to the last line. Before the editor loads it does the same in the
   * textarea.
   */
  export function focusLine(line: number): void {
    if (editorHandle) {
      editorHandle.focusLine(line);
      return;
    }
    const textarea = textareaNode;
    if (!textarea) return;
    const lines = textarea.value.split('\n');
    const index = Math.min(Math.max(1, Math.trunc(line)), lines.length) - 1;
    const offset = lines.slice(0, index).reduce((total, current) => total + current.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(offset, offset);
    const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight);
    if (Number.isFinite(lineHeight)) textarea.scrollTop = index * lineHeight;
  }

  // The label points at the textarea, which is hidden once the editor is mounted, so a click on it
  // is forwarded to the editor.
  function forwardLabelClick(event: MouseEvent): void {
    if (!editorHandle || !(event.target instanceof Element)) return;
    if (event.target.closest('label')) editorHandle.focus();
  }

  /** The class for one part, named for CodeEditor and for the component built on it. */
  function part(name: string): string {
    return classNames(`cinder-code-editor__${name}`, host && `${host.classPrefix}__${name}`);
  }
</script>

{#snippet control()}
  <div
    class={classNames(
      part('input'),
      !wrapsLines && part('input--nowrap'),
      disabled && part('input--disabled'),
      frameInvalid && part('input--invalid'),
      readonly && !disabled && part('input--readonly'),
      lineCount < 2 && part('input--single-line'),
    )}
    style={['cinder-code-editor', ...(host ? [host.classPrefix] : [])]
      .map(
        (prefix) =>
          `--_${prefix}-rows: ${rows}; --_${prefix}-gutter-digits: ${Math.max(2, String(lineCount).length)};`,
      )
      .join(' ')}
  >
    {#if host}{@render host.toolbar()}{/if}
    <div class={part('body')}>
      <div bind:this={editorHostNode} class={part('editor')}></div>
      <!-- svelte-ignore a11y_autofocus (Autofocus is an explicit caller option; the native attribute preserves its behavior before hydration.) -->
      <textarea
        bind:this={textareaNode}
        {...rest}
        id={editorHandle ? `${id}-textarea` : id}
        {rows}
        {autofocus}
        wrap={wrapsLines ? 'soft' : 'off'}
        {disabled}
        {readonly}
        {placeholder}
        {required}
        hidden={editorHandle !== undefined}
        value={markupValue}
        spellcheck="false"
        class={part('textarea')}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalid}
        data-cinder-server={isServer ? '' : undefined}
        data-cinder-takes-early-input
        oninput={(event) => commit(event.currentTarget.value)}
        onfocus={() => editorHandle?.focus()}
        oninvalid={(event) => {
          // Native validation tries to focus the first invalid control, but once the editor mounts
          // this textarea is hidden and cannot take focus, so the visible editor takes it instead.
          const consumerHandler = rest.oninvalid;
          if (typeof consumerHandler === 'function')
            consumerHandler.call(event.currentTarget, event);
          editorHandle?.focus();
        }}
        {@attach (element) => {
          if (autofocus) element.focus();
        }}></textarea>
    </div>
  </div>
{/snippet}

{#snippet message()}
  {#if host}
    {@render host.message()}
  {:else}
    <!-- Seen until the editor draws each message under its line, and announced after that. The
         region is always mounted so a new problem is read out. -->
    <div
      role="status"
      class={classNames(part('diagnostics'), editorHandle !== undefined && 'cinder-sr-only')}
    >
      {#if diagnosticsId}
        <ul id={diagnosticsId} class={part('diagnostics-list')}>
          {#each listedDiagnostics as diagnostic, index (index)}
            <li class={part(`diagnostic--${diagnostic.severity}`)}>
              Line {diagnostic.line}, {diagnostic.severity}: {diagnostic.message}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    {#if tabHintId}
      <p id={tabHintId} class="cinder-sr-only">
        Tab indents. Press Escape, then Tab, to move focus out.
      </p>
    {/if}
  {/if}
{/snippet}

<FormFieldFrame
  {id}
  {label}
  {description}
  {required}
  {disabled}
  class={classNames(host?.classPrefix, 'cinder-code-editor', className)}
  labelClass={part('label')}
  descriptionClass={part('description')}
  {descriptionId}
  {control}
  {message}
  onclick={forwardLabelClick}
/>
