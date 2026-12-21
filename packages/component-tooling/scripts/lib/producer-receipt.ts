import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export type FileEvidence = { path: string; hash: string };
export type ProducerSnapshot = {
  files: Map<string, string[]>;
  hashes: Map<string, string>;
  evidence: Map<string, FileEvidence>;
};
export const createProducerSnapshot = (): ProducerSnapshot => ({
  files: new Map(),
  hashes: new Map(),
  evidence: new Map(),
});
type Receipt = { version: 1; inputs: FileEvidence[]; outputs: FileEvidence[] };

/** Hash paths relative to the repository so evidence is portable between checkouts. */
export function captureProducerFiles(
  root: string,
  paths: readonly string[],
  snapshot = createProducerSnapshot(),
): FileEvidence[] {
  const entries = paths.map((path) => {
    const key = `${root}\0${path}`;
    const cached = snapshot.evidence.get(key);
    if (cached !== undefined) return cached;
    const absolute = resolve(root, path);
    const name = relative(root, absolute);
    if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
      throw new Error(`Producer path is outside the repository: ${path}`);
    }
    let hash = snapshot.hashes.get(absolute);
    if (hash === undefined) {
      hash = createHash('sha256').update(readFileSync(absolute)).digest('hex');
      snapshot.hashes.set(absolute, hash);
    }
    const entry = {
      path: name.split(sep).join('/'),
      hash,
    };
    snapshot.evidence.set(key, entry);
    return entry;
  });
  entries.sort((left, right) => left.path.localeCompare(right.path));
  if (entries.some((entry, index) => index > 0 && entries[index - 1]?.path === entry.path)) {
    throw new Error('Duplicate producer path');
  }
  return entries;
}

/** Record intended live paths using bytes from the private completed staging tree. */
export function captureStagedProducerFiles(
  root: string,
  stage: string,
  destination: string,
  paths: readonly string[],
): FileEvidence[] {
  return captureProducerFiles(root, paths).map((entry) => ({
    ...entry,
    path: relative(root, resolve(destination, relative(stage, resolve(root, entry.path))))
      .split(sep)
      .join('/'),
  }));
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
  publishProducerReceipt(path, receipt);
}

/** Publish a batch's completed snapshot after every input has been checked again. */
export function publishProducerReceipt(path: string, receipt: Receipt): void {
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
  snapshot = createProducerSnapshot(),
): boolean {
  try {
    const recorded = readFileSync(path, 'utf8');
    const expected: Receipt = {
      version: 1,
      inputs: captureProducerFiles(root, inputPaths, snapshot),
      outputs: captureProducerFiles(root, outputPaths, snapshot),
    };
    return recorded === readFileSync(path, 'utf8') && recorded === JSON.stringify(expected);
  } catch {
    return false;
  }
}
