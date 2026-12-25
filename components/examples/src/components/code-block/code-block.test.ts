/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type { CodeBlockProps } from '@lostgradient/code-block/components/code-block/code-block.types.ts';
import type { Highlighter } from '@lostgradient/foundation/utilities/highlighter.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: CodeBlock } =
  await import('@lostgradient/code-block/components/code-block/code-block.svelte');
const { default: CodeHighlighterContextFixture } =
  await import('@lostgradient/code-block/test/fixtures/code-highlighter-context-fixture.svelte');

// CodeBlock emits a dev warning when a highlighter throws / fails to load (it
// then falls back to escaped plain code). Several tests exercise that path on
// purpose, so we spy (rather than blanket-silence) and assert in afterEach that
// every warning is that known fallback message — any UNEXPECTED warning fails.
const KNOWN_CODE_BLOCK_WARNING = '[cinder/CodeBlock] highlight failed';
let warnSpy: ReturnType<typeof spyOn<typeof console, 'warn'>>;

beforeEach(() => {
  warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  // Unmount rendered components BEFORE the warning assertion: component teardown
  // may emit console.warn, so cleanup must run while warnSpy is still installed.
  // @testing-library/svelte v5's auto-cleanup does not register under bun:test, so
  // without this the mounted code blocks leak into the shared happy-dom
  // document.body and later sibling files (e.g. copy-button) see duplicate elements.
  cleanup();
  const unexpected = warnSpy.mock.calls
    .map((args) => args.map(String).join(' '))
    .filter((message) => !message.includes(KNOWN_CODE_BLOCK_WARNING));
  // Restore in `finally` so an unexpected-warning failure can't leave
  // `console.warn` patched for every subsequent test in the suite.
  try {
    expect(unexpected).toEqual([]);
  } finally {
    warnSpy.mockRestore();
  }
});

/** A custom highlighter that tags its output so we can assert it ran. */
function customHighlighter(code: string, _lang: string): string {
  return `<pre class="shiki"><code><span class="custom-token">${code}</span></code></pre>`;
}

/** A context highlighter that tags its output differently from the prop one. */
function contextHighlighter(code: string, _lang: string): string {
  return `<pre class="shiki shiki-context"><code>${code}</code></pre>`;
}

/** Render `CodeBlock` with `props` beneath a published context highlighter. */
function renderWithContext(highlighter: Highlighter, props: CodeBlockProps) {
  return render(CodeHighlighterContextFixture, {
    highlighter,
    component: CodeBlock,
    childProps: props,
  });
}

describe('CodeBlock — static structure', () => {
  test('keeps copy chrome unselectable while code detail remains selectable', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();

    expect(css).toMatch(/\.cinder-code-block\s*\{[^}]*user-select:\s*none/s);
    // The CodeBlock shell must not clip CopyButton's coarse-pointer pseudo-target at the inline
    // edge. The viewport, not the decorative shell, owns terminal/content clipping.
    expect(css).toMatch(/\.cinder-code-block\s*\{[^}]*overflow:\s*visible/s);
    expect(css).toMatch(/\.cinder-code-block__viewport\s*\{[^}]*user-select:\s*text/s);
    expect(css).toMatch(/\.cinder-code-block__viewport\s*\{[^}]*overflow:\s*auto/s);
  });
  test('renders code in a <pre><code> pair (no language → no highlight)', async () => {
    const highlighter = mock(contextHighlighter);
    const { container } = renderWithContext(highlighter, { code: 'const x = 1;' });
    const pre = container.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre?.querySelector('code')?.textContent).toBe('const x = 1;');
    // With no language, even a published highlighter must never run.
    await Promise.resolve();
    expect(highlighter).not.toHaveBeenCalled();
    expect(
      container.querySelector('.cinder-code-block')?.getAttribute('data-cinder-highlight-state'),
    ).toBe('plain');
  });

  test('stable viewport has tabindex="0" for keyboard scroll access', () => {
    const { container } = render(CodeBlock, { code: 'const x = 1;' });
    const viewport = container.querySelector('.cinder-code-block__viewport');
    const pre = container.querySelector('pre.cinder-code-block__pre');
    expect(viewport).not.toBeNull();
    expect(viewport?.getAttribute('tabindex')).toBe('0');
    expect(pre).not.toBeNull();
    expect(pre?.hasAttribute('tabindex')).toBe(false);
  });

  test('scrollFadeVisible is off by default — no inline scroll-fade classes', () => {
    const { container } = render(CodeBlock, { code: 'const x = 1;' });
    const viewport = container.querySelector('.cinder-code-block__viewport');
    expect(viewport?.classList.contains('cinder-_scroll-fade-inline-start')).toBe(false);
    expect(viewport?.classList.contains('cinder-_scroll-fade-inline-end')).toBe(false);
  });

  test('scrollFadeVisible adds BOTH inline-edge fade classes to the viewport', () => {
    const { container } = render(CodeBlock, { code: 'const x = 1;', scrollFadeVisible: true });
    const viewport = container.querySelector('.cinder-code-block__viewport');
    expect(viewport?.classList.contains('cinder-_scroll-fade-inline-start')).toBe(true);
    expect(viewport?.classList.contains('cinder-_scroll-fade-inline-end')).toBe(true);
  });

  test('code-block.css ends the scroll fade in the viewport surface', async () => {
    const cssPath = new URL(
      '../../../../code-block/src/components/code-block/code-block.css',
      import.meta.url,
    );
    const source = await Bun.file(cssPath).text();
    expect(source).toContain('--_cinder-scroll-fade-color: var(--cinder-code-block-background);');
  });

  test('preserves two-space tab sizing on plain and highlighted code via the shared token', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toContain('tab-size: var(--cinder-type-tab-size);');
  });

  test('public source-excerpt variables control the shared viewport and both render paths', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).not.toContain('--cinder-code-block-height:');
    expect(css).toContain('block-size: var(--cinder-code-block-height)');
    expect(css).toContain('font-size: var(--cinder-code-block-font-size)');
    expect(css).toContain('line-height: var(--cinder-code-block-line-height)');
    expect(css).not.toContain('--cinder-code-block-padding:');
    expect(css).toContain('.cinder-code-block :where(pre.shiki)');
  });

  test('renders no header bar and no border frame, even with a language label and copy button', async () => {
    const { container } = render(CodeBlock, {
      code: 'const x',
      language: 'ts',
      highlight: false,
      copyable: true,
    });
    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('.cinder-code-block__header')).toBeNull();

    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).not.toContain('.cinder-code-block__header');
    expect(css).toMatch(/\.cinder-code-block\s*\{(?:(?!\}).)*\}/s);
    const rootRule = /\.cinder-code-block\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(rootRule).not.toMatch(/\bborder\s*:/);
    const metaRule = /\.cinder-code-block__meta\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(metaRule).not.toMatch(/\bborder(?:-[a-z]+)?\s*:/);
  });

  test('language prop renders a language label above the code', () => {
    const { container } = render(CodeBlock, { code: 'const x', language: 'ts', highlight: false });
    const label = container.querySelector('.cinder-code-block__language');
    expect(label?.textContent?.trim()).toBe('ts');
  });

  test('meta row is omitted when neither language nor copyable is set', () => {
    const { container } = render(CodeBlock, { code: 'plain' });
    expect(container.querySelector('.cinder-code-block__meta')).toBeNull();
  });

  test('languageLabelVisible=false suppresses the meta row while keeping language semantics', () => {
    const { container } = render(CodeBlock, {
      code: 'const x',
      language: 'ts',
      highlight: false,
      languageLabelVisible: false,
    });
    expect(container.querySelector('.cinder-code-block__meta')).toBeNull();
    expect(container.querySelector('.cinder-code-block__language')).toBeNull();
  });

  test('languageLabelVisible=false keeps the meta row when copyable is set', () => {
    const { container } = render(CodeBlock, {
      code: 'const x',
      language: 'ts',
      highlight: false,
      copyable: true,
      languageLabelVisible: false,
    });
    expect(container.querySelector('.cinder-code-block__meta')).not.toBeNull();
    expect(container.querySelector('.cinder-code-block__language')).toBeNull();
    expect(container.querySelector('.cinder-copy-button')).not.toBeNull();
  });

  test('copyable=true renders a copy button in the meta row', () => {
    const { container } = render(CodeBlock, { code: 'x', copyable: true });
    expect(container.querySelector('.cinder-code-block__meta')).not.toBeNull();
    expect(container.querySelector('.cinder-copy-button')).not.toBeNull();
  });

  test('the CodeBlock copy control writes its code to the clipboard', async () => {
    const originalClipboard = globalThis.navigator.clipboard;
    const writes: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => writes.push(text) },
    });

    try {
      const { container } = render(CodeBlock, {
        code: 'claude mcp add interborough',
        language: 'sh',
        highlight: false,
        copyable: true,
      });
      const button = container.querySelector<HTMLButtonElement>('.cinder-copy-button');
      if (button === null) throw new Error('CodeBlock did not render its copy control.');

      await fireEvent.click(button);
      await waitFor(() => expect(writes).toEqual(['claude mcp add interborough']));
    } finally {
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  test('the copy button is named for the language it copies', () => {
    const { container } = render(CodeBlock, {
      code: 'SELECT 1;',
      language: 'sql',
      highlight: false,
      copyable: true,
    });
    expect(container.querySelector('.cinder-copy-button')?.getAttribute('aria-label')).toBe(
      'Copy SQL code',
    );
  });

  test('the copy button names an acronym language in its canonical case', () => {
    const { container } = render(CodeBlock, {
      code: '{}',
      language: 'json',
      highlight: false,
      copyable: true,
    });
    expect(container.querySelector('.cinder-copy-button')?.getAttribute('aria-label')).toBe(
      'Copy JSON code',
    );
    const other = render(CodeBlock, {
      code: 'x',
      language: 'typescript',
      highlight: false,
      copyable: true,
    });
    expect(other.container.querySelector('.cinder-copy-button')?.getAttribute('aria-label')).toBe(
      'Copy typescript code',
    );
  });

  test('copyLabel names the copy button, ahead of the language', () => {
    const { container } = render(CodeBlock, {
      code: 'claude mcp add',
      language: 'json',
      highlight: false,
      copyable: true,
      copyLabel: 'Copy the Claude Code command',
    });
    expect(container.querySelector('.cinder-copy-button')?.getAttribute('aria-label')).toBe(
      'Copy the Claude Code command',
    );
    const bare = render(CodeBlock, { code: 'x', copyable: true });
    expect(bare.container.querySelector('.cinder-copy-button')?.getAttribute('aria-label')).toBe(
      'Copy code',
    );
  });

  test('a copyable block with no visible language label has no header row: its copy floats', async () => {
    const { container } = render(CodeBlock, { code: 'claude mcp add', copyable: true });
    const block = container.querySelector('.cinder-code-block');
    expect(block?.classList.contains('cinder-code-block--floating-meta')).toBe(true);
    expect(container.querySelector('.cinder-code-block__language')).toBeNull();
    expect(container.querySelector('.cinder-copy-button')).not.toBeNull();

    // The meta row is taken out of the flow and inset, so its 44px hit area is not clipped by the
    // block's `overflow: hidden`.
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-code-block--floating-meta \.cinder-code-block__meta\s*\{[^}]*position:\s*absolute;[^}]*padding:\s*0 var\(--_cinder-code-block-float-inset\);/s,
    );

    // A language that is named but not shown has no label to share a row with either.
    const hidden = render(CodeBlock, {
      code: 'SELECT 1;',
      language: 'sql',
      highlight: false,
      copyable: true,
      languageLabelVisible: false,
    });
    expect(
      hidden.container
        .querySelector('.cinder-code-block')
        ?.classList.contains('cinder-code-block--floating-meta'),
    ).toBe(true);
  });

  test('a streaming block that is not copyable keeps its status in the header row', () => {
    const { container } = render(CodeBlock, { code: 'SELECT id', streaming: true });
    expect(container.querySelector('.cinder-code-block__status')).not.toBeNull();
    expect(
      container
        .querySelector('.cinder-code-block')
        ?.classList.contains('cinder-code-block--floating-meta'),
    ).toBe(false);
    // Copyable, it floats from the first token on, so Copy appears where the status was.
    const copyable = render(CodeBlock, { code: 'SELECT id', streaming: true, copyable: true });
    expect(
      copyable.container
        .querySelector('.cinder-code-block')
        ?.classList.contains('cinder-code-block--floating-meta'),
    ).toBe(true);
  });

  test('a visible language label keeps the header row it shares with copy, unless copyFloating asks', () => {
    const shared = render(CodeBlock, {
      code: 'SELECT 1;',
      language: 'sql',
      highlight: false,
      copyable: true,
    });
    expect(
      shared.container
        .querySelector('.cinder-code-block')
        ?.classList.contains('cinder-code-block--floating-meta'),
    ).toBe(false);

    const bare = render(CodeBlock, { code: 'x', copyable: true, copyFloating: false });
    expect(
      bare.container
        .querySelector('.cinder-code-block')
        ?.classList.contains('cinder-code-block--floating-meta'),
    ).toBe(false);
  });

  test('copyFloating floats the copy button with no header row of its own', async () => {
    const { container } = render(CodeBlock, {
      code: 'SELECT 1;',
      language: 'sql',
      highlight: false,
      copyable: true,
      copyFloating: true,
      languageLabelVisible: false,
    });
    const block = container.querySelector('.cinder-code-block');
    expect(block?.classList.contains('cinder-code-block--floating-meta')).toBe(true);
    expect(container.querySelector('.cinder-code-block__language')).toBeNull();
    expect(container.querySelector('.cinder-copy-button')).not.toBeNull();

    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toMatch(/\.cinder-code-block--floating-meta\s*\{[^}]*position:\s*relative/s);
    expect(css).toMatch(
      /\.cinder-code-block--floating-meta \.cinder-code-block__meta\s*\{[^}]*position:\s*absolute/s,
    );
  });

  // C#5 (chat stress sweep): the floating button sat on the characters and the overflow fade of a
  // one-line block, because nothing reserved its space.
  test('copyFloating reserves the button width at the inline end, so code and fade stop before it', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    const reserve =
      /\.cinder-code-block--floating-meta:has\(> \.cinder-code-block__meta\) \{([^}]*)\}/.exec(
        css,
      )?.[1];
    expect(reserve).toContain('min-block-size: var(--_cinder-code-block-float-target-size);');
    expect(css).toContain(
      '--_cinder-code-block-float-target-size: calc( var(--_cinder-code-block-float-size) + 2 * var(--_cinder-code-block-float-inset) );',
    );
    expect(css).toContain(
      '--_cinder-code-block-float-reserve: max( var(--_cinder-code-block-float-target-size), var(--_cinder-code-block-float-meta-width, 0px) );',
    );
    const button =
      /\.cinder-code-block--floating-meta \.cinder-code-block__meta \.cinder-copy-button \{([^}]*)\}/.exec(
        css,
      )?.[1];
    expect(button).toContain('inline-size: var(--_cinder-code-block-float-size);');
  });

  test('the floating copy button is the same 24px box as the meta row copy button', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    const metaRow =
      /\.cinder-code-block \.cinder-code-block__meta \.cinder-copy-button \{([^}]*)\}/.exec(
        css,
      )?.[1];
    expect(metaRow).toContain('inline-size: 1.5rem;');
    expect(css).toContain('--_cinder-code-block-float-size: 1.5rem;');
  });

  // The coarse-pointer hit area is `touch-target-min` square and centred on the 24px face, so it
  // overhangs by half the difference. The painted face needs at least that inset to align with the
  // code, while the shell leaves the complete target reachable.
  test('the floating copy inset aligns its painted face without shrinking the coarse hit area', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /--_cinder-code-block-float-inset:\s*max\(\s*var\(--cinder-space-2\),\s*calc\(\s*\(var\(--cinder-touch-target-min\) - var\(--_cinder-code-block-float-size\)\) \/ 2\s*\)\s*\);/,
    );
    expect(css).toContain(
      '--_cinder-code-block-float-target-size: calc( var(--_cinder-code-block-float-size) + 2 * var(--_cinder-code-block-float-inset) );',
    );
    expect(css).toContain(
      '--_cinder-code-block-float-reserve: max( var(--_cinder-code-block-float-target-size), var(--_cinder-code-block-float-meta-width, 0px) );',
    );
    const meta = /\.cinder-code-block--floating-meta \.cinder-code-block__meta \{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(meta).toContain('padding: 0 var(--_cinder-code-block-float-inset);');
  });

  test('copyFloating gives a scrolling viewport its own rail reservation and end cue', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.cinder-code-block--floating-meta:not\(\.cinder-code-block--wrap\):has\(> \.cinder-code-block__meta\) \.cinder-code-block__viewport\s*\{[^}]*scroll-padding-inline-end:\s*var\(--_cinder-code-block-float-reserve\);[^}]*margin-inline-end:\s*var\(--_cinder-code-block-float-reserve\);/,
    );
    // The viewport's shared fade pseudo-element has no height in block flow, so the block draws its
    // own end cue over the viewport's end edge, stopped before the reserved rail once (X1, COR-2728).
    expect(css).not.toMatch(
      /cinder-_scroll-fade-inline-end\[data-cinder-overflows-inline-end\]:where[^{}]*::after\s*\{[^}]*(?:right|left):\s*var\(--_cinder-code-block-float-reserve\)/,
    );
    // So the viewport fades its own end edge (a mask, over the block's same surface) while code
    // lies past it, in either direction, and stops at the scrollport edge the rail margin sets.
    expect(css).toMatch(
      /\.cinder-code-block__viewport\[data-cinder-overflows-inline-end\] \{ mask-image: linear-gradient\( to right, black calc\(100% - var\(--cinder-space-16\)\), transparent 100% \); \}/,
    );
    expect(css).toMatch(
      /\.cinder-code-block__viewport\[data-cinder-overflows-inline-end\]:is\([^{}]*\)[^{}]*\{ mask-image: linear-gradient\( to left,/,
    );
  });

  test('a focused overflowing viewport shows its whole ring: the end cue gives way to focus, in either direction (X1, COR-2728)', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const rules = [...source.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .map(([, selector, body]) => ({
        selector: (selector ?? '').replace(/\s+/gu, ' ').trim(),
        body: body ?? '',
      }))
      .filter((rule) => rule.selector.includes('data-cinder-overflows-inline-end'));
    const masked = rules.filter((rule) => rule.body.includes('mask-image: linear-gradient'));
    expect(masked).toHaveLength(2); // left to right, and its right-to-left twin
    const focused = rules.filter((rule) => rule.body.includes('mask-image: none'));
    // One rule names both the plain and the right-to-left selector with the focus state, so the
    // ring (an inset shadow, an outline in forced colours) is never masked with the code.
    const focusSelectors = focused.flatMap((rule) =>
      rule.selector.split(/,(?![^(]*\))/u).map((part) => part.trim()),
    );
    expect(focusSelectors).toHaveLength(2);
    for (const selector of focusSelectors) expect(selector).toEndWith(':focus-visible');
    expect(focusSelectors.some((selector) => selector.includes("[dir='rtl']"))).toBe(true);
    // The ring's own rule draws an inset outline, which paints above the code.
    expect(source).toMatch(
      /\.cinder-code-block__viewport:focus-visible \{[^}]*outline: var\(--cinder-ring-width\) solid var\(--cinder-ring-color\);/,
    );
  });

  test('the scroll viewport takes the shell corners it paints over (X1, COR-2728)', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(/\.cinder-code-block__viewport \{[^}]*border-radius: inherit;/);
  });

  // Design correction round 3: the copy rail sits beside the first line only. A wrapping block
  // reserves it with a float no taller than the first line, so every further row keeps the whole
  // width (a margin on the viewport took the width from every row, and a URL broke mid-word at 320).
  test('a wrapping floating block reserves the copy rail beside its first line only', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    const rail =
      /\.cinder-code-block--floating-meta\.cinder-code-block--wrap:has\(> \.cinder-code-block__meta\) \.cinder-code-block__viewport::before \{([^}]*)\}/.exec(
        css,
      )?.[1];
    expect(rail).toBeDefined();
    expect(rail).toContain("content: '';");
    expect(rail).toContain('float: inline-end;');
    expect(rail).toContain('inline-size: var(--_cinder-code-block-float-reserve);');
    // It reaches no lower than the middle of the first line, so the second row is never shortened.
    expect(rail).toContain('block-size: var(--_cinder-code-block-first-line-centre);');
    // The same distance centres the button, so the rail and the button cannot drift apart.
    const meta = /\.cinder-code-block--floating-meta \.cinder-code-block__meta \{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(meta).toContain('inset-block-start: var(--_cinder-code-block-first-line-centre);');
    // A wrapping block's viewport keeps the whole width, so no margin takes it from every row.
    expect(css).not.toMatch(
      /\.cinder-code-block--floating-meta:has\(> \.cinder-code-block__meta\) \.cinder-code-block__viewport\s*\{[^}]*margin-inline-end/,
    );
  });

  test('the rail holds no markup or text, so the text a wrapping floating block shows and copies is its code', () => {
    const code = 'claude mcp add --transport http interborough http://127.0.0.1:7234/bureau/mcp';
    const { container } = render(CodeBlock, { code, copyable: true, wrap: true, highlight: false });
    const block = container.querySelector('.cinder-code-block');
    expect(block?.classList.contains('cinder-code-block--floating-meta')).toBe(true);
    expect(block?.classList.contains('cinder-code-block--wrap')).toBe(true);
    const viewport = container.querySelector('.cinder-code-block__viewport');
    expect(viewport?.textContent).toBe(code);
    expect(viewport?.children).toHaveLength(1);
  });

  // The copy button keeps its 24px painted box on touch: CopyButton draws the 44px hit area with a
  // pseudo-element, so the code block never grows or reserves more for a finger.
  test('the copy button is not resized on a coarse pointer, so its hit area adds no layout', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    // The one coarse rule spreads the two buttons `enhance` leaves apart; it sizes neither.
    expect(css.match(/@media \((?:any-)?pointer: coarse\) \{[^}]*\}/g)).toEqual([
      '@media (any-pointer: coarse) { .cinder-code-block { --_cinder-code-block-copy-gap: var(--cinder-space-5); }',
    ]);
    expect(css).not.toContain('--_cinder-code-block-float-size: var(--cinder-touch-target-min)');
  });

  test('copyFloating draws Copy without a background at rest, centred on the first code line', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    const button =
      /\.cinder-code-block--floating-meta \.cinder-code-block__meta \.cinder-copy-button \{([^}]*)\}/.exec(
        css,
      )?.[1];
    expect(button).toContain('background: transparent;');
    const meta = /\.cinder-code-block--floating-meta \.cinder-code-block__meta \{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(css).toMatch(
      /--_cinder-code-block-first-line-centre: calc\( var\(--cinder-code-block-padding\) \+ var\(--cinder-code-block-font-size\) \* var\(--cinder-code-block-line-height\) \/ 2 \);/,
    );
    expect(meta).toContain('inset-block-start: var(--_cinder-code-block-first-line-centre);');
    expect(meta).toContain('transform: translateY(-50%);');
    // The strip behind Copy is the code's own surface, not the tinted block.
    expect(css).toMatch(
      /\.cinder-code-block--floating-meta \{[^}]*background: var\(--cinder-code-block-background\);/,
    );
  });

  test('a wrapping block breaks at whitespace and splits a token only when it is longer than the line', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.cinder-code-block--wrap \.cinder-code-block__pre, \.cinder-code-block--wrap :where\(pre\.shiki\) \{[^}]*overflow-wrap: break-word;/,
    );
    // Only a flag's own box may break anywhere (a flag longer than the line); lines never do.
    expect(css).not.toMatch(/--wrap \.cinder-code-block__line \{[^}]*overflow-wrap: anywhere/);
  });

  test('the streaming label sits inside the block padding, not on its edge', async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.cinder-code-block--streaming:not\(\.cinder-code-block--floating-meta\) \.cinder-code-block__meta \{[^}]*padding-block-start: var\(--cinder-code-block-padding\);/,
    );
    expect(css).toMatch(
      /\.cinder-code-block--floating-meta \.cinder-code-block__status \{[^}]*margin-inline-end: max\(0px, calc\(var\(--cinder-code-block-padding\) - var\(--cinder-space-1\)\)\);/,
    );
  });

  test('a wrapping block keeps each flag whole and copies the same text', () => {
    const code = 'refund --order 4471 --notify customer';
    const { container } = render(CodeBlock, { code, wrap: true });
    const flags = Array.from(
      container.querySelectorAll('.cinder-code-block__flag'),
      (flag) => flag.textContent,
    );
    expect(flags).toEqual(['--order', '--notify']);
    expect(container.querySelector('pre code')?.textContent).toBe(code);
    const plain = render(CodeBlock, { code });
    expect(plain.container.querySelector('.cinder-code-block__flag')).toBeNull();
  });

  test('a wrapping block draws each line as one element and hangs its continuation rows', async () => {
    const code = 'claude mcp add --transport http interborough http://127.0.0.1:7234/bureau/mcp';
    const { container } = render(CodeBlock, { code, wrap: true });
    const lines = container.querySelectorAll('.cinder-code-block__line');
    expect(lines).toHaveLength(1);
    // The copied text is the code as written, flags and all.
    expect(container.querySelector('pre code')?.textContent).toBe(code);
    expect(lines[0]?.querySelectorAll('.cinder-code-block__flag')).toHaveLength(1);

    const two = render(CodeBlock, { code: 'first\nsecond', wrap: true });
    expect(
      Array.from(
        two.container.querySelectorAll('.cinder-code-block__line'),
        (line) => line.textContent,
      ),
    ).toEqual(['first', 'second']);

    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    // Rows after the first are indented by the hang; the first row gives it back.
    expect(css).toMatch(
      /\.cinder-code-block--wrap \.cinder-code-block__line \{[^}]*--_cinder-code-block-hang: calc\([^;]*\*\s*1ch\s*\);[^}]*padding-inline-start: calc\(var\(--cinder-code-block-padding\) \+ var\(--_cinder-code-block-hang\)\);[^}]*text-indent: calc\(-1 \* var\(--_cinder-code-block-hang\)\);/s,
    );
    // The hang is two characters past the line's own indent, in spaces and in tabs.
    const hang = /--_cinder-code-block-hang: calc\(([^;]*)\);/s.exec(css)?.[1] ?? '';
    expect(hang).toContain('2 +');
    expect(hang).toContain('var(--_cinder-code-block-indent-spaces, 0)');
    expect(hang).toContain('var(--_cinder-code-block-indent-tabs, 0)');
    expect(hang).toContain('var(--cinder-type-tab-size)');
    // The gutter's number is not part of the line's text, so it does not hang with it.
    expect(css).toMatch(
      /\.cinder-code-block--numbered \.cinder-code-block__line::before \{[^}]*text-indent: 0;/s,
    );
    // A flag is a box of its own and does not inherit the indent.
    expect(css).toMatch(
      /\.cinder-code-block--wrap \.cinder-code-block__flag \{[^}]*text-indent: 0;/s,
    );
    // With line numbers the hang is added after the gutter, so the numbers keep their place.
    expect(css).toMatch(
      /\.cinder-code-block--wrap\.cinder-code-block--numbered \.cinder-code-block__line \{[^}]*var\(--_cinder-code-block-gutter-gap\) \+ var\(--_cinder-code-block-hang\)/s,
    );
  });

  test('a wrapped line records its own indent, so its further rows hang under its text', () => {
    const { container } = render(CodeBlock, {
      code: 'top\n    four spaces\n\t\ttwo tabs\n  \tmixed',
      wrap: true,
    });
    const indents = Array.from(
      container.querySelectorAll<HTMLElement>('.cinder-code-block__line'),
      (line) => [
        line.style.getPropertyValue('--_cinder-code-block-indent-spaces'),
        line.style.getPropertyValue('--_cinder-code-block-indent-tabs'),
      ],
    );
    expect(indents).toEqual([
      ['0', '0'],
      ['4', '0'],
      ['0', '2'],
      ['2', '1'],
    ]);
    // A block that does not wrap carries no indent, since nothing hangs.
    const unwrapped = render(CodeBlock, { code: '    indented', lineNumbers: true });
    expect(
      unwrapped.container
        .querySelector<HTMLElement>('.cinder-code-block__line')
        ?.style.getPropertyValue('--_cinder-code-block-indent-spaces'),
    ).toBe('');
  });

  test('highlighted lines of a wrapping block record their indent too', async () => {
    const lines = (code: string) =>
      `<pre class="shiki"><code>${code
        .split('\n')
        .map((line) => `<span class="line">${line}</span>`)
        .join('\n')}</code></pre>`;
    const { container } = render(CodeBlock, {
      code: 'a\n  b',
      language: 'json',
      wrap: true,
      highlighter: (code: string) => lines(code),
    });
    await waitFor(() =>
      expect(container.querySelectorAll('.cinder-code-block__line')).toHaveLength(2),
    );
    const second = container.querySelectorAll<HTMLElement>('.cinder-code-block__line')[1];
    expect(second?.style.getPropertyValue('--_cinder-code-block-indent-spaces')).toBe('2');
    expect(second?.style.getPropertyValue('--_cinder-code-block-indent-tabs')).toBe('0');
  });

  test('a streaming wrapping block stays one run of text, so the caret follows the last character', () => {
    const { container } = render(CodeBlock, { code: 'run --now', wrap: true, streaming: true });
    expect(container.querySelector('.cinder-code-block__line')).toBeNull();
    expect(container.querySelector('pre code')?.lastElementChild?.className).toContain(
      'cinder-code-block__caret',
    );
  });

  test('a wrapping block still shows highlighted code from a highlighter that draws no lines', async () => {
    const { container } = render(CodeBlock, {
      code: 'x',
      language: 'ts',
      wrap: true,
      highlighter: customHighlighter,
    });
    await waitFor(() => expect(container.querySelector('.custom-token')).not.toBeNull());
  });

  test('streaming withholds copy, shows its status, and puts the caret after the last character', () => {
    const { container } = render(CodeBlock, {
      code: 'SELECT id',
      language: 'sql',
      copyable: true,
      streaming: true,
      languageLabelVisible: false,
    });
    const block = container.querySelector('.cinder-code-block');
    expect(block?.classList.contains('cinder-code-block--streaming')).toBe(true);
    expect(block?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.cinder-copy-button')).toBeNull();
    expect(container.querySelector('.cinder-code-block__status')?.textContent).toBe('Writing…');

    const code = container.querySelector('pre code');
    const caret = code?.lastElementChild;
    expect(caret?.classList.contains('cinder-code-block__caret')).toBe(true);
    expect(caret?.getAttribute('aria-hidden')).toBe('true');
    // The caret is drawn, not text: the code reads and copies exactly as written.
    expect(code?.textContent).toBe('SELECT id');
  });

  test('streaming caret is a two-pixel accent bar', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-code-block__caret\s*\{[^}]*inline-size:\s*2px;[^}]*background:\s*var\(--cinder-accent-solid\);/s,
    );
  });

  test('streaming does not highlight until the last token, then copy returns', async () => {
    const highlighter = mock(contextHighlighter);
    const view = renderWithContext(highlighter, {
      code: 'SELECT id',
      language: 'sql',
      copyable: true,
      streaming: true,
    });
    await Promise.resolve();
    expect(highlighter).not.toHaveBeenCalled();

    await view.rerender({
      highlighter,
      component: CodeBlock,
      childProps: { code: 'SELECT id FROM users;', language: 'sql', copyable: true },
    });
    await waitFor(() => expect(highlighter).toHaveBeenCalled());
    expect(view.container.querySelector('.cinder-copy-button')).not.toBeNull();
    expect(view.container.querySelector('.cinder-code-block__caret')).toBeNull();
    expect(view.container.querySelector('.cinder-code-block__status')).toBeNull();
  });

  test('streamingLabel replaces the default status', () => {
    const { container } = render(CodeBlock, {
      code: 'x',
      streaming: true,
      streamingLabel: 'Receiving',
    });
    expect(container.querySelector('.cinder-code-block__status')?.textContent).toBe('Receiving');
  });

  test('copyable=true renders the copy button in iconOnly mode (no text label)', () => {
    const { container } = render(CodeBlock, { code: 'x', copyable: true });
    const button = container.querySelector('.cinder-copy-button');
    expect(button).not.toBeNull();
    expect(button?.querySelector('svg')).not.toBeNull();
    expect(button?.textContent?.trim()).toBe('');
  });

  test('copy button focus ring is inset inside the overflow-hidden shell', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toContain(
      '.cinder-code-block .cinder-code-block__meta .cinder-copy-button:focus-visible',
    );
    expect(css).toContain(
      'box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);',
    );
  });

  test('copy button focus ring remains visible in forced-colors mode', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toContain('@media (forced-colors: active)');
    // The copy-button forced-colors fallback uses the full outline shorthand (not outline-color)
    // so it overpaints the transparent placeholder outline.
    expect(css).toContain('outline: var(--cinder-ring-width) solid ButtonText;');
    expect(css).toContain('box-shadow: none;');
  });

  test('token color follows the color scheme in effect, however it was set', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    // `light-dark()` reads the element's own `color-scheme`, so an app that themes with
    // `color-scheme` or `data-theme` on <html> and never sets `data-cinder-theme` gets dark tokens.
    expect(css).toMatch(
      /span\[style\*='--shiki-light'\]\[style\*='--shiki-dark'\]\s*\{\s*(?:\/\*[^*]*\*\/\s*)?color:\s*light-dark\(var\(--shiki-light\),\s*var\(--shiki-dark\)\);/,
    );
    // No selector that keys the swap to one theme attribute, and no inline-style override to beat.
    expect(css).not.toContain('var(--shiki-dark, inherit)');
    expect(css).not.toMatch(/\[data-cinder-theme=[^\]]*\]\s*\.cinder-code-block/);
  });

  test("github-light's orange takes Cinder's warning text, which meets AA on the inset field", async () => {
    const source = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    // The raw-color marker sits inside each selector, on the line above the color it classifies.
    const css = source.replaceAll(/ *\/\*[\s\S]*?\*\/\n/g, '');
    // A single-theme span is matched on its inline `color:`; a dual-theme span reassigns `--shiki-light`.
    // The lifts belong to Cinder's own surface: `surface="theme"` keeps the theme's colors.
    const scope =
      '.cinder-code-block:where(:not(.cinder-code-block--surface-theme))\n    :where(pre.shiki)\n    ';
    expect(css).toContain(
      `${scope}span[style*='color:#E36209' i] {\n    color: var(--cinder-status-warning-text) !important;`,
    );
    expect(css).toContain(
      `${scope}span[style*='--shiki-light:#E36209' i] {\n    --shiki-light: var(--cinder-status-warning-text) !important;`,
    );
  });

  test('code surface background is one component-owned declaration', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    // One surface: the root (and so the bar) takes the code's own fill, the inset well, and its
    // edge token is transparent unless a consumer sets it.
    expect(css).not.toContain('background: var(--cinder-surface-inset);');
    expect(css).toContain(
      'box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-code-block-edge);',
    );
    expect(css).toContain('background: var(--cinder-code-block-background);');
    expect(css).toContain('background: var(--cinder-code-block-background) !important;');
  });

  test('stable viewport carries inset focus ring (regression #398)', async () => {
    // .cinder-code-block has overflow:hidden, so the standard outset focus ring is
    // clipped. The fix adds an INSET box-shadow ring to the stable focusable
    // viewport. This test locks that pattern so it cannot silently regress.
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toContain('.cinder-code-block__viewport:focus-visible');
    // The ring is an outline pulled inside the box (a negative offset), so it cannot be clipped by
    // the shell, and it paints above the opaque <pre>: an inset box-shadow on the viewport was
    // covered by that <pre> and showed only at the corners.
    expect(css).toMatch(
      /\.cinder-code-block__viewport:focus-visible \{[^}]*outline:\s*var\(--cinder-ring-width\)\s+solid\s+var\(--cinder-ring-color\);\s*outline-offset:\s*calc\(var\(--cinder-ring-width\) \* -1\);/,
    );
    expect(css).not.toMatch(/\.cinder-code-block__viewport:focus-visible \{[^}]*box-shadow: inset/);
  });
});

describe('CodeBlock — highlighter resolution (prop, then context, then none)', () => {
  test('a context-provided highlighter highlights a block with no highlighter prop', async () => {
    const highlighter = mock(contextHighlighter);
    const { container } = renderWithContext(highlighter, { code: 'const x = 1;', language: 'js' });
    await waitFor(() => {
      const block = container.querySelector('.cinder-code-block__highlighted .shiki-context');
      expect(block).not.toBeNull();
      expect(block?.textContent).toBe('const x = 1;');
    });
    expect(highlighter).toHaveBeenCalledTimes(1);
    expect(highlighter).toHaveBeenCalledWith('const x = 1;', 'js');
    // The context highlighter output replaces the plain fallback.
    expect(container.querySelector('.cinder-code-block__pre')).toBeNull();
    expect(
      container.querySelector('.cinder-code-block')?.getAttribute('data-cinder-highlight-state'),
    ).toBe('ready');
  });

  test('an explicit highlighter prop wins over the context highlighter', async () => {
    const fromContext = mock(contextHighlighter);
    const { container } = renderWithContext(fromContext, {
      code: 'const x = 1;',
      language: 'js',
      highlighter: customHighlighter,
    });
    await waitFor(() => {
      expect(container.querySelector('.custom-token')?.textContent).toBe('const x = 1;');
    });
    expect(container.querySelector('.shiki-context')).toBeNull();
    // Prove the context highlighter never ran — not just that its output is absent.
    expect(fromContext).not.toHaveBeenCalled();
  });

  test('with neither a prop nor a context highlighter the block renders unhighlighted', async () => {
    const { container } = render(CodeBlock, { code: 'const x = 1;', language: 'js' });
    // Let any (mistaken) async highlight path settle before asserting.
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector('.cinder-code-block__highlighted')).toBeNull();
    expect(container.querySelector('pre.cinder-code-block__pre')).not.toBeNull();
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe('const x = 1;');
    // The language label still renders: only the colorization is absent.
    expect(container.querySelector('.cinder-code-block__language')?.textContent?.trim()).toBe('js');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test('highlighted state keeps the stable viewport as the keyboard scroll target', async () => {
    const { container } = renderWithContext(contextHighlighter, {
      code: 'const x = 1;',
      language: 'js',
    });
    const viewportBefore = container.querySelector('.cinder-code-block__viewport');
    expect(viewportBefore).not.toBeNull();
    await waitFor(() => {
      expect(container.querySelector('.cinder-code-block__highlighted')).not.toBeNull();
    });
    const viewportAfter = container.querySelector('.cinder-code-block__viewport');
    expect(viewportAfter).toBe(viewportBefore);
    expect(viewportAfter?.getAttribute('tabindex')).toBe('0');
    expect(container.querySelector('pre.cinder-code-block__pre')).toBeNull();
  });

  test('the same viewport remains mounted when highlighting resolves', async () => {
    let resolveHighlight: ((html: string) => void) | undefined;
    const pendingHighlighter: Highlighter = () =>
      new Promise<string>((resolve) => {
        resolveHighlight = resolve;
      });

    const { container } = renderWithContext(pendingHighlighter, {
      code: 'const x = 1;',
      language: 'js',
    });

    await waitFor(() => {
      expect(resolveHighlight).toBeDefined();
      expect(container.querySelector('pre.cinder-code-block__pre')).not.toBeNull();
    });

    const viewportBefore = container.querySelector('.cinder-code-block__viewport');
    expect(viewportBefore).not.toBeNull();
    resolveHighlight?.('<pre class="shiki shiki-context"><code>const x = 1;</code></pre>');

    await waitFor(() => {
      expect(
        container.querySelector('.cinder-code-block__highlighted .shiki-context'),
      ).not.toBeNull();
    });

    expect(container.querySelector('.cinder-code-block__viewport')).toBe(viewportBefore);
  });

  test('a failing context highlighter falls back to escaped plain code (warn names language, never code)', async () => {
    const { container } = renderWithContext(
      async () => {
        throw new Error('chunk load failed');
      },
      { code: 'const secret = "p@ss";', language: 'js' },
    );
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalled();
    });
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(
      'const secret = "p@ss";',
    );
    // Dev warning fired, mentions the language, but NEVER the code content
    // (code blocks may contain secrets). Read from the module-level spy.
    const flattened = warnSpy.mock.calls.flat().map(String).join(' ');
    expect(flattened).toContain('language "js"');
    expect(flattened).not.toContain('p@ss');
    expect(flattened).not.toContain('secret');
  });
});

describe('CodeBlock — explicit highlighter prop', () => {
  test('highlighter output replaces the plain pre/code and renders VERBATIM via {@html}', async () => {
    const { container } = render(CodeBlock, {
      code: 'const x = 1;',
      language: 'js',
      highlighter: customHighlighter,
    });
    await waitFor(() => {
      const token = container.querySelector('.custom-token');
      expect(token).not.toBeNull();
      // Verbatim: the highlighter's exact markup is in the DOM.
      expect(token?.textContent).toBe('const x = 1;');
      expect(container.querySelector('.cinder-code-block__pre')?.outerHTML ?? null).toBeNull();
    });
  });

  test('synchronous highlighter exception falls back to plain code', async () => {
    const { container } = render(CodeBlock, {
      code: 'const x = 1;',
      language: 'js',
      highlighter: () => {
        throw new Error('boom');
      },
    });
    await waitFor(() => {
      expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe('const x = 1;');
    });
  });

  test('async highlighter rejection falls back to plain code', async () => {
    const { container } = render(CodeBlock, {
      code: 'const y = 2;',
      language: 'js',
      highlighter: async () => {
        throw new Error('async boom');
      },
    });
    await waitFor(() => {
      expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe('const y = 2;');
    });
  });

  test('empty highlighter output falls back to escaped plain code', async () => {
    const { container } = render(CodeBlock, {
      code: 'const visible = true;',
      language: 'js',
      highlighter: async () => '',
    });
    await waitFor(() => {
      expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(
        'const visible = true;',
      );
    });
  });
});

describe('CodeBlock — highlight={false} absolute off switch', () => {
  test('highlight={false} keeps language label and escapes plain code with a context highlighter', async () => {
    const fromContext = mock(contextHighlighter);
    const { container } = renderWithContext(fromContext, {
      code: 'const x = 1;',
      language: 'ts',
      highlight: false,
    });
    expect(container.querySelector('.cinder-code-block__language')?.textContent?.trim()).toBe('ts');
    expect(container.querySelector('pre.cinder-code-block__pre')).not.toBeNull();
    // Give any (mistaken) async path a tick to fire, then assert it never did.
    await Promise.resolve();
    expect(fromContext).not.toHaveBeenCalled();
  });

  test('highlight={false} + explicit highlighter → highlighter is NOT called, output escaped', async () => {
    const highlighterSpy = mock(customHighlighter);
    const fromContext = mock(contextHighlighter);
    const { container } = renderWithContext(fromContext, {
      code: '<img src=x onError=alert(1)>',
      language: 'html',
      highlight: false,
      highlighter: highlighterSpy,
    });
    await Promise.resolve();
    // The off switch overrides even an explicit highlighter, and the context one.
    expect(highlighterSpy).not.toHaveBeenCalled();
    expect(fromContext).not.toHaveBeenCalled();
    // Code is escaped via Svelte text interpolation, NOT {@html}.
    const code = container.querySelector('.cinder-code-block__code');
    expect(code?.textContent).toBe('<img src=x onError=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('CodeBlock — safe-path escaping (no {@html} on the plain paths)', () => {
  // The dangerous {@html} path is ONLY a successful prop or context highlight.
  // Every plain-fallback path must escape via Svelte interpolation.
  const malicious = '<img src=x onError=alert(1)><svg onLoad=alert(2)></svg>';

  test('no language → escaped, no injected nodes', () => {
    const { container } = render(CodeBlock, { code: malicious });
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(malicious);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  test('failed context highlight → escaped, no injected nodes', async () => {
    const { container } = renderWithContext(
      async () => {
        throw new Error('load failed');
      },
      { code: malicious, language: 'html' },
    );
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalled();
    });
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(malicious);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  test('empty highlighter output → escaped, no injected nodes', async () => {
    const { container } = render(CodeBlock, {
      code: malicious,
      language: 'html',
      highlighter: async () => '',
    });
    await waitFor(() => {
      expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(malicious);
    });
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('CodeBlock — stale-async cancellation (no trusted-HTML leak)', () => {
  test('a slow stale highlight does not overwrite a newer escaped state', async () => {
    // First highlighter never resolves until we release it; by then the props
    // have changed to highlight={false}. The stale {@html} result must NOT win.
    let releaseStale: ((html: string) => void) | undefined;
    const staleHighlighter: Highlighter = () =>
      new Promise<string>((resolve) => {
        releaseStale = resolve;
      });

    const { container, rerender } = render(CodeBlock, {
      code: 'stale',
      language: 'js',
      highlighter: staleHighlighter,
    });

    await waitFor(() => {
      expect(releaseStale).toBeDefined();
    });

    // Change to the absolute off switch while the first highlight is in flight.
    await rerender({ code: 'fresh', language: 'js', highlight: false });

    // Now release the stale (trusted-HTML) result late.
    releaseStale?.('<div class="stale-token">PWNED</div>');
    await Promise.resolve();
    await Promise.resolve();

    // The latest state wins: escaped plain `fresh`, never the stale token.
    expect(container.querySelector('.stale-token')).toBeNull();
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe('fresh');
  });

  test('changing the highlighter mid-flight renders only the latest result', async () => {
    let releaseFirst: ((html: string) => void) | undefined;
    const firstHighlighter: Highlighter = () =>
      new Promise<string>((resolve) => {
        releaseFirst = resolve;
      });

    const { container, rerender } = render(CodeBlock, {
      code: 'x',
      language: 'js',
      highlighter: firstHighlighter,
    });

    await waitFor(() => {
      expect(releaseFirst).toBeDefined();
    });

    // Swap to a synchronous highlighter that resolves immediately.
    await rerender({
      code: 'x',
      language: 'js',
      highlighter: (code: string) =>
        `<pre class="shiki"><code><span class="latest-token">${code}</span></code></pre>`,
    });

    await waitFor(() => {
      expect(container.querySelector('.latest-token')).not.toBeNull();
    });

    // Release the stale first result late — it must not overwrite the latest.
    releaseFirst?.('<div class="stale-token">stale</div>');
    await Promise.resolve();
    await Promise.resolve();

    expect(container.querySelector('.stale-token')).toBeNull();
    expect(container.querySelector('.latest-token')?.textContent).toBe('x');
  });
});

describe('CodeBlock — long lines and notes stay readable', () => {
  // Layout cannot run here, so the stylesheet contract is pinned.
  test('a note is as wide as the viewport and sticks to its start edge, never as wide as the code', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const start = css.indexOf('.cinder-code-block__annotation {');
    const note = css.slice(start, css.indexOf('}', start));
    expect(note).toContain('position: sticky');
    expect(note).toContain('inset-inline: 0');
    expect(note).toContain('inline-size: 100cqi');
    expect(note).not.toContain('min-inline-size');
  });

  test('the viewport is the size container the note measures against', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const start = css.indexOf('.cinder-code-block__viewport {');
    const viewport = css.slice(start, css.indexOf('}', start));
    expect(viewport).toContain('container-type: inline-size');
  });

  test('the block may shrink below its longest line inside a flex or grid parent', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    const start = css.indexOf('.cinder-code-block {');
    const root = css.slice(start, css.indexOf('}', start));
    expect(root).toContain('min-inline-size: 0');
  });
});

describe('CodeBlock stylesheet: header spacing', () => {
  test('code sits one small step under a header row, except when the row floats over it', async () => {
    const css = await Bun.file(
      new URL('../../../../code-block/src/components/code-block/code-block.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-code-block:not\(\.cinder-code-block--floating-meta\)\s*> \.cinder-code-block__meta\s*\+ \.cinder-code-block__viewport\s*:where\(\.cinder-code-block__pre, pre\.shiki\) \{\s*padding-block-start: var\(--cinder-space-2\) !important;/,
    );
  });
});
