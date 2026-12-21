import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

type FileEvidence = { path: string; hash: string };
type Receipt = { version: 1; inputs: FileEvidence[]; outputs: FileEvidence[] };

/** Hash paths relative to the repository so evidence is portable between checkouts. */
export function captureProducerFiles(root: string, paths: readonly string[]): FileEvidence[] {
  const entries = paths.map((path) => {
    const absolute = resolve(root, path);
    const name = relative(root, absolute);
    if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
      throw new Error(`Producer path is outside the repository: ${path}`);
    }
    return {
      path: name.split(sep).join('/'),
      hash: createHash('sha256').update(readFileSync(absolute)).digest('hex'),
    };
  });
  entries.sort((left, right) => left.path.localeCompare(right.path));
  if (entries.some((entry, index) => index > 0 && entries[index - 1]?.path === entry.path)) {
    throw new Error('Duplicate producer path');
  }
  return entries;
}

/** Remove the previous success record before any output is modified. */
export function invalidateProducerReceipt(path: string): void {
  rmSync(path, { force: true });
}

/** Publish success only when the inputs still match the pre-generation snapshot. */
export function writeProducerReceipt(
  root: string,
  path: string,
  initialInputs: FileEvidence[],
  inputPaths: () => readonly string[],
  outputPaths: readonly string[],
): void {
  const inputs = captureProducerFiles(root, inputPaths());
  if (JSON.stringify(inputs) !== JSON.stringify(initialInputs)) {
    throw new Error('Producer inputs changed during generation');
  }
  const receipt: Receipt = { version: 1, inputs, outputs: captureProducerFiles(root, outputPaths) };
  if (JSON.stringify(captureProducerFiles(root, inputPaths())) !== JSON.stringify(initialInputs)) {
    throw new Error('Producer inputs changed during generation');
  }
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(receipt));
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Missing, malformed, changed or incomplete evidence is stale. */
export function producerReceiptFresh(
  root: string,
  path: string,
  inputPaths: readonly string[],
  outputPaths: readonly string[],
): boolean {
  try {
    const expected: Receipt = {
      version: 1,
      inputs: captureProducerFiles(root, inputPaths),
      outputs: captureProducerFiles(root, outputPaths),
    };
    return JSON.stringify(JSON.parse(readFileSync(path, 'utf8'))) === JSON.stringify(expected);
  } catch {
    return false;
  }
}
