import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { type ExportTarget } from './cinder-release-library.ts';

const repository = join(import.meta.dir, '..');
const fixtureVersion = '0.0.0';
const foundationSpecifier = /['"]@lostgradient\/foundation(?:\/[^'"]*)?['"]/;

async function run(command: string[], cwd: string): Promise<void> {
  const result = await runWithHangGuard(command, {
    cwd,
    // Packing works through every package and announces each step: the guard bounds the
    // silence between steps, not their sum, which a loaded runner can stretch past it.
    outputIsProgress: true,
  });
  if (!result.success) {
    throw new Error(
      `${command.join(' ')} failed (${result.exitCode}):\n${result.stderr.toString()}\n${result.stdout.toString()}`,
    );
  }
}

/** Packs `name` and returns what the tarball ships: each file's text, keyed by its package path. */
async function packedFiles(name: 'chat' | 'editor'): Promise<Map<string, string>> {
  const scratch = await mkdtemp(join(tmpdir(), `corvidae-vendoring-${name}-`));
  try {
    await run(
      [
        'bun',
        'scripts/pack-cinder-release.ts',
        '--package',
        name,
        '--version',
        fixtureVersion,
        '--markdown-version',
        fixtureVersion,
        '--cinder-version',
        fixtureVersion,
        '--conversationalist-version',
        fixtureVersion,
        '--editor-version',
        fixtureVersion,
        '--outdir',
        scratch,
      ],
      repository,
    );
    const extracted = join(scratch, 'extracted');
    await run(['mkdir', extracted], scratch);
    await run(
      ['tar', '-xzf', join(scratch, `lostgradient-${name}-${fixtureVersion}.tgz`), '-C', extracted],
      scratch,
    );
    const files = new Map<string, string>();
    for (const path of new Bun.Glob('package/**/*').scanSync({ cwd: extracted, dot: true })) {
      if (/\.(?:png|jpe?g|gif|ico|woff2?|svg)$/.test(path)) continue;
      files.set(path.slice('package/'.length), await Bun.file(join(extracted, path)).text());
    }
    return files;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const packed = { chat: await packedFiles('chat'), editor: await packedFiles('editor') };

for (const name of ['chat', 'editor'] as const) {
  test(`the ${name} tarball ships the foundation helpers it uses and never names the workspace`, async () => {
    const files = packed[name];
    expect(files.has('.metadata/component-facts.json')).toBe(false);
    expect(
      await Bun.file(
        join(repository, 'components', name, '.metadata/component-facts.json'),
      ).exists(),
    ).toBe(true);
    const naming = [...files]
      .filter(([, text]) => foundationSpecifier.test(text))
      .map(([path]) => path);
    expect(naming).toEqual([]);
    expect(files.has('src/utilities/clipboard.ts')).toBe(true);
    expect(files.has('.types/src/utilities/clipboard.d.ts')).toBe(true);
    expect(files.has('lib/utilities/clipboard.js')).toBe(true);
    const manifest = JSON.parse(files.get('package.json') ?? '{}') as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies ?? {})).not.toContain('@lostgradient/foundation');
    expect(Object.keys(manifest.peerDependencies ?? {})).not.toContain('@lostgradient/foundation');
  });
}

test('the Editor tarball exposes the focused composer API in each published condition', () => {
  const files = packed.editor;
  const manifest = JSON.parse(files.get('package.json') ?? '{}') as {
    exports: Record<string, ExportTarget>;
  };
  const composer = manifest.exports['./composer'];
  expect(composer).toEqual({
    types: './.types/src/lib/editor/composer.d.ts',
    browser: './lib/lib/editor/composer.js',
    svelte: './lib/lib/editor/composer.js',
    default: './dist/lib/editor/composer.js',
  });
  if (typeof composer !== 'object' || composer === null) throw new Error('Missing composer export');
  for (const target of Object.values(composer)) {
    expect(files.has(target.slice(2)), target).toBe(true);
  }
  const library = files.get('lib/lib/editor/composer.js') ?? '';
  expect(library).toContain('./rich-composer.js');
  expect(library).toContain('../components/markdown-editor/editor-toolbar/link-popover.svelte');
  expect(library).toContain('../components/markdown-editor/prosemirror.css');
  expect(files.has('lib/lib/components/markdown-editor/prosemirror.css')).toBe(true);
  expect(library).not.toContain('/markdown-editor/index.');
  expect(files.get('.types/src/lib/editor/composer.d.ts')).toContain('createRichComposer');
  expect(files.get('.types/src/lib/editor/composer.d.ts')).toContain('LinkPopover');
  expect(files.get('src/lib/editor/composer.ts')).toContain('createRichComposer');
});
