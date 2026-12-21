import { describe, expect, test } from 'bun:test';

import { directoryGlob, workspaceParentDirectories } from './workspace-directories.ts';
import { declaresImportSpecifier } from './workspace-exports';
import {
  isInsideDirectory,
  readAliasTargets,
  resolveAliasImport,
} from './workspace-import-alias.ts';
import {
  assertExternalDeclaration,
  importedPackageNames,
  internalWorkspaceExports,
  internalWorkspaceNames,
  isFormerPackageName,
  packageRootOf,
  readManifest,
  readWorkspaceSources,
  root,
  standaloneFixtures,
} from './workspace-imports-support.ts';

describe('workspace imports', () => {
  test.each([
    './package.json',
    'scripts/groom/package.json',
    ...standaloneFixtures.map((fixture) => `${fixture}/package.json`),
    ...new Bun.Glob(`${directoryGlob(workspaceParentDirectories)}/*/package.json`).scanSync({
      cwd: root,
    }),
  ])(
    '%s source imports use declared dependencies and declared public entry points',
    async (path) => {
      const directory = path.slice(0, -'/package.json'.length);
      const manifest = await readManifest(directory);
      const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
      const sourceTree = directory === '.' ? 'scripts' : directory;
      const aliasTargets = readAliasTargets(root, directory);
      const sources = await readWorkspaceSources(directory, sourceTree);
      for (const { file, source } of sources.filter(
        ({ file }) => directory !== '.' || !file.startsWith('groom/'),
      )) {
        expect(source, `${directory}/${file} suppresses TypeScript checking`).not.toMatch(
          /^\s*\/\/\s*@ts-(?:nocheck|ignore)\b/m,
        );
        for (const name of importedPackageNames(source, file)) {
          // A `~/` import is a file of the workspace's own tree through its tsconfig `paths`, so
          // the package rules below apply to what it resolves to, never to a package named `~`.
          const aliased = resolveAliasImport(name, directory, aliasTargets);
          if (aliased !== undefined) {
            expect(
              isInsideDirectory(aliased, sourceTree),
              `${directory}/${file} imports ${name}, which resolves to ${aliased} outside ${sourceTree}`,
            ).toBe(true);
            continue;
          }
          expect(
            isFormerPackageName(name),
            `${directory}/${file} imports former package ${name}`,
          ).toBe(false);
          assertExternalDeclaration(name, dependencies, `${directory}/${file}`);
          const importedRoot = packageRootOf(name);
          if (!internalWorkspaceNames.has(importedRoot)) continue;
          expect(
            declaresImportSpecifier(name, importedRoot, internalWorkspaceExports.get(importedRoot)),
            `${directory}/${file} imports ${name}, which ${importedRoot} does not export`,
          ).toBe(true);
          if (
            file.startsWith('src/') &&
            !/(^|\/)(?:test|tests|fixtures|examples|__fixtures__|__test-helpers__)\/|(?:\.|-)(?:test|spec|fixture)(?:\.|-)/.test(
              file,
            )
          ) {
            expect(importedRoot, `${directory}/${file} imports its own public barrel`).not.toBe(
              manifest.name,
            );
          }
          if (importedRoot !== manifest.name) {
            expect(
              dependencies[importedRoot],
              `${directory}/${file} imports undeclared ${importedRoot}`,
            ).toBe('workspace:*');
          }
        }
      }
    },
  );
});
