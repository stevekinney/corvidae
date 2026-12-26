/**
 * The last known, non-secret identity the saved Codex model list belongs to (COR-3428), kept beside
 * the list so it can be shown after a restart while the account cannot be read. It is read strictly
 * and is never authority: a start asks the account itself.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

const schema = z.discriminatedUnion('billing', [
  z.strictObject({
    version: z.literal(1),
    billing: z.literal('plan-token'),
    account: z.string().min(1),
    revision: z.string().min(1),
  }),
  // A key's revision is a digest of the key, read again when it is needed and never saved.
  z.strictObject({
    version: z.literal(1),
    billing: z.literal('api-key'),
    account: z.string().min(1),
  }),
]);

/** Version 1 of the saved identity. */
export type CodexSavedIdentity = z.infer<typeof schema>;

/** The saved identity in `file`, or `undefined` when there is none or it is anything else. */
export async function readCodexIdentity(file: string): Promise<CodexSavedIdentity | undefined> {
  try {
    return schema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return undefined;
  }
}

/** Saves the identity, replacing the file whole. A failure leaves the earlier one. */
export async function writeCodexIdentity(
  file: string,
  identity: CodexSavedIdentity,
): Promise<void> {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } catch {
    // The list is then not shown to an unreadable account after a restart.
  } finally {
    await rm(temporary, { force: true });
  }
}
