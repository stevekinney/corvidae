import { afterEach, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { staleFamilyRoots } from '../../../packages/component-tooling/scripts/generate-component-artifacts.ts';
import {
  componentProducerInputs,
  metadataOutputs,
  producerReceiptPath,
  tokenProducerInputs,
  tokenProducerOutputs,
} from '../../../packages/component-tooling/scripts/lib/producer-inputs.ts';
import {
  captureProducerFiles,
  collectionProofFast,
  createProducerSnapshot,
  writeCollectionProof,
  writeProducerReceipt,
} from '../../../packages/component-tooling/scripts/lib/producer-receipt.ts';
import { cinderGeneratedStaleness, ensureCinderGenerated } from './ensure-cinder-generated.ts';

const scratch = join(import.meta.dir, '../../../tmp/chef/cinder-b');
mkdirSync(scratch, { recursive: true });
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('direct freshness verifies producer inputs and every generated sidecar by content', async () => {
  const root = mkdtempSync(join(scratch, 'recovery-'));
  directories.push(root);
  const file = (path: string, contents = '') => {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
    return absolute;
  };
  const core = join(root, 'components/core');
  const tokens = join(root, 'components/tokens');
  const family = join(root, 'components/button');
  file('package.json', JSON.stringify({ workspaces: ['components/*'] }));
  file(
    'components/core/package.json',
    JSON.stringify({
      name: '@lostgradient/cinder',
      dependencies: { '@lostgradient/button': 'workspace:*' },
    }),
  );
  file('components/tokens/package.json', JSON.stringify({ name: '@lostgradient/tokens' }));
  file('components/examples/package.json', JSON.stringify({ name: '@lostgradient/examples' }));
  file(
    'components/button/package.json',
    JSON.stringify({
      name: '@lostgradient/button',
      scripts: { metadata: 'generate-component-artifacts' },
      dependencies: { '@lostgradient/missing': 'workspace:*' },
    }),
  );
  const input = file('components/button/src/components/button/button.svelte', 'one');
  const example = file(
    'components/examples/src/components/button/examples/basic.example.svelte',
    'example',
  );
  const schema = file('components/button/.metadata/button/schema.json', 'schema');
  file('components/button/.metadata/components.json', '{}');
  file('components/core/.metadata/button/schema.json', 'schema');
  file('components/core/.metadata/components.json', '{}');
  for (const path of tokenProducerOutputs(tokens)) file(path.slice(root.length + 1));
  const receipt = (directory: string, inputs: () => string[], outputs: string[]) =>
    writeProducerReceipt(
      root,
      producerReceiptPath(directory),
      captureProducerFiles(root, inputs()),
      inputs,
      outputs,
    );
  receipt(tokens, () => tokenProducerInputs(root, tokens), tokenProducerOutputs(tokens));
  receipt(
    family,
    () => componentProducerInputs(root, family, false, tokens),
    metadataOutputs(family),
  );
  receipt(core, () => componentProducerInputs(root, core, true, tokens), metadataOutputs(core));
  const snapshot = createProducerSnapshot();
  writeCollectionProof(
    root,
    producerReceiptPath(core),
    [
      ...new Set([
        ...tokenProducerInputs(root, tokens, snapshot),
        ...tokenProducerOutputs(tokens),
        producerReceiptPath(tokens),
        ...componentProducerInputs(root, family, false, tokens, snapshot),
        ...metadataOutputs(family, snapshot),
        producerReceiptPath(family),
        ...componentProducerInputs(root, core, true, tokens, snapshot),
        ...metadataOutputs(core, snapshot),
      ]),
    ],
    snapshot,
  );
  const roots = {
    core: [core],
    tokens: [tokens],
    families: [family],
    examples: [join(root, 'components/examples/src/components')],
  };
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(true);
  const missingManifest = file('components/missing/package.json', '{}');
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(false);
  rmSync(missingManifest);
  const rule = file('components/button/rules.meta.json', '{}');
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(false);
  rmSync(rule);
  const familyReceipt = producerReceiptPath(family);
  const previousReceipt = readFileSync(familyReceipt, 'utf8');
  writeFileSync(familyReceipt, '{}');
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(false);
  writeFileSync(familyReceipt, previousReceipt);
  const coreReceipt = producerReceiptPath(core);
  const previousCoreReceipt = readFileSync(coreReceipt, 'utf8');
  writeFileSync(coreReceipt, '{');
  expect(await collectionProofFast(root, coreReceipt, roots)).toBe(false);
  writeFileSync(coreReceipt, previousCoreReceipt);
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  expect(
    await ensureCinderGenerated({
      root,
      generate: () => {
        throw new Error('unexpected generation');
      },
    }),
  ).toBe(false);
  expect(staleFamilyRoots(root, [family])).toEqual([]);
  utimesSync(input, 1, 1);
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  writeFileSync(input, 'two');
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(false);
  utimesSync(input, 1, 1);
  expect(cinderGeneratedStaleness(core)).toContain('button');
  writeFileSync(input, 'one');
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  const added = file('components/button/src/components/button/new.ts', 'new');
  expect(await collectionProofFast(root, producerReceiptPath(core), roots)).toBe(false);
  expect(cinderGeneratedStaleness(core)).toContain('button');
  expect(await ensureCinderGenerated({ root, generate: () => 0 })).toBe(true);
  rmSync(added);
  renameSync(input, `${input}.renamed`);
  expect(cinderGeneratedStaleness(core)).toContain('button');
  renameSync(`${input}.renamed`, input);
  rmSync(input);
  expect(cinderGeneratedStaleness(core)).toContain('button');
  writeFileSync(input, 'one');
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  rmSync(schema);
  expect(cinderGeneratedStaleness(core)).toContain('button');
  expect(staleFamilyRoots(root, [family])).toEqual([family]);
  writeFileSync(schema, 'schema');
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  renameSync(example, join(dirname(example), 'renamed.example.svelte'));
  expect(cinderGeneratedStaleness(core)).toContain('Cinder');
  renameSync(join(dirname(example), 'renamed.example.svelte'), example);
  rmSync(example);
  expect(cinderGeneratedStaleness(core)).toContain('Cinder');
  expect(staleFamilyRoots(root, [family])).toEqual([]);
  writeFileSync(example, 'example');
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  const addedExample = file(
    'components/examples/src/components/button/examples/extra.example.svelte',
    'new',
  );
  expect(cinderGeneratedStaleness(core)).toContain('Cinder');
  rmSync(addedExample);
  expect(cinderGeneratedStaleness(core)).toBeUndefined();
  rmSync(producerReceiptPath(core));
  expect(cinderGeneratedStaleness(core)).toContain('Cinder');
  rmSync(join(tokens, 'package.json'));
  expect(cinderGeneratedStaleness(core)).toContain('missing or unreadable');
});
