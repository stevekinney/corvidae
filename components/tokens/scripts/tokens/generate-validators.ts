/**
 * Writes only the standalone DTCG schema validators (`src/tokens/runtime/*-validator.generated.*`).
 *
 * `tokens:generate` loads and validates the token corpus, and that validation imports these
 * validators, so a checkout with no generated files cannot run it until they exist. This script is
 * the seed: it depends on the vendored schemas and Ajv alone, never on the corpus. The `metadata`
 * task (`tokens:seed`) passes `--metadata` to run this seed and the ignored artifact generation
 * together under one producer receipt. The standalone command still writes only validators.
 */

import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { packageRoot, runtimeDirectory } from './generator-configuration.ts';
import { buildSchemaValidatorOutputs } from './schema-validators.ts';

export async function writeSchemaValidators(): Promise<string[]> {
  await mkdir(runtimeDirectory, { recursive: true });
  const outputs = buildSchemaValidatorOutputs();
  for (const [path, content] of outputs) await Bun.write(path, content);
  return [...outputs.keys()];
}

if (import.meta.main && !process.argv.includes('--metadata')) await writeSchemaValidators();
if (import.meta.main && process.argv.includes('--metadata')) {
  const { tokenProducerInputs, tokenProducerOutputs, producerReceiptPath, repositoryRoot } =
    await import('../../../../packages/component-tooling/scripts/lib/producer-inputs.ts');
  const {
    captureProducerFiles,
    captureStagedProducerFiles,
    invalidateProducerReceipt,
    publishProducerReceipt,
  } = await import('../../../../packages/component-tooling/scripts/lib/producer-receipt.ts');
  const tokens = packageRoot;
  const root = repositoryRoot(tokens);
  const receipt = producerReceiptPath(tokens);
  const inputs = () => tokenProducerInputs(root, tokens);
  const initial = captureProducerFiles(root, inputs());
  invalidateProducerReceipt(receipt);
  await writeSchemaValidators();
  const { buildAllGeneratedOutputs } = await import('./generate-artifacts.ts');
  const generated = await buildAllGeneratedOutputs();
  const cache = join(tokens, '.cache');
  mkdirSync(cache, { recursive: true });
  const stage = mkdtempSync(join(cache, 'tokens-stage-'));
  try {
    const outputs = tokenProducerOutputs(tokens);
    for (const path of outputs) {
      const content = generated.get(path);
      if (content === undefined) throw new Error(`Token generator did not produce ${path}`);
      const staged = join(stage, relative(tokens, path));
      mkdirSync(dirname(staged), { recursive: true });
      writeFileSync(staged, content);
    }
    const stagedFiles = outputs.map((path) => join(stage, relative(tokens, path)));
    const evidence = captureStagedProducerFiles(root, stage, tokens, stagedFiles);
    if (JSON.stringify(captureProducerFiles(root, inputs())) !== JSON.stringify(initial))
      throw new Error('Token producer inputs changed during generation');
    for (const path of outputs) {
      mkdirSync(dirname(path), { recursive: true });
      renameSync(join(stage, relative(tokens, path)), path);
    }
    if (JSON.stringify(captureProducerFiles(root, inputs())) !== JSON.stringify(initial))
      throw new Error('Token producer inputs changed during generation');
    publishProducerReceipt(receipt, { version: 1, inputs: initial, outputs: evidence });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
