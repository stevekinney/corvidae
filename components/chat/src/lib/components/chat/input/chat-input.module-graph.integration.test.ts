/**
 * The composer's editor engine (Milkdown and ProseMirror, through `@lostgradient/editor`) loads only
 * when a composer mounts in a browser: importing Chat's entry module does not load it, and neither
 * does rendering Chat on the server. Each import runs in a fresh Bun process, because this test
 * process has long since loaded the engine through other test files, and reports every module in
 * Bun's loader registry (`require.cache`, which lists ES modules as well as CommonJS ones).
 *
 * The positive control mounts a real composer and waits for its engine. It must find Milkdown and
 * ProseMirror, so a registry that stopped listing modules would fail here rather than pass
 * vacuously. Its graph also excludes editors the composer never uses.
 */

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { describe, expect, it } from 'bun:test';

const PACKAGE_ROOT = new URL('../../../../../', import.meta.url).pathname;
const ENGINE_MODULE_PATH = /\/node_modules\/(?:@milkdown\/|prosemirror-)/;

/** Run `body` in a fresh Bun process after it registers the Svelte loader, and list its modules. */
async function modulesLoaded(generate: 'client' | 'server', body: string): Promise<string[]> {
  const childSource = `
    import { setupHappyDom, sveltePlugin } from '@lostgradient/testing';
    import { plugin } from 'bun';
    ${generate === 'client' ? 'setupHappyDom();' : ''}
    await plugin(sveltePlugin({ generate: ${JSON.stringify(generate)} }));
    ${body}
    process.stdout.write(JSON.stringify(Object.keys(require.cache)));
  `;
  const conditions = generate === 'client' ? ['--conditions', 'browser'] : [];
  const child = spawnWithHangGuard(
    [process.execPath, ...conditions, '--conditions', 'svelte', '-e', childSource],
    { cwd: PACKAGE_ROOT, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`[module-graph] child Bun exited ${exitCode}:\n${stderr}`);
  }
  const loaded: unknown = JSON.parse(stdout.slice(stdout.indexOf('[')));
  if (!Array.isArray(loaded) || !loaded.every((path) => typeof path === 'string')) {
    throw new Error(`[module-graph] unexpected child output: ${stdout.slice(0, 200)}`);
  }
  return loaded;
}

const entryPath = new URL('../../../../index.ts', import.meta.url).pathname;
const chatPath = new URL('../chat.svelte', import.meta.url).pathname;
const buildersPath = new URL('../builders.ts', import.meta.url).pathname;
const composerSupportPath = new URL('./rich-composer-test-support.ts', import.meta.url).pathname;

// The fresh Bun processes are the behavior under test (a clean module registry), so they run here
// at module scope, off the per-test clock, and the tests only assert.
const [entryModules, serverModules, engineModules] = await Promise.all([
  modulesLoaded('client', `await import(${JSON.stringify(entryPath)});`),
  modulesLoaded(
    'server',
    `
      const { render } = await import('svelte/server');
      const { default: Chat } = await import(${JSON.stringify(chatPath)});
      const { createConversation } = await import(${JSON.stringify(buildersPath)});
      const { body } = render(Chat, {
        props: { id: 'server', conversation: createConversation({ id: 'server' }) },
      });
      if (!body.includes('chat-input-editor')) throw new Error('Chat rendered no composer');
    `,
  ),
  modulesLoaded(
    'client',
    `
      const { render, fireEvent } = await import('@testing-library/svelte');
      const { tick } = await import('svelte');
      const { commandModifier, pressKey, replaceTextIn, selectAllIn } = await import('@lostgradient/testing/content-editable');
      const { default: Chat } = await import(${JSON.stringify(chatPath)});
      const { createConversation } = await import(${JSON.stringify(buildersPath)});
      const { composerEditor } = await import(${JSON.stringify(composerSupportPath)});
      const { container } = render(Chat, {
        id: 'mounted', conversation: createConversation({ id: 'mounted' }),
      });
      const editor = await composerEditor(container);
      await replaceTextIn(editor, 'word');
      await selectAllIn(editor);
      await pressKey(editor, 'k', { ...commandModifier(), shiftKey: true });
      const url = document.querySelector('input[type="url"]');
      if (url === null) throw new Error('The mounted composer opened no link popover');
      await fireEvent.input(url, { target: { value: 'https://example.com' } });
      await fireEvent.keyDown(url, { key: 'Enter' });
      await tick();
      if (editor.querySelector('a')?.getAttribute('href') !== 'https://example.com') {
        throw new Error('The composer link popover did not insert a link');
      }
    `,
  ),
]);

describe('the composer editor engine loads only in a mounted browser composer', () => {
  it("importing Chat's entry module loads no Milkdown or ProseMirror module", () => {
    expect(entryModules.some((path) => path.endsWith('/chat/input/chat-input.svelte'))).toBe(true);
    expect(entryModules.filter((path) => ENGINE_MODULE_PATH.test(path))).toEqual([]);
  });

  it('rendering Chat on the server loads no Milkdown or ProseMirror module', () => {
    expect(serverModules.some((path) => path.endsWith('/chat/input/chat-input.svelte'))).toBe(true);
    expect(serverModules.filter((path) => ENGINE_MODULE_PATH.test(path))).toEqual([]);
  });

  it('positive control: mounting the composer loads Milkdown and ProseMirror without unrelated editors', () => {
    expect(engineModules.some((path) => path.endsWith('/editor/src/lib/editor/composer.ts'))).toBe(
      true,
    );
    expect(
      engineModules.some((path) =>
        path.endsWith('/markdown-editor/editor-toolbar/link-popover.svelte'),
      ),
    ).toBe(true);
    expect(engineModules.some((path) => /\/node_modules\/@milkdown\//.test(path))).toBe(true);
    expect(engineModules.some((path) => /\/node_modules\/prosemirror-/.test(path))).toBe(true);
    expect(
      engineModules.filter((path) =>
        /\/editor\/src\/lib\/(?:session|diff-review-state|components\/(?:diff-review|diff-viewer|review-editor|diff-review-comments))\//.test(
          path,
        ),
      ),
    ).toEqual([]);
    expect(
      engineModules.filter(
        (path) =>
          /\/editor\/src\/lib\/components\/markdown-editor\/.*\.svelte$/.test(path) &&
          !path.endsWith('/editor-toolbar/link-popover.svelte'),
      ),
    ).toEqual([]);
  });
});
