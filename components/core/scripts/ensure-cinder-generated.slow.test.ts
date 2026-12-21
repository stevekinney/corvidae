import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  componentProducerInputs,
  metadataOutputs,
  producerReceiptPath,
  tokenProducerInputs,
  tokenProducerOutputs,
} from '../../../packages/component-tooling/scripts/lib/producer-inputs.ts';
import {
  captureProducerFiles,
  writeProducerReceipt,
} from '../../../packages/component-tooling/scripts/lib/producer-receipt.ts';

import {
  CINDER_GENERATED_OUTPUTS,
  CINDER_PACKAGE_NAME,
  TOKENS_GENERATED_OUTPUTS,
  TOKENS_PACKAGE_NAME,
  cinderGeneratedStaleness,
  findCinderDirectory,
} from './ensure-cinder-generated.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture(): { cinder: string; tokens: string } {
  const root = mkdtempSync(join(tmpdir(), 'corvidae-ensure-cinder-'));
  directories.push(root);
  const cinder = join(root, 'components/core');
  const tokens = join(root, 'components/tokens');
  const touch = (path: string, seconds: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    utimesSync(path, seconds, seconds);
  };
  touch(join(tokens, 'src/tokens/sets/colors.tokens.json'), 1_000);
  touch(join(cinder, 'src/index.ts'), 1_000);
  mkdirSync(join(tokens, 'scripts'), { recursive: true });
  mkdirSync(join(cinder, 'scripts'), { recursive: true });
  writeFileSync(join(tokens, 'package.json'), JSON.stringify({ name: TOKENS_PACKAGE_NAME }));
  utimesSync(join(tokens, 'package.json'), 1_000, 1_000);
  touch(join(root, 'packages/component-tooling/scripts/generate.ts'), 1_000);
  touch(join(root, 'packages/component-tooling/src/schema.ts'), 1_000);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['components/*'] }));
  utimesSync(join(root, 'package.json'), 1_000, 1_000);
  touch(join(root, 'bun.lock'), 1_000);
  touch(join(root, 'packages/component-tooling/package.json'), 1_000);
  writeFileSync(join(cinder, 'package.json'), JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  for (const output of CINDER_GENERATED_OUTPUTS) touch(join(cinder, output), 2_000);
  for (const output of TOKENS_GENERATED_OUTPUTS) touch(join(tokens, output), 2_000);
  const tokenInputs = () => tokenProducerInputs(root, tokens);
  writeProducerReceipt(
    root,
    producerReceiptPath(tokens),
    captureProducerFiles(root, tokenInputs()),
    tokenInputs,
    tokenProducerOutputs(tokens),
  );
  const coreInputs = () => componentProducerInputs(root, cinder, true, tokens);
  writeProducerReceipt(
    root,
    producerReceiptPath(cinder),
    captureProducerFiles(root, coreInputs()),
    coreInputs,
    metadataOutputs(cinder),
  );
  return { cinder, tokens };
}

test('changed producer inputs invalidate receipts even with restored timestamps', () => {
  for (const relative of [
    'packages/component-tooling/scripts/generate.ts',
    'packages/component-tooling/src/schema.ts',
    'packages/component-tooling/package.json',
    'components/core/package.json',
    'components/tokens/package.json',
    'package.json',
    'bun.lock',
  ]) {
    const { cinder } = fixture();
    const root = join(cinder, '..', '..');
    const path = join(root, relative);
    writeFileSync(path, `${readFileSync(path, 'utf8')} `);
    utimesSync(join(root, relative), 1_000, 1_000);
    expect(cinderGeneratedStaleness(cinder)).toBeDefined();
  }
});

test('new guidance, foundation and decision inputs invalidate the core receipt', () => {
  for (const relative of [
    'core/README.md',
    'core/documentation/interface-guide.md',
    'foundation/src/styles/components/_input-frame.css',
    'ui.decisions.json',
  ]) {
    const { cinder } = fixture();
    const path = join(cinder, '..', relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'new');
    utimesSync(path, 1_000, 1_000);
    expect(cinderGeneratedStaleness(cinder)).toBeDefined();
  }
});

test('missing outputs are stale and timestamp-only or test changes remain fresh', () => {
  const { cinder, tokens } = fixture();
  const input = join(tokens, 'src/tokens/sets/colors.tokens.json');
  utimesSync(input, 3_000, 3_000);
  writeFileSync(join(tokens, 'src/tokens/sets/colors.test.ts'), 'test');
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  rmSync(join(tokens, 'src/tokens/resolved/dark.json'));
  expect(cinderGeneratedStaleness(cinder)).toContain('token producer evidence');
});

test('finds the workspace named @lostgradient/cinder wherever it lives, skipping every other manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'corvidae-find-cinder-'));
  directories.push(root);
  const manifest = (directory: string, contents: string) => {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, 'package.json'), contents);
  };
  manifest('.', JSON.stringify({ workspaces: ['applications/*', 'components/*'] }));
  manifest('applications/shell', JSON.stringify({ name: '@lostgradient/shell' }));
  manifest('components/broken', '{');
  manifest('components/unnamed', JSON.stringify({ private: true }));
  // A workspace the root does not list is not searched.
  manifest('libraries/cinder-copy', JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  mkdirSync(join(root, 'components/no-manifest'), { recursive: true });
  expect(() => findCinderDirectory(root)).toThrow(CINDER_PACKAGE_NAME);
  manifest('components/design-system', JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  expect(findCinderDirectory(root)).toBe(join(root, 'components/design-system'));
  manifest('.', '{');
  expect(() => findCinderDirectory(root)).toThrow(CINDER_PACKAGE_NAME);
});
