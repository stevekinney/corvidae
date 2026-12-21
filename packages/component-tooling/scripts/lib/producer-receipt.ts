import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  createDiscoveryResolver,
  producerDiscovery,
  producerDiscoveryFresh,
} from './producer-inputs.ts';

export type FileEvidence = { path: string; hash: string };
export type ProducerSnapshot = {
  files: Map<string, string[]>;
  hashes: Map<string, string>;
  evidence: Map<string, FileEvidence>;
  directories: Map<string, string[]>;
  optionalPaths: Map<string, boolean>;
  roots: Map<string, string[]>;
};
export const createProducerSnapshot = (): ProducerSnapshot => ({
  files: new Map(),
  hashes: new Map(),
  evidence: new Map(),
  directories: new Map(),
  optionalPaths: new Map(),
  roots: new Map(),
});
type Receipt = {
  version: 1;
  inputs: FileEvidence[];
  outputs: FileEvidence[];
  proof?: {
    receiptHash: string;
    files: FileEvidence[];
    discovery?: ReturnType<typeof producerDiscovery>;
    proofHash?: string;
  };
};

function receiptHash(receipt: Receipt): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: receipt.version,
        inputs: receipt.inputs,
        outputs: receipt.outputs,
      }),
    )
    .digest('hex');
}

function validReceiptShape(receipt: Receipt, text: string): boolean {
  return (
    receipt.version === 1 &&
    Array.isArray(receipt.inputs) &&
    Array.isArray(receipt.outputs) &&
    text === JSON.stringify(receipt) &&
    Object.keys(receipt).every((key) => ['version', 'inputs', 'outputs', 'proof'].includes(key)) &&
    (receipt.proof === undefined ||
      (typeof receipt.proof.receiptHash === 'string' &&
        Array.isArray(receipt.proof.files) &&
        Object.keys(receipt.proof).every((key) =>
          ['receiptHash', 'files', 'discovery', 'proofHash'].includes(key),
        )))
  );
}

/** Bind an already verified collection to the core's success record. */
export function writeCollectionProof(
  root: string,
  path: string,
  paths: readonly string[],
  snapshot = createProducerSnapshot(),
): void {
  const text = readFileSync(path, 'utf8');
  const knownHash = snapshot.hashes.get(resolve(root, path));
  if (knownHash !== undefined && createHash('sha256').update(text).digest('hex') !== knownHash)
    throw new Error('Core receipt changed during proof generation');
  const receipt = JSON.parse(text) as Receipt;
  const content = {
    receiptHash: receiptHash(receipt),
    files: captureProducerFiles(root, paths, snapshot),
    discovery: producerDiscovery(root, snapshot),
  };
  receipt.proof = {
    ...content,
    proofHash: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
  };
  publishProducerReceipt(path, receipt);
}

/** A missing or changed proof falls back to the individual producer checks. */
export function collectionProofFresh(
  root: string,
  path: string,
  paths: readonly string[],
): boolean {
  try {
    const text = readFileSync(path, 'utf8');
    const receipt = JSON.parse(text) as Receipt;
    return (
      validReceiptShape(receipt, text) &&
      receipt.proof?.receiptHash === receiptHash(receipt) &&
      JSON.stringify(receipt.proof.files) === JSON.stringify(captureProducerFiles(root, paths)) &&
      text === readFileSync(path, 'utf8')
    );
  } catch {
    return false;
  }
}

export async function collectionProofFast(
  root: string,
  path: string,
  roots: Record<string, string[]>,
): Promise<boolean> {
  try {
    const text = readFileSync(path, 'utf8');
    const receipt = JSON.parse(text) as Receipt;
    const proof = receipt.proof;
    if (
      !validReceiptShape(receipt, text) ||
      proof?.receiptHash !== receiptHash(receipt) ||
      !proof.discovery ||
      proof.files.length === 0
    )
      return false;
    const content = {
      receiptHash: proof.receiptHash,
      files: proof.files,
      discovery: proof.discovery,
    };
    if (proof.proofHash !== createHash('sha256').update(JSON.stringify(content)).digest('hex'))
      return false;
    const names = new Set<string>();
    const resolvePath = createDiscoveryResolver(root);
    const paths: string[] = [];
    for (const entry of proof.files) {
      if (
        !entry ||
        typeof entry.path !== 'string' ||
        typeof entry.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.hash) ||
        Object.keys(entry).length !== 2 ||
        names.has(entry.path)
      )
        return false;
      const resolved = resolvePath(entry.path);
      if (!resolved.exists) return false;
      paths.push(resolved.path);
      names.add(entry.path);
    }
    let index = 0;
    const readers = Array.from({ length: 8 }, async () => {
      while (index < proof.files.length) {
        const current = index++;
        const entry = proof.files[current]!;
        const bytes = await Bun.file(paths[current]!).bytes();
        if (Bun.SHA256.hash(bytes, 'hex') !== entry.hash) throw new Error('Producer file changed');
      }
    });
    const [membership] = await Promise.all([
      producerDiscoveryFresh(root, proof.discovery, roots, resolvePath),
      Promise.all(readers),
    ]);
    return membership && text === readFileSync(path, 'utf8');
  } catch {
    return false;
  }
}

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
    const recordedHash = snapshot.hashes.get(resolve(root, path));
    if (
      recordedHash !== undefined &&
      createHash('sha256').update(recorded).digest('hex') !== recordedHash
    )
      return false;
    const expected: Receipt = {
      version: 1,
      inputs: captureProducerFiles(root, inputPaths, snapshot),
      outputs: captureProducerFiles(root, outputPaths, snapshot),
    };
    const parsed = JSON.parse(recorded) as Receipt;
    return (
      recorded === readFileSync(path, 'utf8') &&
      validReceiptShape(parsed, recorded) &&
      JSON.stringify({
        version: parsed.version,
        inputs: parsed.inputs,
        outputs: parsed.outputs,
      }) === JSON.stringify(expected)
    );
  } catch {
    return false;
  }
}
