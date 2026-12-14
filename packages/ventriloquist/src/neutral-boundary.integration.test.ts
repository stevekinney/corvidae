import { outcomeOf, rethrow } from '@lostgradient/testing';
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = join(import.meta.dir, '..');
const typescriptCompiler = Bun.resolveSync('typescript/bin/tsc', packageRoot);

/**
 * Type-check one extra source file under the neutral program's compiler options. The scratch
 * configuration extends `tsconfig.neutral.json` but replaces its file list, so the fixture is the
 * only input and nothing in the real source tree is touched. The scratch directory is removed
 * before this returns.
 */
async function checkNeutral(source: string): Promise<{ exitCode: number | null; output: string }> {
  const directory = mkdtempSync(join(tmpdir(), 'ventriloquist-neutral-'));
  try {
    mkdirSync(join(directory, 'src/protocol'), { recursive: true });
    writeFileSync(join(directory, 'src/protocol/fixture.ts'), source);
    writeFileSync(
      join(directory, 'tsconfig.json'),
      JSON.stringify({
        extends: join(packageRoot, 'tsconfig.neutral.json'),
        include: [join(directory, 'src/**/*.ts')],
        exclude: [],
      }),
    );
    const result = await runWithHangGuard(
      [process.execPath, typescriptCompiler, '--noEmit', '--pretty', 'false', '-p', directory],
      { cwd: packageRoot },
    );
    return {
      exitCode: result.exitCode,
      output: result.stdout.toString() + result.stderr.toString(),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Each type-check starts a real `tsc` process, so it runs once at module scope, off Bun's
// five-second per-test clock; its test rethrows whatever the scenario threw.
const acceptsEcmaScriptOnly = await outcomeOf(async () => {
  const { exitCode, output } = await checkNeutral(
    'export const doubled = [1, 2].map((n) => n * 2);\n',
  );
  expect(output).toBe('');
  expect(exitCode).toBe(0);
});

const rejectedReferences: [string, string, string][] = [
  ['Bun', 'export const version: string = Bun.version;\n', "Cannot find name 'Bun'"],
  ['process', 'export const platform: string = process.platform;\n', "Cannot find name 'process'"],
  [
    'a DOM global',
    'export const href: string = document.location.href;\n',
    "Cannot find name 'document'",
  ],
  [
    'a Bun module',
    "import { file } from 'bun';\nexport const reader = file;\n",
    "Cannot find module 'bun'",
  ],
  [
    'a Node module',
    "import { join } from 'node:path';\nexport const joiner = join;\n",
    "Cannot find name 'node:path'",
  ],
];

const rejectedOutcomes: [string, unknown][] = [];
for (const [name, source, message] of rejectedReferences) {
  rejectedOutcomes.push([
    name,
    await outcomeOf(async () => {
      const { exitCode, output } = await checkNeutral(source);
      expect(exitCode).not.toBe(0);
      expect(output).toContain(message);
    }),
  ]);
}

// Listing the program's files starts a real `tsc` process, so it runs once at module scope, off
// Bun's five-second per-test clock; the test rethrows whatever the scenario threw.
const coveredFiles = await outcomeOf(async () => {
  const result = await runWithHangGuard(
    [process.execPath, typescriptCompiler, '--listFilesOnly', '-p', 'tsconfig.neutral.json'],
    { cwd: packageRoot },
  );
  expect(result.exitCode).toBe(0);
  const files = result.stdout
    .toString()
    .split('\n')
    .filter((file) => file.startsWith(packageRoot));
  const relative = files.map((file) => file.slice(packageRoot.length + 1));
  expect(relative).toContain('src/session/session.ts');
  expect(relative).toContain('src/session/fixtures/fixture-transport.ts');
  expect(relative).toContain('src/conformance.ts');
  expect(relative.some((file) => file.startsWith('src/bun/'))).toBe(false);
  // The exported conformance suites drive `SessionRecorder`, which imports only session modules, so
  // it is the one file of the WebSocket directory the program covers.
  expect(relative.filter((file) => file.startsWith('src/websocket/'))).toEqual([
    'src/websocket/session-recorder.ts',
  ]);
  expect(
    relative.some((file) => file.endsWith('.test.ts') || file.endsWith('.test-support.ts')),
  ).toBe(false);
});

describe('platform-neutral TypeScript program', () => {
  test('accepts source that uses only the ECMAScript library', () =>
    rethrow(acceptsEcmaScriptOnly));

  test.each(rejectedOutcomes)('rejects a reference to %s', (_name, outcome) => rethrow(outcome));
});

describe('files the neutral program covers', () => {
  test('include the session core, its fixtures and the conformance suites, and exclude the Bun and WebSocket entries', () =>
    rethrow(coveredFiles));
});
