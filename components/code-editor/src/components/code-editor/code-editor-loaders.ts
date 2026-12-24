/**
 * Every part of CodeEditor that loads after the component: the CodeMirror runtime, and one chunk
 * per language. Each is its own literal `import()`, so a bundler splits them apart and a page
 * downloads only the language it asked for; `code-editor.bundle-boundary.test.ts` builds the
 * package and checks it. Held in an object so a test can make a load fail.
 */
import type { Extension } from '@codemirror/state';

import type { CodeEditorLanguage } from './code-editor.types.ts';

export const codeEditorLoaders = {
  runtime: () => import('./code-editor-runtime.ts'),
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
