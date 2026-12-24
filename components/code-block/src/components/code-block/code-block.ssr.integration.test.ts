/// <reference lib="dom" />
/**
 * CodeBlock highlights in the server HTML (COR-3470). A synchronous `highlighter` and
 * `highlightedHtml` are both drawn by the server, with the line numbers and notes the props ask
 * for, and the browser hydrates that HTML without drawing plain code or highlighting it twice.
 */
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: Fixture, highlight } =
  await import('../../test/fixtures/code-block-ssr-fixture.svelte');

const FIXTURE_SOURCE = join(
  import.meta.dir,
  '..',
  '..',
  'test',
  'fixtures',
  'code-block-ssr-fixture.svelte',
);

const code = 'const first = 1;\n\nconst second = "<img src=x onerror=alert(1)>";\n';
const message = '<b onclick="alert(1)">A note</b> & "more"';
const annotations = [{ line: 3, message }];

const lined = { code, lineNumbers: true, annotations, wrap: true, copyable: true };
const paths = {
  highlighter: { ...lined, kind: 'sync' as const, language: 'typescript' },
  // A `language` and a highlighter too: `highlightedHtml` must win over both.
  highlightedHtml: {
    ...lined,
    kind: 'sync' as const,
    language: 'typescript',
    highlightedHtml: highlight(code),
  },
};

// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(FIXTURE_SOURCE);
const render = (props: Record<string, unknown>) => renderSvelteOnServer(FIXTURE_SOURCE, props);
const [highlighterHtml, buildTimeHtml, asyncHtml, rejectingHtml, unlinedHtml, offHtml] =
  await Promise.all([
    render(paths.highlighter),
    render(paths.highlightedHtml),
    render({ kind: 'async', code, language: 'typescript' }),
    render({ kind: 'rejects', code, language: 'typescript' }),
    render({
      code,
      lineNumbers: true,
      highlightedHtml: '<code class="cinder-json">no line elements</code>',
    }),
    render({ code, highlight: false, highlightedHtml: highlight(code) }),
  ]);
const serverCallsHtml = await renderSvelteOnServer(
  join(FIXTURE_SOURCE, '..', 'code-block-server-calls-fixture.svelte'),
);

// COR-3481: a filename and highlighted lines, over highlighted and plain code.
const filename = 'src/<img src=x onerror=alert(1)>/totals.ts';
// No `>` in this code: happy-dom splits a server-rendered text node at a raw `>`, which a browser
// does not, and Svelte then reports a mismatch for any plain numbered block (on `main` too).
const markedCode = 'const first = 1;\n\nconst second = "<b";\n';
const named = {
  code: markedCode,
  language: 'typescript',
  copyable: true,
  filename,
  highlightedLines: [[1, 2]] as [number, number][],
};
const marked = {
  highlighter: { ...named, kind: 'sync' as const },
  highlightedHtml: { ...named, highlightedHtml: highlight(markedCode) },
  plain: named,
};
const markedCases = Object.entries(marked).flatMap(([path, props]) =>
  [
    { name: path, props },
    {
      name: `${path} with line numbers, notes and wrap`,
      props: {
        ...props,
        lineNumbers: true,
        annotations: [{ line: 3, message: 'A <b note' }],
        wrap: true,
      },
    },
  ].map((entry) => entry),
);
const markedHtml = await Promise.all(markedCases.map((entry) => render(entry.props)));

const serverHtml = { highlighter: highlighterHtml, highlightedHtml: buildTimeHtml };

function parse(html: string): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  const root = container.querySelector<HTMLElement>('.cinder-code-block');
  if (!root) throw new Error('No code block in the server HTML.');
  return root;
}

const state = (root: HTMLElement) => root.getAttribute('data-cinder-highlight-state');

afterEach(() => {
  document.body.replaceChildren();
});

for (const path of ['highlighter', 'highlightedHtml'] as const) {
  describe(`CodeBlock server HTML from ${path}`, () => {
    test('holds the highlighted code and says it is ready', () => {
      const root = parse(serverHtml[path]);

      expect(state(root)).toBe('ready');
      expect(root.querySelector('pre.shiki.night-owl span[style]')).not.toBeNull();
      expect(root.querySelector('.cinder-code-block__pre')).toBeNull();
    });

    test('numbers the lines and writes the note as text under its line', () => {
      const root = parse(serverHtml[path]);
      const lines = root.querySelectorAll('pre.shiki code > .line.cinder-code-block__line');

      // The trailing newline is not a line of its own, as in the plain rendering.
      expect(lines).toHaveLength(3);
      expect(root.style.getPropertyValue('--_cinder-code-block-digits')).toBe('1');
      expect(lines[2]?.classList.contains('cinder-code-block__line--danger')).toBe(true);
      const note = lines[2]?.nextElementSibling;
      expect(note?.matches('small.cinder-code-block__annotation[role="note"]')).toBe(true);
      expect(note?.textContent).toBe(message);
      expect(root.querySelector('b, img')).toBeNull();
    });

    test('hydrates without a warning, without plain code and without highlighting again', async () => {
      let calls = 0;
      const written: string[] = [];
      let plainDrawn = false;
      const observer = new MutationObserver(() => {
        plainDrawn ||= document.querySelector('.cinder-code-block__pre') !== null;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            written.push(text);
          },
        },
      });

      const result = hydrateServerHtml(Fixture, serverHtml[path], {
        ...paths[path],
        onHighlight: () => {
          calls += 1;
        },
      });
      await tick();
      try {
        expect(result.warnings).toEqual([]);
        expect(calls).toBe(path === 'highlighter' ? 1 : 0);
        expect(plainDrawn).toBe(false);
        expect(result.container.querySelector('.cinder-code-block__pre')).toBeNull();
        expect(result.container.querySelectorAll('.cinder-code-block__line')).toHaveLength(3);
        expect(result.container.querySelectorAll('.cinder-code-block__annotation')).toHaveLength(1);

        result.container.querySelector<HTMLButtonElement>('.cinder-copy-button')?.click();
        await tick();
        expect(written).toEqual([code]);
      } finally {
        observer.disconnect();
        await result.cleanup();
      }
    });
  });
}

describe('CodeBlock server HTML with a filename and highlighted lines', () => {
  for (const [index, { name, props }] of markedCases.entries()) {
    test(`holds both, from ${name}, and hydrates without a warning`, async () => {
      const root = parse(markedHtml[index] ?? '');

      expect(root.getAttribute('role')).toBe('group');
      expect(root.getAttribute('aria-label')).toBe(filename);
      expect(root.querySelector('.cinder-code-block__filename')?.textContent).toBe(filename);
      expect(root.querySelector('img')).toBeNull();
      expect(root.querySelectorAll('.cinder-code-block__line')).toHaveLength(3);
      expect(
        [...root.querySelectorAll('.cinder-code-block__line--highlighted')].map(
          (line) => line.textContent,
        ),
      ).toEqual(markedCode.split('\n').slice(0, 2));

      const result = hydrateServerHtml(Fixture, markedHtml[index] ?? '', props);
      await tick();
      try {
        expect(result.warnings).toEqual([]);
        expect(
          result.container.querySelector('.cinder-code-block')?.getAttribute('aria-label'),
        ).toBe(filename);
        expect(
          result.container.querySelectorAll('.cinder-code-block__line--highlighted'),
        ).toHaveLength(2);
      } finally {
        await result.cleanup();
      }
    });
  }
});

describe('CodeBlock server HTML without a synchronous highlight', () => {
  test('an asynchronous highlighter leaves the server HTML plain', () => {
    for (const html of [asyncHtml, rejectingHtml]) {
      const root = parse(html);
      expect(state(root)).toBe('plain');
      expect(root.querySelector('pre.shiki')).toBeNull();
      expect(root.querySelector('.cinder-code-block__code')?.textContent).toBe(code);
    }
  });

  test('a highlighter that returned a promise is not called again on the server', () => {
    expect(serverCallsHtml).toContain('<output>1</output>');
  });

  test('highlighted HTML with no line elements renders the plain numbered code', () => {
    const root = parse(unlinedHtml);

    expect(root.querySelector('.cinder-json')).toBeNull();
    expect(root.querySelectorAll('.cinder-code-block__pre .cinder-code-block__line')).toHaveLength(
      3,
    );
  });

  test('highlight={false} ignores highlightedHtml', () => {
    const root = parse(offHtml);

    expect(state(root)).toBe('plain');
    expect(root.querySelector('pre.shiki')).toBeNull();
  });
});
