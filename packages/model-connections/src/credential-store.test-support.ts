/**
 * Fixtures for the sealed credential store tests (COR-3225): the application's older ChatGPT record
 * as a hand-written synthetic literal, and a real throwaway Bungalow home.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import { importEncryptionKey } from '@lostgradient/cryptography';
import { afterEach } from 'bun:test';

/**
 * A record the application's ChatGPT store wrote, with a throwaway key and values. The same literal
 * is pinned by `applications/interborough/src/host/chatgpt-credential-store-fixture.test.ts`, which
 * reads it through the real application store, so neither side can drift alone.
 */
export const OLD_FIXTURE = {
  keyMaterial: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  keyId: '6e779941253d0cf0d06bd4b6',
  legacyKey: 'old-fixture-account',
  secretName: 'chatgpt-sign-in-6027b4a650a8f0cb2676dd38130a96b1009e3242e38d84d2afd903e2d2fc79b2',
  text: '{"version":1,"key":"old-fixture-account","sealed":{"version":1,"ciphertext":"vCbxYoP__bNYO-WRhCWM5vI27obJo9oT189MiYvkJ08hMK9yJEGCO4Prg2d4yqf5nefKdUjJCHZdbCUiLkYz8dFSR9HIzh0YGnKFvM9sIsA-Fb2f7D_Da1GcSc7eX65fyuK0JnuTmU19ps8ha7_H3vMDkhGzWz2xgFeuwJg3eDKpi-9R-ky0MBmT-Q","iv":"QgMH0868PnBksagT","keyId":"6e779941253d0cf0d06bd4b6"}}',
  revision: '14666c3a89863351d788bd2d97a8f66527de52d2aecdd92fb21cd2df4b8d5232',
  value: { accessToken: 'old-fixture-access-token', refreshToken: 'old-fixture-refresh-token' },
} as const;

/** The value of a stored credential once its read settles, or `undefined` when there is none. */
export async function valueOf(read: Promise<{ readonly value: unknown } | undefined>) {
  const stored = await read;
  return stored?.value;
}

/** The text of a record once its read settles. */
export async function textOf(read: Promise<{ readonly text: string } | undefined>) {
  const stored = await read;
  return stored?.text;
}

/** The installation key of {@link OLD_FIXTURE}. */
export function oldFixtureKeys() {
  return importEncryptionKey(OLD_FIXTURE.keyMaterial).then((current) => ({ current }));
}

/** Creates throwaway homes that are removed after each test, and closes any a test left open. */
export function useThrowawayHomes() {
  const roots: string[] = [];
  const open: Bungalow[] = [];
  afterEach(() => {
    for (const home of open.splice(0)) {
      try {
        home.close();
      } catch {
        // Already closed.
      }
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  return {
    root(): string {
      const root = mkdtempSync(join(tmpdir(), 'credential-store-test-'));
      roots.push(root);
      return root;
    },
    async open(root: string, workspaceId?: string): Promise<Bungalow> {
      const home = await openLocalBungalow({
        name: 'credential-test',
        root,
        ...(workspaceId === undefined ? {} : { workspaceId }),
      });
      open.push(home);
      return home;
    },
  };
}

/** Every file under `root`, as relative path and contents, including names, for a leak scan. */
export function filesUnder(root: string, relative = ''): { path: string; text: string }[] {
  const found: { path: string; text: string }[] = [];
  for (const entry of readdirSync(join(root, relative))) {
    const path = join(relative, entry);
    const info = statSync(join(root, path));
    if (info.isDirectory()) found.push(...filesUnder(root, path));
    else found.push({ path, text: readFileSync(join(root, path), 'utf8') });
  }
  return found;
}
