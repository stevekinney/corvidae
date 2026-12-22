/**
 * Cinder's authored guidance as one generated document. The `metadata` task writes it to
 * `.metadata/guidance.json`, which the package exports as `./guidance` the way it exports
 * `./manifest`, so the guidance ships inside the package and a reader takes it through that export.
 *
 * The document carries the text of the four guidance documents (the brand book, the interface
 * guide, core's README and the markup recipe) and of each page archetype, copied verbatim: a reader
 * projects them (the Cinder MCP's `get_guidance` does) and never re-authors them, so a changed
 * sentence in a document is a changed sentence in what it serves.
 *
 * A missing document, or an archetype directory with no page, fails the task, so the package never
 * ships guidance with a document quietly left out.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { guidanceMetadataPath } from './lib/metadata-files.ts';

/** Each guidance document, by the name a reader takes it under, and its path in the package. */
export const GUIDANCE_DOCUMENT_PATHS = {
  'brand-book': 'scripts/design-system/assets/brand-book.md',
  'interface-guide': 'documentation/interface-guide.md',
  readme: 'README.md',
  recipe: 'scripts/design-system/assets/recipe.md',
} as const;

/** The directory of the page archetypes, one `.html` page each. */
export const ARCHETYPES_DIRECTORY = 'scripts/design-system/assets/archetypes';

type GuidanceDocumentName = keyof typeof GUIDANCE_DOCUMENT_PATHS;

export type GuidanceMetadata = {
  /** The text of each guidance document, by name. */
  documents: Record<GuidanceDocumentName, string>;
  /** The markup of each page archetype, by file name (`browse.html`), in file-name order. */
  archetypes: Record<string, string>;
};

function readSource(packageRoot: string, path: string): string {
  const absolute = join(packageRoot, path);
  if (!existsSync(absolute)) {
    throw new Error(`${absolute} does not exist, and the package's guidance is built from it.`);
  }
  return readFileSync(absolute, 'utf8');
}

/** The guidance of the package at `packageRoot`, read from its authored documents. */
export function buildGuidance(packageRoot: string): GuidanceMetadata {
  const documents = Object.fromEntries(
    Object.entries(GUIDANCE_DOCUMENT_PATHS).map(([name, path]) => [
      name,
      readSource(packageRoot, path),
    ]),
  ) as Record<GuidanceDocumentName, string>;
  const directory = join(packageRoot, ARCHETYPES_DIRECTORY);
  const pages = existsSync(directory)
    ? readdirSync(directory)
        .filter((file) => file.endsWith('.html'))
        .toSorted()
    : [];
  if (pages.length === 0) {
    throw new Error(`${directory} holds no page archetype, and the package's guidance lists them.`);
  }
  const archetypes = Object.fromEntries(
    pages.map((file) => [file, readSource(packageRoot, join(ARCHETYPES_DIRECTORY, file))]),
  );
  return { documents, archetypes };
}

/** Write the guidance of the package at `packageRoot` to its `.metadata/guidance.json`. */
export async function writeGuidanceMetadata(
  packageRoot: string,
  output = guidanceMetadataPath(packageRoot),
): Promise<void> {
  await Bun.write(output, `${JSON.stringify(buildGuidance(packageRoot), null, 2)}\n`);
}
