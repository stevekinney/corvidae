/**
 * What a page downloads for a CodeEditor, read from a built bundle. The component's public entry
 * is built the way a consumer builds it, with code splitting. A page then loads the entry, the
 * editor runtime, and the chunk of the one language it asked for, each with everything that chunk
 * imports statically; the test reads which parser packages those files hold.
 *
 * The build starts at module load, so its time is not charged to any one test.
 */
import { resolve } from 'node:path';

import { sveltePlugin } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, 'index.ts')],
  target: 'browser',
  format: 'esm',
  conditions: ['browser', 'svelte'],
  splitting: true,
  metafile: true,
  plugins: [sveltePlugin({ generate: 'client', injectCss: true })],
});
if (!result.success) throw new AggregateError(result.logs, 'CodeEditor failed to build');
if (result.metafile === undefined) throw new Error('CodeEditor emitted no metafile');
const outputs = new Map(Object.entries(result.metafile.outputs));

/** The output that is the chunk for one source file. */
function chunkOf(sourceFile: string): string {
  const found = [...outputs].find(([, output]) => output.entryPoint?.endsWith(sourceFile));
  if (!found) throw new Error(`No chunk was built for ${sourceFile}`);
  return found[0];
}

/** Every source file in `chunks` and in the chunks they import statically. */
function downloaded(chunks: readonly string[]): string[] {
  const seen = new Set<string>();
  const pending = [...chunks];
  const inputs: string[] = [];
  while (pending.length > 0) {
    const path = pending.pop();
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    const output = outputs.get(path);
    if (!output) throw new Error(`The metafile has no output ${path}`);
    inputs.push(...Object.keys(output.inputs));
    for (const imported of output.imports) {
      // The metafile marks an import it left out of the bundle, which its types do not declare.
      const external = 'external' in imported && imported.external === true;
      if (imported.kind !== 'dynamic-import' && !external) pending.push(imported.path);
    }
  }
  return inputs;
}

/** The names of the packages matching `pattern` that `inputs` come from. */
function packages(inputs: readonly string[], pattern: RegExp): string[] {
  const names = inputs.flatMap((input) => pattern.exec(input)?.[1] ?? []);
  return [...new Set(names)].toSorted();
}

const PARSERS =
  /node_modules\/(@codemirror\/lang-[a-z]+|@lezer\/(?:css|html|javascript|json|markdown|yaml))\//;
const EDITOR = /node_modules\/(@codemirror\/[a-z-]+|@lezer\/[a-z]+)\//;

describe('CodeEditor — bundle boundary (AC1)', () => {
  const entry = chunkOf('code-editor/index.ts');

  test('the component loads no CodeMirror module until an editor mounts', () => {
    expect(packages(downloaded([entry]), EDITOR)).toEqual([]);
  });

  test('the editor runtime carries no language', () => {
    const runtime = downloaded([entry, chunkOf('code-editor-runtime.ts')]);

    expect(packages(runtime, EDITOR)).toContain('@codemirror/view');
    expect(packages(runtime, PARSERS)).toEqual([]);
  });

  test.each([
    ['javascript', ['@codemirror/lang-javascript', '@lezer/javascript']],
    ['typescript', ['@codemirror/lang-javascript', '@lezer/javascript']],
    ['markdown', ['@lezer/markdown']],
    ['yaml', ['@codemirror/lang-yaml', '@lezer/yaml']],
    ['json', ['@codemirror/lang-json', '@lezer/json']],
  ])('%s loads its own parser and no other', (language, expected) => {
    const page = downloaded([
      entry,
      chunkOf('code-editor-runtime.ts'),
      chunkOf(`languages/${language}.ts`),
    ]);

    expect(packages(page, PARSERS)).toEqual(expected);
  });
});
