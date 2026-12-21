import { describe, expect, test } from 'bun:test';

import { directoryGlob, workspaceParentDirectories } from './workspace-directories.ts';
import {
  isInsideDirectory,
  readAliasTargets,
  resolveAliasImport,
} from './workspace-import-alias.ts';
import {
  assertExternalDeclaration,
  importedPackageNames,
  isFormerPackageName,
  readManifest,
  readWorkspaceSources,
  root,
} from './workspace-imports-support.ts';

describe('workspace imports', () => {
  test('a nested directory with its own package.json is not its workspace source', async () => {
    const sources = await readWorkspaceSources('testing/workerd');
    const files = sources.map(({ file }) => file);
    expect(files).toContain('src/index.ts');
    expect(files.filter((file) => file.startsWith('consumer/'))).toEqual([]);
  });
  test('import scanning finds former package names without treating text fixtures as imports', () => {
    const source = `
      import { createConversation } from 'conversationalist';
      export { tool } from 'armorer';
      const runtime = import('@lostgradient/weft/storage');
      const example = "import { fake } from 'bureau';";
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set(['conversationalist', 'armorer', '@lostgradient/weft/storage']),
    );
  });
  test('scans type imports, CommonJS imports and explicit module resolution', () => {
    const source = `
      type Tool = import('armorer').Tool;
      import Memory = require('memory');
      const workflow = require('@lostgradient/weft');
      const lifecycle = require.resolve('lifecycle');
      const editor = import.meta.resolve('@lostgradient/editor');
      const editorSource = Bun.resolveSync('@lostgradient/editor', import.meta.dir);
      const chatSource = await Bun.resolve('@lostgradient/chat', import.meta.dir);
      mock.module('@floating-ui/dom', () => ({}));
      const ignored = "require('bureau')";
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set([
        'armorer',
        'memory',
        '@lostgradient/weft',
        'lifecycle',
        '@lostgradient/editor',
        '@lostgradient/editor',
        '@lostgradient/chat',
        '@floating-ui/dom',
      ]),
    );
  });
  test('accepts cloudflare: runtime modules and still refuses an undeclared package', () => {
    const source = `
      import { DurableObject } from 'cloudflare:workers';
      import { env } from 'cloudflare:test';
    `;
    for (const name of importedPackageNames(source, 'worker.ts')) {
      expect(() => assertExternalDeclaration(name, {}, 'worker.ts')).not.toThrow();
    }
    expect(() => assertExternalDeclaration('cloudflare', {}, 'worker.ts')).toThrow();
    expect(() => assertExternalDeclaration('cloudflared-tools', {}, 'worker.ts')).toThrow();
    expect(() => assertExternalDeclaration('undeclared-package', {}, 'worker.ts')).toThrow();
  });
  test('resolves a ~/ import through the workspace tsconfig paths and keeps every other import a package', () => {
    const interborough = 'applications/interborough';
    const targets = readAliasTargets(root, interborough);
    expect(targets).toEqual(['./*']);
    expect(resolveAliasImport('~/fixtures/service.ts', interborough, targets)).toBe(
      `${interborough}/fixtures/service.ts`,
    );
    // A specifier that is not the alias, or a workspace that maps no alias, resolves to nothing.
    expect(resolveAliasImport('@lostgradient/weft', interborough, targets)).toBeUndefined();
    expect(readAliasTargets(root, 'packages/velveteen')).toEqual([]);
    expect(resolveAliasImport('~/x.ts', 'packages/velveteen', [])).toBeUndefined();
    // The alias stays a package named `~` where nothing maps it, and an undeclared one still fails.
    expect(() => assertExternalDeclaration('~/x.ts', {}, 'consumer.ts')).toThrow();
    expect(() => assertExternalDeclaration('undeclared-package', {}, 'consumer.ts')).toThrow();
    // A mapping that leaves the workspace is caught by the containment check, not allowed through.
    const escaped = resolveAliasImport('~/../../packages/x.ts', interborough, targets);
    expect(escaped).toBe('packages/x.ts');
    expect(isInsideDirectory(escaped!, interborough)).toBe(false);
    expect(isInsideDirectory(`${interborough}/src/a.ts`, interborough)).toBe(true);
    expect(isInsideDirectory(`${interborough}-other/a.ts`, interborough)).toBe(false);
  });
  test('finds namespace exports and escaped require names without scanning examples or AMD calls', () => {
    const source = `
      export * as workflow from '@lostgradient/weft';
      const runtime = req\\u0075ire.resolve('@lostgradient/lifecycle');
      const example = "import('@lostgradient/bureau')";
      // require('@lostgradient/memory');
      define(['@lostgradient/skills'], () => {});
      const load = require;
      load('armorer');
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set(['@lostgradient/weft', '@lostgradient/lifecycle']),
    );
  });
  test('scans each Svelte script block without treating markup as an import', () => {
    const source = `
      <script module>export * as library from '@lostgradient/cinder';</script>
      <script lang="ts">import type { Message } from '@lostgradient/chat';</script>
      <p>require('@lostgradient/bureau')</p>
    `;
    expect(importedPackageNames(source, 'consumer.svelte')).toEqual(
      new Set(['@lostgradient/cinder', '@lostgradient/chat']),
    );
  });
  test('manifests do not retain former package identities', async () => {
    for (const path of new Bun.Glob(
      `${directoryGlob(workspaceParentDirectories)}/*/package.json`,
    ).scanSync({
      cwd: root,
    })) {
      const manifest = await readManifest(path.slice(0, -'/package.json'.length));
      for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
        expect(isFormerPackageName(name), `${manifest.name} declares former package ${name}`).toBe(
          false,
        );
      }
    }
  });
});
