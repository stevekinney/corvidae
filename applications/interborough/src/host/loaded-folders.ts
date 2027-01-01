/**
 * The folders the host reads its agents, workflows, checks, plugins and skills from, for the
 * question whether a Codex agent changes one of them. Most lie in the home; a content folder can be
 * a link to another place, and a `--plugin` folder and a configured skill directory can be anywhere.
 *
 * @module loaded-folders
 */
import type { Bungalow } from '@lostgradient/bungalow';
import { resolve } from 'node:path';

import { localContentDirectory, type ContentKinds } from './locations.ts';
import { readSkillsConfiguration } from './skills-configuration.ts';

/** What the folders are read from. */
export interface LoadedFoldersOptions {
  /** The home, which says where each content folder and the configuration are. */
  readonly bungalow: Pick<Bungalow, 'content' | 'readConfiguration' | 'configurationLocation'>;
  /** The kinds of place content can be in. A folder that isn't on this machine isn't listed. */
  readonly contentKinds: ContentKinds;
  /** The names of the content folders, such as `agents`. */
  readonly contentNames: readonly string[];
  /** The `--plugin` folders, absolute or relative to the working directory. */
  readonly developmentPlugins: readonly string[];
}

/**
 * Lists the folders. The skill directories are read from the configuration at each call, because a
 * person can add one while the host runs; the call rejects when the configuration cannot be read.
 */
export function createLoadedFolders(
  options: LoadedFoldersOptions,
): () => Promise<readonly string[]> {
  const { bungalow, contentKinds, contentNames } = options;
  const developmentPlugins = options.developmentPlugins.map((path) => resolve(path));
  return async () => {
    const { text } = await bungalow.readConfiguration();
    const skills = readSkillsConfiguration(text, bungalow.configurationLocation);
    return [
      ...contentNames
        .map((name) => localContentDirectory(bungalow.content(name), contentKinds))
        .filter((path) => path !== undefined),
      ...developmentPlugins,
      ...skills.sources.map((source) => source.path),
    ];
  };
}
