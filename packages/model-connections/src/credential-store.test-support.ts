/**
 * Fixtures for the sealed credential store tests (COR-3225): the application's older ChatGPT record
 * as a hand-written synthetic literal, and a real throwaway Bungalow home.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import { encrypt, importEncryptionKey } from '@lostgradient/cryptography';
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
  text: '{"version":1,"key":"old-fixture-account","sealed":{"version":1,"ciphertext":"Vp5L-EzZnfTm48184BTBfIgWl2ilHqnULHwAVPOOTCAZMEWC_RKmvWmMDY0T0CICf1Q1ehbXRl976IN2-7A0-DI6OF8EKxp3bN9Q7E5A9jDTwIaTPhIbj4D30aFI2C40iv-HIFCQSw8igVHzNtU9rT95KoMr-5oNNYKImq7THPSSwOOEjuC3emKJPLid4SqOnILsa68X4CrhMH5wm39KoiO-IaTIMf9nZLTSHsb6-XbAfEOm-iUR7KXRrD7Ff9CEYJ-OoP_JpAf2PYzaewXNq6lCZSPhg40lwXu1Qx-17FtC_hYP79XS1RU4x46jQzy7NHU5n7nLQI91ZluTo9tA5dmzgUm6t249LrLTc4I9sQ5--VzCcVqiM6plFWPFk_zzL5jok03IE2AmNJoI57tHUZY2JcCJNpOKBIopjOkU8UDREm09_wQVqEs9GNhIWfPFdilyxi036ZC9XScBSIPXkZe6LG2gMW6ltGcHub4LD9Uy0X0BdjduzR52beYvYG5KLPSE5W8GghM052SFeAWiZDFrXYFUzWYQJjTihheIaA","iv":"QGMnQlDPFsrlKPqz","keyId":"6e779941253d0cf0d06bd4b6"}}',
  revision: '302f7b3fff695475a2ebd912bce458ecff8f0a2436e4c0f9f4b2001d1135924d',
  value: {
    version: 1,
    clientId: 'old-fixture-client',
    hostId: 'old-fixture-host',
    issuer: 'https://issuer.example.test',
    subject: 'old-fixture-subject',
    idToken: 'old-fixture-id-token',
    tokenType: 'Bearer',
    scopes: ['openid', 'offline_access'],
    tokens: {
      accessToken: 'old-fixture-access-token',
      refreshToken: 'old-fixture-refresh-token',
      expiresAt: 5000,
    },
    savedAt: 400,
  },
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

/**
 * The text of the older store's record for {@link OLD_FIXTURE}'s key, sealed the way the application
 * seals it, with the fixture's credential record changed by `overrides` (a `tokens` of `null` is a
 * signed-out record).
 */
export async function oldRecordText(overrides: Record<string, unknown>) {
  const key = await importEncryptionKey(OLD_FIXTURE.keyMaterial);
  const value = { ...OLD_FIXTURE.value, ...overrides };
  const sealed = await encrypt(JSON.stringify({ key: OLD_FIXTURE.legacyKey, value }), key);
  return JSON.stringify({ version: 1, key: OLD_FIXTURE.legacyKey, sealed });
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
