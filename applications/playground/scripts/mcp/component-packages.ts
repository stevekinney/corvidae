/**
 * The packages the Cinder MCP server answers for, each read through its published `./manifest`
 * export. A manifest is bundled into the Worker; a component's schema, variables, examples and
 * constraints are too large to bundle for all of them, so the build writes each to a static asset
 * (`knowledge-asset.ts`) that the Worker reads on demand.
 */

import chatManifest from '@lostgradient/chat/manifest';
import coreManifest from '@lostgradient/cinder/manifest';
import editorManifest from '@lostgradient/editor/manifest';
import terminalManifest from '@lostgradient/terminal/manifest';

import { ComponentKnowledge, type KnowledgeSource } from './component-knowledge.ts';

export const COMPONENT_SOURCES: readonly KnowledgeSource[] = [
  { name: '@lostgradient/cinder', manifest: coreManifest },
  { name: '@lostgradient/chat', manifest: chatManifest },
  { name: '@lostgradient/editor', manifest: editorManifest },
  { name: '@lostgradient/terminal', manifest: terminalManifest },
];

/** The packages' npm names, in the order the tools list them. */
export const PACKAGE_NAMES = COMPONENT_SOURCES.map((source) => source.name) as [
  string,
  ...string[],
];

/** The package that ships Cinder's guidance and tokens, and so the one whose version they carry. */
export const CINDER_PACKAGE_NAME = COMPONENT_SOURCES[0]!.name;

let knowledge: ComponentKnowledge | undefined;

/** The parsed knowledge, built on first use and kept for the life of the isolate. */
export function componentKnowledge(): ComponentKnowledge {
  knowledge ??= new ComponentKnowledge(COMPONENT_SOURCES);
  return knowledge;
}
