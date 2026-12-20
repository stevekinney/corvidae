import { expect, test } from 'bun:test';
import { join } from 'node:path';
import ts from 'typescript';

import {
  declaresImportSpecifier,
  exportSourceTarget,
  sourceExportViolations,
} from './workspace-exports';

const existing = new Set(['src/index.ts', 'src/protocol/index.ts', 'src/bun/pty.ts']);
const exists = (path: string): boolean => existing.has(path);

test('Cinder reexports shared TypeScript modules through declarations while Bun loads source', async () => {
  const core = join(import.meta.dir, '../components/core');
  const browser = join(core, 'tsconfig.browser.json');
  const { options } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(browser, ts.sys.readFile).config,
    ts.sys,
    core,
  );
  const imports = new Set<string>();
  for (const entry of ['index.ts', 'exports/icons.ts', 'exports/utilities.ts']) {
    const source = await Bun.file(join(core, 'src', entry)).text();
    for (const { fileName } of ts.preProcessFile(source).importedFiles) {
      if (/^@lostgradient\/(?:foundation|code-block|tokens)\//.test(fileName)) {
        imports.add(fileName);
      }
    }
  }
  expect(imports.size).toBeGreaterThan(0);
  for (const specifier of imports) {
    const source = Bun.resolveSync(specifier, core);
    expect(source, specifier).toContain('/src/');
    expect(source, specifier).not.toContain('/.types/');
    const relative = source.slice(source.lastIndexOf('/src/'));
    const expected = source.endsWith('.ts')
      ? '/.types' + relative.replace(/\.ts$/, '.d.ts')
      : relative;
    // Model a completed emit even on a fresh checkout. TypeScript reads the actual package maps.
    const result = ts.resolveModuleName(specifier, join(core, '.types/src/index.d.ts'), options, {
      readFile: ts.sys.readFile,
      fileExists: (path) =>
        (source.endsWith('.ts') && path.endsWith(expected)) || ts.sys.fileExists(path),
    });
    expect(result.resolvedModule?.resolvedFileName, specifier).toEndWith(expected);
    if (source.endsWith('.json')) {
      expect(result.resolvedModule?.resolvedFileName, specifier).not.toContain('/.types/');
    }
  }
});

test('accepts the root entry alone and plain subpaths that point at existing source', () => {
  expect(sourceExportViolations({ '.': './src/index.ts' }, exists)).toEqual([]);
  expect(
    sourceExportViolations(
      {
        '.': './src/index.ts',
        './protocol': './src/protocol/index.ts',
        './bun/pty': './src/bun/pty.ts',
      },
      exists,
    ),
  ).toEqual([]);
});

test('rejects exports that are missing, not an object, or lack the source root entry', () => {
  expect(sourceExportViolations(undefined, exists)).toEqual([
    'exports must be an object mapping "." to "./src/index.ts"',
  ]);
  expect(sourceExportViolations('./src/index.ts', exists)).toEqual([
    'exports must be an object mapping "." to "./src/index.ts"',
  ]);
  expect(sourceExportViolations({ './protocol': './src/protocol/index.ts' }, exists)).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
  expect(sourceExportViolations({ '.': './src/protocol/index.ts' }, exists)).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
});

test('rejects subpath keys that are not plain lowercase kebab-case segments', () => {
  for (const key of [
    './*',
    './protocol/*',
    './Protocol',
    './protocol_core',
    './../escape',
    'protocol',
    './',
    './protocol/',
  ]) {
    expect(
      sourceExportViolations({ '.': './src/index.ts', [key]: './src/protocol/index.ts' }, exists),
      key,
    ).toEqual([`${JSON.stringify(key)} is not a plain subpath export`]);
  }
});

test('rejects subpath targets that are conditional, outside src, not TypeScript, or missing', () => {
  const cases: readonly [unknown, string][] = [
    [{ bun: './src/bun/pty.ts' }, 'must be a string path'],
    ['./dist/protocol.js', 'must point at a ./src/**/*.ts file'],
    ['./src/protocol/index.js', 'must point at a ./src/**/*.ts file'],
    ['./src/../scripts/tool.ts', 'must point at a ./src/**/*.ts file'],
    ['./src/protocol/missing.ts', 'points at a file that does not exist'],
  ];
  for (const [target, message] of cases) {
    expect(
      sourceExportViolations({ '.': './src/index.ts', './protocol': target }, exists),
      JSON.stringify(target),
    ).toEqual([`"./protocol" ${message}`]);
  }
});

const declared = {
  types: './.types/src/index.d.ts',
  svelte: './src/index.ts',
  default: './src/index.ts',
};

test('accepts the declaration form only where a component library asks for it', () => {
  expect(sourceExportViolations({ '.': declared }, exists, { declarations: true })).toEqual([]);
  expect(sourceExportViolations({ '.': declared }, exists)).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
});

test('rejects a declaration form whose types do not mirror its source', () => {
  const violations = (entry: unknown) =>
    sourceExportViolations({ '.': entry }, exists, { declarations: true });
  expect(violations({ ...declared, types: './dist/index.d.ts' })).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
  expect(violations({ ...declared, svelte: './src/other.ts' })).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
  expect(violations({ ...declared, import: './src/index.ts' })).toEqual([
    '"." must map to "./src/index.ts"',
  ]);
});

test('exportSourceTarget reads the source of a string or a declaration form', () => {
  expect(exportSourceTarget('./src/index.ts')).toBe('./src/index.ts');
  expect(exportSourceTarget(declared)).toBe('./src/index.ts');
  expect(exportSourceTarget({ ...declared, svelte: './src/other.ts' })).toBeNull();
  expect(exportSourceTarget(undefined)).toBeNull();
});

test('allows importing the workspace root or a subpath its exports declare, and nothing else', () => {
  const exports = { '.': './src/index.ts', './protocol': './src/protocol/index.ts' };
  expect(
    declaresImportSpecifier('@lostgradient/terminal-host', '@lostgradient/terminal-host', exports),
  ).toBe(true);
  expect(
    declaresImportSpecifier(
      '@lostgradient/terminal-host/protocol',
      '@lostgradient/terminal-host',
      exports,
    ),
  ).toBe(true);
  expect(
    declaresImportSpecifier(
      '@lostgradient/terminal-host/bun',
      '@lostgradient/terminal-host',
      exports,
    ),
  ).toBe(false);
  expect(
    declaresImportSpecifier(
      '@lostgradient/terminal-host/src/protocol/index.ts',
      '@lostgradient/terminal-host',
      exports,
    ),
  ).toBe(false);
  expect(declaresImportSpecifier('armorer/protocol', 'armorer', { '.': './src/index.ts' })).toBe(
    false,
  );
  expect(
    declaresImportSpecifier('@lostgradient/weft/server', '@lostgradient/weft', undefined),
  ).toBe(false);
});

test('a wildcard subpath declares every specifier its star stands for, and a metadata export passes', () => {
  const exports = {
    '.': './src/index.ts',
    './manifest': './.metadata/components.json',
    './*/schema': './.metadata/*/schema.json',
  };
  expect(
    declaresImportSpecifier('@lostgradient/chat/chat/schema', '@lostgradient/chat', exports),
  ).toBe(true);
  expect(
    declaresImportSpecifier('@lostgradient/chat/manifest', '@lostgradient/chat', exports),
  ).toBe(true);
  expect(declaresImportSpecifier('@lostgradient/chat//schema', '@lostgradient/chat', exports)).toBe(
    false,
  );
  expect(
    declaresImportSpecifier('@lostgradient/chat/chat/variables', '@lostgradient/chat', exports),
  ).toBe(false);
  expect(sourceExportViolations(exports, exists, { declarations: true })).toEqual([]);
  expect(sourceExportViolations(exports, exists)).not.toEqual([]);
});

test('a library that exports data accepts stylesheet and JSON subpaths only when it opts in, and checks each target', () => {
  const data = new Set([...existing, 'src/styles/tokens.css']);
  const dataExists = (path: string): boolean => data.has(path);
  const exports = {
    '.': './src/index.ts',
    './tokens.css': './src/styles/tokens.css',
    './sets/*': './src/tokens/sets/*.tokens.json',
  };
  expect(sourceExportViolations(exports, dataExists, { assets: true })).toEqual([]);
  expect(sourceExportViolations(exports, dataExists)).toEqual([
    '"./tokens.css" is not a plain subpath export',
    '"./sets/*" is not a plain subpath export',
  ]);
  expect(
    sourceExportViolations(
      { '.': './src/index.ts', './missing.css': './src/styles/missing.css' },
      dataExists,
      { assets: true },
    ),
  ).toEqual(['"./missing.css" points at a file that does not exist']);
  expect(
    sourceExportViolations(
      { '.': './src/index.ts', './sets/*': './src/tokens/sets/fixed.tokens.json' },
      dataExists,
      { assets: true },
    ),
  ).toEqual(['"./sets/*" must name its asset target with the same wildcard']);
});

test('a library that exports directories of source accepts a wildcard subpath only when it opts in, and checks the directory', () => {
  const directories = new Set([...existing, 'src/utilities', 'src/components']);
  const directoryExists = (path: string): boolean => directories.has(path);
  const exports = {
    '.': './src/index.ts',
    './utilities/*': './src/utilities/*',
    './components/*.svelte': './src/components/*.svelte',
  };
  expect(sourceExportViolations(exports, directoryExists, { patterns: true })).toEqual([]);
  expect(sourceExportViolations(exports, directoryExists)).toEqual([
    '"./utilities/*" is not a plain subpath export',
    '"./components/*.svelte" is not a plain subpath export',
  ]);
  expect(
    sourceExportViolations(
      { '.': './src/index.ts', './missing/*': './src/missing/*' },
      directoryExists,
      { patterns: true },
    ),
  ).toEqual(['"./missing/*" points at a directory that does not exist']);
  expect(
    sourceExportViolations(
      { '.': './src/index.ts', './utilities/*': './src/utilities/*.ts' },
      directoryExists,
      { patterns: true },
    ),
  ).toEqual(['"./utilities/*" must name its source directory with the same wildcard and suffix']);
  expect(
    declaresImportSpecifier(
      '@lostgradient/foundation/utilities/focus.ts',
      '@lostgradient/foundation',
      exports,
    ),
  ).toBe(true);
});
