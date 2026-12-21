/**
 * Writes only the standalone DTCG schema validators (`src/tokens/runtime/*-validator.generated.*`).
 *
 * `tokens:generate` loads and validates the token corpus, and that validation imports these
 * validators, so a checkout with no generated files cannot run it until they exist. This script is
 * the seed: it depends on the vendored schemas and Ajv alone, never on the corpus. The `metadata`
 * task (`tokens:seed`) passes `--metadata` to run this seed and the ignored artifact generation
 * together under one producer receipt. The standalone command still writes only validators.
 */

import { mkdir } from 'node:fs/promises';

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
  const { captureProducerFiles, invalidateProducerReceipt, writeProducerReceipt } =
    await import('../../../../packages/component-tooling/scripts/lib/producer-receipt.ts');
  const tokens = packageRoot;
  const root = repositoryRoot(tokens);
  const receipt = producerReceiptPath(tokens);
  const inputs = () => tokenProducerInputs(root, tokens);
  const initial = captureProducerFiles(root, inputs());
  invalidateProducerReceipt(receipt);
  await writeSchemaValidators();
  const { main } = await import('./generate-artifacts.ts');
  await main(true);
  writeProducerReceipt(root, receipt, initial, inputs, tokenProducerOutputs(tokens));
}
