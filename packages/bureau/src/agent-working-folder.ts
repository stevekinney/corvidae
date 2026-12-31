/**
 * Which folder a Codex agent may work in. A person's agent works in any folder. An agent that an
 * API key, or anybody else who is not a signed-in person, saves or starts works outside the folders
 * the host names as its own.
 *
 * @module agent-working-folder
 */

import { AgentFileError } from './agent-file';

/**
 * Whether an agent that works in `directory` works in a folder of the host's own: one that is it,
 * contains it or lies inside it. A rejection counts as yes.
 */
export type OverlapsOwnFolder = (directory: string) => Promise<boolean>;

/** Why nobody but a person may have an agent work in `directory`, or `undefined` when a key may. */
export async function workingFolderRefusal(
  directory: string | undefined,
  overlapsOwnFolder: OverlapsOwnFolder | undefined,
): Promise<string | undefined> {
  if (directory === undefined || overlapsOwnFolder === undefined) return undefined;
  if (!(await overlapsOwnFolder(directory).catch(() => true))) return undefined;
  return `Only a person can save or start an agent that works in "${directory}", because this host keeps its own files there. Choose another folder, or ask a person to do it.`;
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
