/**
 * The packages the Cinder MCP server answers for, each read through its published `./manifest`
 * export. A manifest is bundled into the Worker; a component's schema, variables, examples and
 * constraints are too large to bundle for all of them, so the build writes each to a static asset
 * (`knowledge-asset-path.ts`) that the Worker reads on demand.
 */

import chatManifest from '@lostgradient/chat/manifest';
import coreManifest from '@lostgradient/cinder/manifest';
import editorManifest from '@lostgradient/editor/manifest';
import terminalManifest from '@lostgradient/terminal/manifest';

import { ComponentKnowledge, type KnowledgeSource } from './component-knowledge.ts';

/**
 * The version every package reports. The workspace carries no version for any of them (the release
 * workflow takes each one as an input), and this site describes `main`, so it is the sentinel the
 * workspace already uses for the same fact (`CINDER_BASE.packageVersion`).
 */
export const WORKSPACE_VERSION = 'workspace';

export const COMPONENT_SOURCES: readonly KnowledgeSource[] = [
  { name: '@lostgradient/cinder', version: WORKSPACE_VERSION, manifest: coreManifest },
  { name: '@lostgradient/chat', version: WORKSPACE_VERSION, manifest: chatManifest },
  { name: '@lostgradient/editor', version: WORKSPACE_VERSION, manifest: editorManifest },
  { name: '@lostgradient/terminal', version: WORKSPACE_VERSION, manifest: terminalManifest },
];

/** The packages' npm names, in the order the tools list them. */
export const PACKAGE_NAMES = COMPONENT_SOURCES.map((source) => source.name) as [
  string,
  ...string[],
];

let knowledge: ComponentKnowledge | undefined;

/** The parsed knowledge, built on first use and kept for the life of the isolate. */
export function componentKnowledge(): ComponentKnowledge {
  knowledge ??= new ComponentKnowledge(COMPONENT_SOURCES);
  return knowledge;
}
