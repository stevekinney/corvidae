import { $ } from 'bun';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sveltePlugin } from '../testing/testing/src/svelte-plugin.ts';
import { sourceConditionViolations, type ExportTarget } from './cinder-release-library.ts';

const [name, tarball, ...upstreamTarballs] = process.argv.slice(2);
if (!name || !['markdown', 'cinder', 'editor', 'chat', 'cinder-mcp'].includes(name) || !tarball) {
  throw new Error(
    'Usage: bun scripts/verify-cinder-release.ts <package> <tarball> [upstream-tarballs...]',
  );
}
const scratch = await mkdtemp(join(tmpdir(), 'corvidae-release-consumer-'));
try {
  await Bun.write(join(scratch, 'package.json'), '{"private":true,"type":"module"}');
  await $`npm install --ignore-scripts --no-audit --no-fund ${[tarball, ...upstreamTarballs].map((file) => resolve(file))}`.cwd(
    scratch,
  );
  const consumer = join(scratch, 'verify.ts');
  await copyFile(join(import.meta.dir, 'cinder-release-consumer.ts'), consumer);
  await $`node ${consumer} ${name}`.cwd(scratch);
  if (name === 'markdown') await $`bun ${consumer} ${name}`.cwd(scratch);
  if (name === 'cinder' || name === 'editor' || name === 'chat') {
    const entry = join(scratch, 'browser.ts');
    await Bun.write(
      entry,
      {
        cinder:
          'export { default as Button } from "@lostgradient/cinder/button"; import "@lostgradient/cinder/styles";',
        editor: 'export { default as MarkdownEditor } from "@lostgradient/editor/markdown-editor";',
        chat: 'export { default as Chat } from "@lostgradient/chat"; import "@lostgradient/chat/styles";',
      }[name],
    );
    const installed: { exports: Record<string, ExportTarget> } = await Bun.file(
      join(scratch, 'node_modules/@lostgradient', name, 'package.json'),
    ).json();
    const sourceConditions = sourceConditionViolations(Object.entries(installed.exports));
    if (sourceConditions.length > 0) {
      throw new Error(
        `${name} exports resolve to TypeScript source:\n${sourceConditions.join('\n')}`,
      );
    }
    // The conditions a Svelte-aware bundler resolves with. The plugin is the only configuration.
    const result = await Bun.build({
      entrypoints: [entry],
      target: 'browser',
      conditions: ['browser', 'svelte'],
      metafile: true,
      plugins: [sveltePlugin({ generate: 'client', development: false })],
    });
    if (!result.success) throw new AggregateError(result.logs, `Browser build of ${name} failed`);
    if (!result.outputs.some((output) => output.path.endsWith('.css'))) {
      throw new Error(`Browser build of ${name} did not emit CSS`);
    }
    const inputs = Object.keys(result.metafile?.inputs ?? {}).filter((input) =>
      input.includes(`node_modules/@lostgradient/${name}/`),
    );
    // Stylesheets still resolve from `src`; code resolves from `lib` and from nowhere else.
    const code = inputs.filter((input) => /\.(?:[cm]?[jt]s|svelte)$/.test(input));
    if (
      !code.some((input) => input.includes(`/${name}/lib/`)) ||
      code.some((input) => !input.includes(`/${name}/lib/`))
    ) {
      throw new Error(
        `Browser build of ${name} did not resolve the library output: ${inputs.slice(0, 5).join(', ')}`,
      );
    }
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
