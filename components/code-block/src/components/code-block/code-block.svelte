<script lang="ts" module>
  export type { CodeBlockProps } from './code-block.types.ts';

  // Highlighters that answered a server render with a promise. A server render cannot wait for
  // one, so later renders do not call it only to throw its result away.
  const asynchronousHighlighters = new WeakSet<object>();
</script>

<script lang="ts">
  import Info from '@lucide/svelte/icons/info';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { Attachment } from 'svelte/attachments';
  import { getCodeHighlighterContext } from '../../_internal/code-highlighter-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';
  import { IDENTIFIER_ACRONYMS } from '@lostgradient/foundation/utilities/humanize-identifier.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import CopyButton from '@lostgradient/copy-button/components/copy-button/copy-button.svelte';
  import {
    allowBreaksAtPunctuation,
    annotationToneClass,
    countLines,
    highlightedLineClass,
    highlightedNoteClass,
    selectLines,
    splitFilename,
    splitWords,
    hangWrappedLines,
    keepFlagsWhole,
    leadingIndent,
    markCodeLines,
    markNumericTokens,
    readThemeColors,
    splitFlags,
    lineToneClass,
  } from './code-block-lines.ts';
  import { describeCopySource } from './code-block-copy-source.ts';
  import type { CodeBlockAnnotation, CodeBlockProps } from './code-block.types.ts';
  import '@lostgradient/foundation/components/_scroll-fade.css';
  import './code-block.css';

  let {
    code,
    language,
    highlight,
    highlighter,
    highlightedHtml,
    surface = 'default',
    copyable = false,
    copyFloating,
    copyLabel,
    languageLabelVisible = true,
    streaming = false,
    streamingLabel = 'Writing…',
    scrollFadeVisible = false,
    lineNumbers = false,
    annotations,
    filename,
    highlightedLines,
    wrap = false,
    class: className,
  }: CodeBlockProps = $props();

  const noopScrollFadeAttachment: Attachment<HTMLElement> = () => {};
  const viewportScrollFadeAttachment = overflowFadeEdges('inline');
  const reserveFloatingMeta = useResizeObserver((entries) => {
    const meta = entries.at(-1)?.target;
    const codeBlock = meta?.parentElement;
    if (!(meta instanceof HTMLElement) || !(codeBlock instanceof HTMLElement)) return;
    codeBlock.style.setProperty(
      '--_cinder-code-block-float-meta-width',
      `${Math.ceil(meta.getBoundingClientRect().width)}px`,
    );
  });

  // CodeBlock imports no highlighter of its own. It highlights with its
  // `highlighter` prop, else with the one an ancestor published through
  // `setCodeHighlighterContext`, else not at all. Context is read once, during
  // initialization, as Svelte requires.
  const contextHighlighter = getCodeHighlighterContext();

  // The highlighted HTML and the phase that produced it. The phase is exposed so capture harnesses
  // can wait for a settled visual state instead of guessing with a timer. `plain` is a deliberate
  // non-highlighted result; `fallback` means highlighting was requested but unavailable or rejected.
  type Highlight = { html: string | null; state: 'plain' | 'pending' | 'ready' | 'fallback' };
  const plain: Highlight = { html: null, state: 'plain' };
  const pending: Highlight = { html: null, state: 'pending' };
  const fallback: Highlight = { html: null, state: 'fallback' };

  let highlightResult = $state.raw<Highlight>(plain);

  // Code that is still arriving cannot be copied yet: the copy action returns with the last token.
  const copyVisible = $derived(copyable && !streaming);
  // The copy action names what it copies, so a reader of several blocks hears which one. The
  // page's `copyLabel` wins; otherwise the language is named, an acronym such as JSON or SQL in its
  // canonical spelling.
  const copyName = $derived(
    copyLabel ??
      (language
        ? `Copy ${
            IDENTIFIER_ACRONYMS.find(
              (acronym) => acronym.toLowerCase() === language.toLowerCase(),
            ) ?? language
          } code`
        : 'Copy code'),
  );
  const languageShown = $derived(Boolean(language && languageLabelVisible));
  const metaVisible = $derived(languageShown || copyVisible || streaming);
  // With no language label to share a row with, the copy action floats over the code's corner
  // instead of spending a header row on one icon. `copyFloating` states either choice outright.
  // A filename is a header of its own, so nothing floats over a named block.
  const floatingMeta = $derived(
    !filename && metaVisible && (copyFloating ?? (copyable && !languageShown)),
  );
  // A label floating beside Copy, whose text the stylesheet reserves room for before mount. It is
  // capitalized here because the label it measures is drawn in capitals.
  const floatLabel = $derived(
    floatingMeta && copyVisible && languageShown ? language?.toUpperCase() : undefined,
  );
  const filenameParts = $derived(filename ? splitFilename(filename) : null);

  const highlightedNumbers = $derived(
    selectLines(highlightedLines ?? [], countLines(code), (range) => {
      // Code that is still arriving may not have reached the line yet.
      if (streaming) return;
      devWarn(
        '[cinder/CodeBlock] ignored a highlighted line range that is backwards or outside the code:',
        JSON.stringify(range),
      );
    }),
  );

  // Numbered lines, notes and highlighted lines need one element per line. Plain code is split
  // here; highlighted HTML is marked as a string (see `code-block-lines.ts`). A highlighter that
  // draws no line elements cannot be marked, and the block shows the plain rendering instead.
  const needsLines = $derived(
    lineNumbers || (annotations?.length ?? 0) > 0 || highlightedNumbers.size > 0,
  );
  // A wrapping block hangs the continuation of a long line, which takes one element per line. While
  // streaming it stays one run of text, so the caret can follow the last character.
  const hasLineFeatures = $derived(needsLines || (wrap && !streaming));
  const codeLines = $derived(
    hasLineFeatures ? (code.endsWith('\n') ? code.slice(0, -1) : code).split('\n') : [],
  );
  // Digits of the largest line number, which sizes the gutter.
  const gutterDigits = $derived(String(Math.max(1, codeLines.length)).length);
  const notesByLine = $derived.by(() => {
    const byLine = new Map<number, CodeBlockAnnotation[]>();
    for (const annotation of annotations ?? []) {
      const line = Math.trunc(annotation.line);
      byLine.set(line, [...(byLine.get(line) ?? []), annotation]);
    }
    return byLine;
  });

  const settled = (html: string): Highlight => (html === '' ? fallback : { html, state: 'ready' });

  // Surface a failure to the developer without breaking the graceful fallback. Never log the code
  // itself — a code block can contain secrets. Log the language and the error class/message only.
  function warnFailure(failedLanguage: string, error: unknown): void {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    devWarn(`[cinder/CodeBlock] highlight failed for language "${failedLanguage}":`, detail);
  }

  /**
   * Highlights the current inputs, calling the highlighter at most once. A synchronous result comes
   * back settled; an asynchronous one as the promise the browser waits on.
   */
  function highlightNow(): Highlight | { html: Promise<string>; language: string } {
    // `highlight={false}` is an absolute off switch: it disables ALL highlighting, including
    // `highlightedHtml` and a highlighter. Streaming code stays plain, so its caret can sit after
    // the final character; it highlights once the last token has arrived.
    if (highlight === false || streaming) return plain;
    // HTML highlighted at build time needs neither a highlighter nor a language.
    if (highlightedHtml) return settled(highlightedHtml);
    const resolvedHighlighter = highlighter ?? contextHighlighter;
    if (!language || resolvedHighlighter === undefined) return plain;
    if (!runsInBrowser && asynchronousHighlighters.has(resolvedHighlighter)) return plain;
    try {
      const html = resolvedHighlighter(code, language);
      if (typeof html === 'string') return settled(html);
      if (!runsInBrowser) asynchronousHighlighters.add(resolvedHighlighter);
      return { html: Promise.resolve(html), language };
    } catch (error) {
      warnFailure(language, error);
      return fallback;
    }
  }

  // A synchronous highlight is in the server HTML, and the browser draws the same HTML as it
  // hydrates, so the code is never shown plain. `$effect.pre` runs before the block renders in the
  // browser and never runs on the server, which highlights in the branch below instead. An
  // asynchronous highlighter leaves the server HTML plain and highlights after mount. The outer
  // viewport stays mounted across both phases so syntax colorization cannot move surrounding
  // layout.
  let runsInBrowser = false;
  $effect.pre(() => {
    runsInBrowser = true;
    const result = highlightNow();
    if ('state' in result) {
      highlightResult = result;
      return;
    }

    // Drop any stale highlighted output before waiting, and flip `cancelled` on the next run, so
    // a late (and `{@html}`-trusted) result never overwrites a newer one.
    highlightResult = pending;
    let cancelled = false;
    void (async () => {
      try {
        const html = await result.html;
        if (!cancelled) highlightResult = settled(html);
      } catch (error) {
        if (!cancelled) highlightResult = fallback;
        warnFailure(result.language, error);
      }
    })();
    return () => {
      cancelled = true;
    };
  });
  if (!runsInBrowser) {
    const result = highlightNow();
    // Nothing waits on a promise during a server render; the browser asks again and reports it.
    if ('state' in result) highlightResult = result;
    else result.html.catch(() => {});
  }

  // What `{@html}` draws: `null` draws the plain code.
  const rendered = $derived.by(() => {
    const { html } = highlightResult;
    if (html === null || !hasLineFeatures) return html;
    return markCodeLines(html, code, annotations, highlightedNumbers) ?? (needsLines ? null : html);
  });
  // A button the server drew would do nothing until hydration, so the server and the hydrating
  // browser draw its place only, and an effect fills it. Without hydration,
  // `@lostgradient/cinder/enhance` fills it from the attributes below.
  let mounted = $state(false);
  $effect(() => {
    mounted = true;
  });
  const copySource = $derived(
    copyVisible
      ? describeCopySource(
          code,
          rendered === null ? null : highlightResult.html,
          hasLineFeatures ? codeLines : null,
        )
      : undefined,
  );

  // `surface="theme"` takes its colors from the highlighted HTML, so plain code keeps the default.
  const themeColors = $derived(
    surface === 'theme' && rendered !== null ? readThemeColors(rendered) : null,
  );
</script>

{#snippet note(annotation: CodeBlockAnnotation, inRange: boolean)}
  {const tone = $derived(annotation.tone ?? 'danger')}
  <!-- A `<small>`, not a `<span>`: the stylesheet that keeps Shiki's own backgrounds and colors off
       the code targets every span in the block. -->
  <small
    class={classNames(
      'cinder-code-block__annotation',
      annotationToneClass(tone),
      inRange && highlightedNoteClass,
    )}
    role="note"
  >
    {#if tone === 'info'}
      <Info size={14} aria-hidden="true" />
    {:else}
      <TriangleAlert size={14} aria-hidden="true" />
    {/if}
    <!-- The note is prose, not code: it takes its direction from its own words. -->
    <bdi>{annotation.message}</bdi>
  </small>
{/snippet}

<!-- A wrapping block's text. A word with a slash, dot, colon or hyphen in it is a box of its own, with
     a break opportunity after each of them: it moves to the next row whole when it fits one, and
     breaks at a slash only when it is wider than a row. `<wbr>` is no character, so what is shown
     and copied is the code as written. No whitespace around the pieces: inside a `pre` it would be
     text. -->
{#snippet broken(
  text: string,
)}{#each splitWords(text) as run, runIndex (runIndex)}{#if run.boxed}<span
        class="cinder-code-block__word"
        >{#each run.pieces as piece, index (index)}{piece}{#if index < run.pieces.length - 1}<wbr
            />{/if}{/each}</span
      >{:else}{run.text}{/if}{/each}{/snippet}

{#snippet plainCode()}
  {#if hasLineFeatures}
    <pre class="cinder-code-block__pre"><code class="cinder-code-block__code"
        >{#each codeLines as text, index (index)}{const notes = $derived(
            notesByLine.get(index + 1) ?? [],
          )}<span
            class={classNames(
              'cinder-code-block__line',
              notes[0] && lineToneClass(notes[0].tone ?? 'danger'),
              highlightedNumbers.has(index + 1) && highlightedLineClass,
            )}
            style:--_cinder-code-block-indent-spaces={wrap ? leadingIndent(text).spaces : undefined}
            style:--_cinder-code-block-indent-tabs={wrap ? leadingIndent(text).tabs : undefined}
            >{#if wrap}{#each splitFlags(text) as run, runIndex (runIndex)}{#if run.flag}<span
                    class="cinder-code-block__flag">{run.text}</span
                  >{:else}{@render broken(run.text)}{/if}{/each}{:else}{text}{/if}</span
          >{#each notes as annotation, noteIndex (noteIndex)}{@render note(
              annotation,
              highlightedNumbers.has(index + 1) && highlightedNumbers.has(index + 2),
            )}{/each}{/each}{#if streaming}{@render caret()}{/if}</code
      ></pre>
  {:else}
    <pre class="cinder-code-block__pre"><code class="cinder-code-block__code"
        >{#if wrap}{#each splitFlags(code) as run, index (index)}{#if run.flag}<span
                class="cinder-code-block__flag">{run.text}</span
              >{:else}{@render broken(
                run.text,
              )}{/if}{/each}{:else}{code}{/if}{#if streaming}{@render caret()}{/if}</code
      ></pre>
  {/if}
{/snippet}

<!-- While streaming, a caret follows the final character inside the code itself. It is drawn, not
     text, so it is never copied or read out. -->
{#snippet caret()}<span class="cinder-code-block__caret" aria-hidden="true"></span>{/snippet}

<div
  class={classNames(
    'cinder-code-block',
    lineNumbers && 'cinder-code-block--numbered',
    wrap && 'cinder-code-block--wrap',
    floatingMeta && 'cinder-code-block--floating-meta',
    streaming && 'cinder-code-block--streaming',
    filename && 'cinder-code-block--named',
    themeColors && 'cinder-code-block--surface-theme',
    className,
  )}
  data-cinder-highlight-state={highlightResult.state}
  {...copySource}
  data-cinder-float-label={wrap ? undefined : floatLabel}
  style:--_cinder-code-block-digits={hasLineFeatures ? gutterDigits : undefined}
  style:--_cinder-code-block-theme-background={themeColors?.background}
  style:--_cinder-code-block-theme-text={themeColors?.text}
  aria-busy={streaming ? 'true' : undefined}
  role={filename ? 'group' : undefined}
  aria-label={filename || undefined}
>
  <!-- The filename header is a branch after the unnamed one, and the two repeat the label and Copy:
       a snippet or a nested block would change the server HTML of every block without a
       filename. -->
  {#if metaVisible && !filename}
    <div class="cinder-code-block__meta" {@attach floatingMeta ? reserveFloatingMeta : undefined}>
      {#if language && languageLabelVisible}
        <span class="cinder-code-block__language">{language}</span>
      {/if}
      {#if streaming}
        <span class="cinder-code-block__status">{streamingLabel}</span>
      {:else if copyVisible}
        <span class="cinder-code-block__copy-slot" data-cinder-copy-label={copyName}>
          {#if mounted}
            <CopyButton
              value={code}
              class="cinder-code-block__copy"
              label={copyName}
              copiedLabel="Code copied"
            />
          {/if}
        </span>
      {/if}
    </div>
  {:else if filenameParts}
    <div class="cinder-code-block__meta">
      <!-- The block is named by the whole filename, so the cut pieces are only for the eye. A
           narrow header cuts the directory first, then the start of a long last segment. -->
      <span class="cinder-code-block__filename" title={filename} aria-hidden="true" dir="ltr"
        >{#if filenameParts.directory}<span class="cinder-code-block__filename-directory"
            >{filenameParts.directory}</span
          >{/if}{#if filenameParts.stem}<span class="cinder-code-block__filename-stem"
            >{filenameParts.stem}</span
          >{/if}<span class="cinder-code-block__filename-end">{filenameParts.end}</span></span
      >
      {#if language && languageLabelVisible}
        <span class="cinder-code-block__language">{language}</span>
      {/if}
      {#if streaming}
        <span class="cinder-code-block__status">{streamingLabel}</span>
      {:else if copyVisible}
        <span class="cinder-code-block__copy-slot" data-cinder-copy-label={copyName}>
          {#if mounted}
            <CopyButton
              value={code}
              class="cinder-code-block__copy"
              label={copyName}
              copiedLabel="Code copied"
            />
          {/if}
        </span>
      {/if}
    </div>
  {/if}
  <!-- One stable, focusable scroll viewport is shared by plain, highlighted,
       and fallback states. Keep tabindex unconditional so overflowing snippets
       are keyboard-scrollable before measurement. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -- keyboard scrolling is intentional for overflow content. -->
  <!-- Code reads left to right on every page, so it also scrolls from the left; the header, with
       the filename's place and Copy, follows the page. -->
  <div
    dir="ltr"
    class={classNames(
      'cinder-code-block__viewport',
      scrollFadeVisible && 'cinder-_scroll-fade-inline-start cinder-_scroll-fade-inline-end',
    )}
    tabindex="0"
    data-cinder-float-label={wrap ? floatLabel : undefined}
    {@attach viewportScrollFadeAttachment}
  >
    <!-- The svelte:boundary catches errors thrown during render of {@html highlighted}
         (e.g. a malformed HTML string that breaks Svelte's reconciliation). Sync/async
         errors from the highlighter ITSELF are caught above; this is the secondary net. -->
    <!-- `{@html}` reconciliation across string→string transitions strands the
         previous DOM nodes when they're emitted as direct children of an
         `{#if}` branch (Svelte 5: the prior nodes share the same parent and
         no anchor scopes them). Wrap the `{@html}` output in a stable
         container `<div>` so the previous render is contained inside an
         element Svelte can replace in place. -->
    <svelte:boundary>
      {#if rendered !== null}
        {#key rendered}
          <div
            class="cinder-code-block__highlighted"
            {@attach markNumericTokens}
            {@attach wrap ? keepFlagsWhole : noopScrollFadeAttachment}
            {@attach wrap ? hangWrappedLines : noopScrollFadeAttachment}
            {@attach wrap ? allowBreaksAtPunctuation : noopScrollFadeAttachment}
          >
            {@html rendered}
          </div>
        {/key}
      {:else}
        {@render plainCode()}
      {/if}
      {#snippet failed()}
        {@render plainCode()}
      {/snippet}
    </svelte:boundary>
  </div>
</div>
