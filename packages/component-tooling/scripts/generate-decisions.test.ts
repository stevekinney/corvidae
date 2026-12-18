import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { throwingRejectionOf } from '@lostgradient/testing';

import { writeDecisionsMetadata } from './generate-decisions.ts';
import { DECISIONS_LEDGER_PATH } from './lib/decisions-ledger.ts';
import { decisionsMetadataPath } from './lib/metadata-files.ts';

const REPOSITORY_ROOT = join(import.meta.dir, '../../..');
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A repository with `ledger` at the ledger's path, and the package root inside it. */
function repositoryWith(ledger: string): string {
  const root = mkdtempSync(join(tmpdir(), 'cinder-decisions-'));
  directories.push(root);
  mkdirSync(join(root, 'components/core'), { recursive: true });
  writeFileSync(join(root, DECISIONS_LEDGER_PATH), ledger);
  return join(root, 'components/core');
}

describe('the ledger Cinder ships as ./decisions', () => {
  test("is the ledger's own text, byte for byte, so no field is re-authored", async () => {
    const ledger = readFileSync(join(REPOSITORY_ROOT, DECISIONS_LEDGER_PATH), 'utf8');
    const packageRoot = repositoryWith(ledger);
    await writeDecisionsMetadata(packageRoot);
    expect(readFileSync(decisionsMetadataPath(packageRoot), 'utf8')).toBe(ledger);
  });

  test('fails the task on a ledger with a duplicate id, and writes nothing', async () => {
    const entry = {
      id: 'same',
      decision: 'x',
      kind: 'owner',
      source: 'COR-1',
      decidedAt: '2026-12-17',
      subject: 'Button',
    };
    const packageRoot = repositoryWith(JSON.stringify({ version: 1, decisions: [entry, entry] }));
    expect(await throwingRejectionOf(writeDecisionsMetadata(packageRoot))).toThrow(
      '"same" is a duplicate',
    );
    expect(await Bun.file(decisionsMetadataPath(packageRoot)).exists()).toBe(false);
  });
});
