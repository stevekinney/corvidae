/// <reference lib="dom" />
/**
 * `@lostgradient/cinder/enhance` over real server HTML (COR-3482): what it adds, what it copies,
 * what it says, and what it takes away again.
 */
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
  waitUntil,
} from '@lostgradient/testing';

import { cases, variants } from './enhance-cases.test-support.ts';

setupHappyDom();

const { default: Fixture } = await import('./enhance.fixture.svelte');
const { enhance } = await import('./index.ts');

const FIXTURE_SOURCE = join(import.meta.dir, 'enhance.fixture.svelte');

const pageProps = {
  blocks: [
    { code: 'const a = 1;\n', drawn: 'highlighter' as const },
    { code: 'b()', filename: 'b.ts' },
    { code: 'not copyable', copyable: false },
  ],
  tables: true,
};

// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(FIXTURE_SOURCE);
const [matrixHtml, pageHtml] = await Promise.all([
  renderSvelteOnServer(FIXTURE_SOURCE, { blocks: cases.map((entry) => entry.block) }),
  renderSvelteOnServer(FIXTURE_SOURCE, pageProps),
]);

type Written = { text?: string | undefined; html?: string | undefined };
let written: Written[] = [];
let refuse = false;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalItem = globalThis.ClipboardItem;
const originalExecCommand = document.execCommand;

class RecordedItem {
  constructor(readonly parts: Record<string, Blob | Promise<Blob>>) {}
}

beforeEach(() => {
  written = [];
  refuse = false;
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: RecordedItem });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (refuse) throw new Error('refused');
        written.push({ text });
      },
      write: async ([item]: RecordedItem[]) => {
        if (refuse) throw new Error('refused');
        const read = async (type: string) => {
          const blob = await item?.parts[type];
          return blob?.text();
        };
        written.push({ text: await read('text/plain'), html: await read('text/html') });
      },
    },
  });
  document.execCommand = () => false;
});

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  document.body.replaceChildren();
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: originalItem });
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  document.execCommand = originalExecCommand;
});

function mount(html: string): HTMLElement {
  const root = document.createElement('main');
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

const buttons = (root: ParentNode, kind: string): HTMLButtonElement[] => [
  ...root.querySelectorAll<HTMLButtonElement>(`button[data-cinder-enhance="${kind}"]`),
];

async function enhanced(html: string, expected: number) {
  const root = mount(html);
  const cleanup = enhance(root);
  cleanups.push(cleanup);
  await waitUntil(() => root.querySelectorAll('button[data-cinder-enhance]').length === expected);
  return { root, cleanup };
}

/** The live region beside a button. */
const said = (button: HTMLButtonElement) => button.nextElementSibling?.textContent;

describe('copying a code block', () => {
  test('gives back the source exactly, however the block draws it', async () => {
    const copyable = cases.length;
    const { root } = await enhanced(matrixHtml, copyable * 2);
    const copies = buttons(root, 'code');
    expect(copies).toHaveLength(copyable);

    for (const button of copies) button.click();
    await waitUntil(() => written.length === copyable);

    const wrong = cases.flatMap((entry, index) =>
      written[index]?.text === entry.block.code
        ? []
        : [{ case: entry.name, copied: written[index]?.text, source: entry.block.code }],
    );
    expect(wrong).toEqual([]);
  });

  test('carries the source only where the text of the block cannot give it back', () => {
    const blocks = mount(matrixHtml).querySelectorAll('.cinder-code-block');
    const carried = cases
      .filter((_, index) => blocks[index]?.hasAttribute('data-cinder-copy-source'))
      .map((entry) => entry.name);
    const exact = ['one', 'empty lines', 'tabs', 'trailing spaces', 'markup', 'unicode', 'CRLF'];

    for (const variant of Object.keys(variants).slice(0, 6)) {
      for (const source of exact) expect(carried).not.toContain(`${source}, ${variant}`);
    }
    for (const variant of Object.keys(variants).slice(0, 6)) {
      expect(carried).toContain(`lone CR, ${variant}`);
      expect(carried).toContain(`mixed endings, ${variant}`);
    }
    expect(carried).toContain('one, a highlighter that rewrites the text');
  });
});

describe('server HTML', () => {
  test('has a place for each copy button and no button, and hydration fills it', async () => {
    const server = mount(pageHtml);
    expect(server.querySelectorAll('.cinder-code-block__copy-slot')).toHaveLength(2);
    expect(server.querySelector('button.cinder-copy-button')).toBeNull();
    expect(server.querySelectorAll('[data-cinder-copy]')).toHaveLength(2);
    server.remove();

    const result = hydrateServerHtml(Fixture, pageHtml, pageProps);
    cleanups.push(result.cleanup);
    await tick();

    expect(result.warnings).toEqual([]);
    expect(
      result.container.querySelectorAll('.cinder-code-block__copy-slot button.cinder-copy-button'),
    ).toHaveLength(2);
    // `enhance` on a hydrated page adds no second Copy.
    cleanups.unshift(enhance(result.container));
    await waitUntil(() => buttons(result.container, 'image').length === 2);
    expect(buttons(result.container, 'code')).toHaveLength(0);
  });
});

describe('enhance', () => {
  // Two copyable blocks, each with Copy and the image copy, and one visible table.
  const additions = 5;

  test('adds each control once, and only to what can be copied', async () => {
    const { root } = await enhanced(pageHtml, additions);
    cleanups.push(enhance(root));
    // The second call loads the same three behaviors, after which there is still one of each.
    await enhanced(pageHtml, additions);

    expect(buttons(root, 'code')).toHaveLength(2);
    expect(buttons(root, 'image')).toHaveLength(2);
    expect(buttons(root, 'table')).toHaveLength(1);
    expect(buttons(root, 'code').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Copy typescript code',
      'Copy typescript code',
    ]);
    expect(buttons(root, 'table')[0]?.getAttribute('aria-label')).toBe('Copy table: People');
    expect(root.querySelector('.cinder-sr-only button[data-cinder-enhance]')).toBeNull();
    expect(
      buttons(root, 'table')[0]?.parentElement?.nextElementSibling?.matches(
        '.cinder-table-container',
      ),
    ).toBe(true);
  });

  test('takes away everything it added', async () => {
    const before = mount(pageHtml).innerHTML;
    document.body.replaceChildren();

    const { root, cleanup } = await enhanced(pageHtml, additions);
    cleanup();

    expect(root.innerHTML).toBe(before);
  });

  test('adds nothing when it is taken away before its behaviors arrive', async () => {
    const root = mount(pageHtml);
    const before = root.innerHTML;
    enhance(root)();
    // A later call resolves the same imports after the first call's did.
    await enhanced(pageHtml, additions);

    expect(root.innerHTML).toBe(before);
  });

  test('copies a table as Markdown and as HTML', async () => {
    const { root } = await enhanced(pageHtml, additions);
    buttons(root, 'table')[0]?.click();
    await waitUntil(() => written.length === 1);

    expect(written[0]?.text).toBe(
      ['| Name | Role |', '| --- | --- |', '| Ada | Author \\| editor |', '| Grace \\<3 |  |'].join(
        '\n',
      ),
    );
    expect(written[0]?.html).toContain('<thead><tr><th');
    expect(written[0]?.html).toContain('>Grace &lt;3</td>');
    expect(written[0]?.html).not.toContain('class=');
  });

  test('announces success and failure with CopyButton’s words', async () => {
    const { root } = await enhanced(pageHtml, additions);
    const [code] = buttons(root, 'code');
    const [table] = buttons(root, 'table');
    if (!code || !table) throw new Error('The buttons are missing.');

    code.click();
    table.click();
    await waitUntil(() => said(code) === 'Code copied' && said(table) === 'Copied');
    expect(code.hasAttribute('data-cinder-copied')).toBe(true);

    refuse = true;
    code.click();
    table.click();
    await waitUntil(() => said(code) === 'Copy failed' && said(table) === 'Copy failed');
  });

  test('announces a picture that could not be copied', async () => {
    refuse = true;
    const { root } = await enhanced(pageHtml, additions);
    const [image] = buttons(root, 'image');
    if (!image) throw new Error('The button is missing.');

    image.click();
    await waitUntil(() => said(image) === 'Copy failed');
  });
});
