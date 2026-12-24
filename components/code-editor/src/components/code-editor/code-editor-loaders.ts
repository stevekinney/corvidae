/**
 * Every part of CodeEditor that loads after the component: the CodeMirror runtime, and one chunk
 * per language. Each is its own literal `import()`, so a bundler splits them apart and a page
 * downloads only the language it asked for; `code-editor.bundle-boundary.test.ts` builds the
 * package and checks it. Held in an object so a test can make a load fail.
 */
import type { Extension } from '@codemirror/state';

import type { CodeEditorLanguage } from './code-editor.types.ts';

let runtimeChunk: Promise<typeof import('./code-editor-runtime.ts')> | undefined;

export const codeEditorLoaders = {
  // Kept once fetched: importing a loaded module again still waits for a turn of the event loop,
  // and a later editor would mount that much after it renders. A failed fetch is tried again.
  runtime: () =>
    (runtimeChunk ??= import('./code-editor-runtime.ts').catch((error: unknown) => {
      runtimeChunk = undefined;
      throw error;
    })),
};

async function extensionOf(chunk: Promise<{ language: () => Extension }>): Promise<Extension> {
  const loaded = await chunk;
  return loaded.language();
}

export const languageLoaders: Record<CodeEditorLanguage, () => Promise<Extension>> = {
  javascript: () => extensionOf(import('./languages/javascript.ts')),
  typescript: () => extensionOf(import('./languages/typescript.ts')),
  markdown: () => extensionOf(import('./languages/markdown.ts')),
  yaml: () => extensionOf(import('./languages/yaml.ts')),
  json: () => extensionOf(import('./languages/json.ts')),
  text: async () => [],
};
