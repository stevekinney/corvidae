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

export const languageLoaders: Record<CodeEditorLanguage, () => Promise<Extension>> = {
  javascript: async () => (await import('./languages/javascript.ts')).language(),
  typescript: async () => (await import('./languages/typescript.ts')).language(),
  markdown: async () => (await import('./languages/markdown.ts')).language(),
  yaml: async () => (await import('./languages/yaml.ts')).language(),
  json: async () => (await import('./languages/json.ts')).language(),
  text: async () => [],
};
