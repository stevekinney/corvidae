/**
 * Which folder a Codex agent may work in. A person's agent works in any folder. One that anybody but
 * a signed-in person saves or tries, and one in a run that counts as an API key's, works outside the
 * folders the host names as its own.
 *
 * @module agent-working-folder
 */

import { AgentFileError } from './agent-file';

/**
 * Whether an agent that works in `directory` works in a folder of the host's own: one that is it,
 * contains it or lies inside it. A rejection counts as yes.
 */
export type OverlapsOwnFolder = (directory: string) => Promise<boolean>;

/** Why a caller such as a key can't have an agent work in `directory`, or `undefined` when it can. */
export async function workingFolderRefusal(
  directory: string | undefined,
  overlapsOwnFolder: OverlapsOwnFolder | undefined,
): Promise<string | undefined> {
  if (directory === undefined || overlapsOwnFolder === undefined) return undefined;
  if (!(await overlapsOwnFolder(directory).catch(() => true))) return undefined;
  return `This caller can't save or start an agent that works in "${directory}", because the host keeps its own files there. Choose another folder, or ask a person to do it.`;
}

/** Refuses a save, by anybody but a person, of an agent that works in a folder of the host's own. */
export async function assertWorkingFolderForKey(
  definition: {
    readonly codex?: { readonly workingDirectory?: string | undefined } | null | undefined;
  },
  overlapsOwnFolder: OverlapsOwnFolder | undefined,
): Promise<void> {
  const refusal = await workingFolderRefusal(definition.codex?.workingDirectory, overlapsOwnFolder);
  if (refusal !== undefined) throw new AgentFileError('working-folder-not-allowed', refusal);
}
