import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createProducerSnapshot } from './producer-inputs.ts';
import {
  captureProducerFiles,
  captureStagedProducerFiles,
  collectionProofFast,
  collectionProofFresh,
  invalidateProducerReceipt,
  producerReceiptFresh,
  publishProducerReceipt,
  writeCollectionProof,
  writeProducerReceipt,
} from './producer-receipt.ts';

const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-g');
mkdirSync(scratch, { recursive: true });
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(scratch, 'receipt-'));
  directories.push(root);
  const receipt = join(root, '.metadata/receipt.json');
  writeFileSync(join(root, 'input'), 'first');
  writeFileSync(join(root, 'output'), 'result');
  const inputs = () => ['input'];
  const outputs = ['output'];
  const publish = () =>
    writeProducerReceipt(root, receipt, captureProducerFiles(root, inputs()), inputs, outputs);
  const fresh = (inputPaths = inputs(), outputPaths = outputs) =>
    producerReceiptFresh(root, receipt, inputPaths, outputPaths);
  return { root, receipt, inputs, outputs, publish, fresh };
}

test('a collection proof binds membership, contents and the core receipt', () => {
  const { root, receipt, publish, fresh } = fixture();
  publish();
  const paths = ['input', 'output'];
  writeCollectionProof(root, receipt, paths);
  expect(fresh()).toBe(true);
  expect(collectionProofFresh(root, receipt, paths)).toBe(true);
  expect(collectionProofFresh(root, receipt, ['input'])).toBe(false);
  writeFileSync(join(root, 'input'), 'changed');
  expect(collectionProofFresh(root, receipt, paths)).toBe(false);
  writeFileSync(join(root, 'input'), 'first');
  rmSync(join(root, 'output'));
  expect(collectionProofFresh(root, receipt, paths)).toBe(false);
});

test('fast proof rejects duplicate, unsafe and changed file evidence', async () => {
  const { root, receipt, publish } = fixture();
  publish();
  writeCollectionProof(root, receipt, ['input', 'output']);
  const original = readFileSync(receipt, 'utf8');
  expect(await collectionProofFast(root, receipt, {})).toBe(true);
  const corrupt = (change: (files: Array<{ path: string; hash: string }>) => void) => {
    const value = JSON.parse(original);
    const { proof } = value;
    change(proof.files);
    const content = {
      receiptHash: proof.receiptHash,
      files: proof.files,
      discovery: proof.discovery,
    };
    proof.proofHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    writeFileSync(receipt, JSON.stringify(value));
  };
  corrupt((files) => files.push({ ...files[0]! }));
  expect(await collectionProofFast(root, receipt, {})).toBe(false);
  corrupt((files) => {
    files[0]!.path = '../input';
  });
  expect(await collectionProofFast(root, receipt, {})).toBe(false);
  symlinkSync(join(root, 'input'), join(root, 'link'));
  corrupt((files) => {
    files[0]!.path = 'link';
  });
  expect(await collectionProofFast(root, receipt, {})).toBe(false);
  writeFileSync(receipt, original);
  writeFileSync(join(root, 'input'), 'changed');
  expect(await collectionProofFast(root, receipt, {})).toBe(false);
});

test('freshness follows bytes and inventory instead of timestamps', () => {
  const { root, receipt, publish, fresh } = fixture();
  expect(fresh()).toBe(false);
  publish();
  expect(fresh()).toBe(true);
  utimesSync(join(root, 'input'), 1, 1);
  expect(fresh()).toBe(true);
  writeFileSync(join(root, 'input'), 'other');
  utimesSync(join(root, 'input'), 1, 1);
  expect(fresh()).toBe(false);
  writeFileSync(join(root, 'input'), 'first');
  expect(fresh()).toBe(true);
  writeFileSync(join(root, 'added'), 'new');
  expect(fresh(['input', 'added'])).toBe(false);
  expect(fresh([])).toBe(false);
  expect(fresh(['added'])).toBe(false);
  rmSync(join(root, 'output'));
  expect(fresh()).toBe(false);
  writeFileSync(join(root, 'output'), 'result');
  expect(fresh()).toBe(true);
  writeFileSync(receipt, '{');
  expect(fresh()).toBe(false);
});

test('an interrupted or changed generation cannot publish success', () => {
  const { root, receipt, inputs, outputs, publish, fresh } = fixture();
  publish();
  invalidateProducerReceipt(receipt);
  const initial = captureProducerFiles(root, inputs());
  writeFileSync(join(root, 'input'), 'changed');
  expect(() => writeProducerReceipt(root, receipt, initial, inputs, outputs)).toThrow();
  expect(fresh()).toBe(false);
  rmSync(join(root, 'output'));
  expect(() =>
    writeProducerReceipt(root, receipt, captureProducerFiles(root, inputs()), inputs, outputs),
  ).toThrow();
  expect(fresh()).toBe(false);
});

test('receipts are portable across checkout paths and detect output changes', () => {
  const first = fixture();
  const second = fixture();
  first.publish();
  const initial = captureProducerFiles(second.root, second.inputs());
  writeProducerReceipt(second.root, second.receipt, initial, second.inputs, second.outputs);
  expect(captureProducerFiles(first.root, ['input'])).toEqual(initial);
  expect(second.fresh()).toBe(true);
  writeFileSync(join(second.root, 'output'), 'partial');
  expect(second.fresh()).toBe(false);
  expect(second.fresh(second.inputs(), [])).toBe(false);
});

test('a snapshot shares reads only within that snapshot', () => {
  const { root } = fixture();
  const snapshot = createProducerSnapshot();
  const first = captureProducerFiles(root, ['input'], snapshot);
  writeFileSync(join(root, 'input'), 'changed');
  expect(captureProducerFiles(root, ['input'], snapshot)).toEqual(first);
  expect(captureProducerFiles(root, ['input'], createProducerSnapshot())).not.toEqual(first);
});

test('a receipt for a completed staged set rejects partial and mixed published outputs', () => {
  const { root, receipt, inputs } = fixture();
  writeFileSync(join(root, 'second'), 'old second');
  const stage = join(root, 'stage');
  mkdirSync(stage);
  writeFileSync(join(stage, 'output'), 'new first');
  writeFileSync(join(stage, 'second'), 'new second');
  const outputs = captureStagedProducerFiles(root, stage, root, [
    join(stage, 'output'),
    join(stage, 'second'),
  ]);
  publishProducerReceipt(receipt, {
    version: 1,
    inputs: captureProducerFiles(root, inputs()),
    outputs,
  });
  writeFileSync(join(root, 'output'), 'new first');
  expect(producerReceiptFresh(root, receipt, inputs(), ['output', 'second'])).toBe(false);
  writeFileSync(join(root, 'second'), 'new second');
  expect(producerReceiptFresh(root, receipt, inputs(), ['output', 'second'])).toBe(true);
  writeFileSync(join(root, 'output'), 'other writer');
  expect(producerReceiptFresh(root, receipt, inputs(), ['output', 'second'])).toBe(false);
});
