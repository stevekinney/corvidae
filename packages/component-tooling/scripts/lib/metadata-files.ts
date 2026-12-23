/**
 * Where a component package's derived metadata lives, and how to read it.
 *
 * The `metadata` Turborepo task of cinder, chat, editor and terminal
 * (`scripts/generate-component-artifacts.ts`) writes an ignored `.metadata/` directory in the
 * package:
 *
 * ```text
 * .metadata/components.json        the package manifest
 * .metadata/a2ui-catalog.json      Cinder's A2UI catalog (cinder only)
 * .metadata/guidance.json          Cinder's authored guidance documents and page archetypes (cinder only)
 * .metadata/token-readers.json     the design tokens each component's stylesheets read, by component id
 * .metadata/decisions.json         the settled-decisions ledger, `components/ui.decisions.json` as written (cinder only)
 * .metadata/<id>/schema.json       each component's props schema
 * .metadata/<id>/variables.json    the custom properties it declares
 * .metadata/<id>/examples.json     generated from Cinder scenarios or copied from a private sidecar
 * .metadata/<id>/constraints.json  a copy of its authored <id>.constraints.json, when it has one
 * .metadata/<id>/<id>-enhancement.ts  a copy of its runtime enhancement module, when it has one
 * ```
 *
 * Cinder's `.metadata/<id>/` holds every component's files wherever the component lives, so its
 * manifest never points into a family workspace's `src`.
 *
 * The package exports them as `./manifest`, `./<id>/schema`, `./<id>/variables`,
 * `./<id>/examples` and `./<id>/constraints`, each package its token readers as `./token-readers`,
 * and Cinder its guidance as `./guidance` and its settled decisions as `./decisions`. Read them through this module rather than importing the
 * JSON statically, so a type-check never depends on a generated file and a missing one names the
 * command that makes it.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import type { ComponentSchema } from '../../src/schema-types.ts';
import type { FileEvidence } from './producer-inputs.ts';
import { publishProducerReceipt } from './producer-receipt.ts';

type StagedPublication = {
  stage: string;
  stagedMetadata: string;
  liveMetadata: string;
  receiptPath?: string;
  inputs?: FileEvidence[];
  outputs: FileEvidence[];
};

export class MetadataRollbackError extends AggregateError {}

/** Validate the entire batch before replacing any live directory. */
export function publishStagedMetadata(
  publications: readonly StagedPublication[],
  validate: () => void,
): void {
  validate();
  const completed: Array<{
    publication: StagedPublication;
    metadataBackedUp: boolean;
    receiptBackedUp: boolean;
    receiptReady: boolean;
    installed: boolean;
  }> = [];
  try {
    for (const publication of publications) {
      const { stage, stagedMetadata, liveMetadata, receiptPath, inputs, outputs } = publication;
      const state = {
        publication,
        metadataBackedUp: false,
        receiptBackedUp: false,
        receiptReady: false,
        installed: false,
      };
      completed.push(state);
      if (receiptPath !== undefined && existsSync(receiptPath)) {
        renameSync(receiptPath, join(stage, 'previous-receipt'));
        state.receiptBackedUp = true;
      }
      state.receiptReady = true;
      if (existsSync(liveMetadata)) {
        renameSync(liveMetadata, join(stage, 'previous'));
        state.metadataBackedUp = true;
      }
      renameSync(stagedMetadata, liveMetadata);
      state.installed = true;
      if (receiptPath !== undefined && inputs !== undefined)
        publishProducerReceipt(receiptPath, { version: 1, inputs, outputs });
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const state of completed.toReversed()) {
      try {
        const { stage, liveMetadata, receiptPath } = state.publication;
        if (state.installed) rmSync(liveMetadata, { recursive: true, force: true });
        if (state.metadataBackedUp) renameSync(join(stage, 'previous'), liveMetadata);
        if (receiptPath !== undefined && state.receiptReady) {
          rmSync(receiptPath, { force: true });
          if (state.receiptBackedUp) renameSync(join(stage, 'previous-receipt'), receiptPath);
        }
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length)
      throw new MetadataRollbackError(
        [error, ...failures],
        'Metadata rollback failed; staging backups were retained',
      );
    throw error;
  }
}

/**
 * The text of a JSON document copied from `fromPath` to `toPath`, with a relative `$schema`
 * re-pointed so it names the same file from the copy. An examples document's `$schema` is relative
 * to the authored file beside the component; copied unchanged into `.metadata/<id>/`, it would
 * climb out of the repository. A document with no `$schema`, or a URL or absolute one, is
 * returned as it was.
 */
export function relocatedJsonDocument(text: string, fromPath: string, toPath: string): string {
  const document = JSON.parse(text) as Record<string, unknown>;
  const schema = document['$schema'];
  if (typeof schema !== 'string' || isAbsolute(schema) || /^[a-z][a-z0-9+.-]*:/i.test(schema)) {
    return text;
  }
  const target = resolve(dirname(fromPath), schema);
  const moved = relative(dirname(toPath), target).split('\\').join('/');
  return `${JSON.stringify({ ...document, $schema: moved }, null, 2)}\n`;
}

/** The directory, inside a component package, that the `metadata` task writes. */
export const METADATA_DIRECTORY = '.metadata';

/** The derived files of one component. */
export type ComponentMetadataKind = 'schema' | 'variables' | 'examples' | 'constraints';

export function metadataRoot(packageRoot: string): string {
  return join(packageRoot, METADATA_DIRECTORY);
}

/** Reuse identical live files in a complete private staging tree without changing their mtimes. */
export function reuseUnchangedMetadata(stage: string, live: string): void {
  for (const entry of readdirSync(stage, { withFileTypes: true })) {
    const staged = join(stage, entry.name);
    const previous = join(live, entry.name);
    if (entry.isDirectory()) {
      reuseUnchangedMetadata(staged, previous);
    } else if (entry.isFile()) {
      const candidate = `${staged}.${randomUUID()}.reuse`;
      try {
        try {
          linkSync(previous, candidate);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        if (readFileSync(candidate).equals(readFileSync(staged))) renameSync(candidate, staged);
      } finally {
        rmSync(candidate, { force: true });
      }
    }
  }
}

export function componentMetadataPath(
  packageRoot: string,
  id: string,
  kind: ComponentMetadataKind,
): string {
  return join(metadataRoot(packageRoot), id, `${kind}.json`);
}

/** The copy of a component's runtime enhancement module the `metadata` task makes. */
export function enhancementMetadataPath(packageRoot: string, id: string): string {
  return join(metadataRoot(packageRoot), id, `${id}-enhancement.ts`);
}

export function manifestMetadataPath(packageRoot: string): string {
  return join(metadataRoot(packageRoot), 'components.json');
}

export function guidanceMetadataPath(packageRoot: string): string {
  return join(metadataRoot(packageRoot), 'guidance.json');
}

export function decisionsMetadataPath(packageRoot: string): string {
  return join(metadataRoot(packageRoot), 'decisions.json');
}

export function tokenReadersMetadataPath(packageRoot: string): string {
  return join(metadataRoot(packageRoot), 'token-readers.json');
}

/** The command that writes a package's `.metadata/`, for error messages. */
export function metadataCommand(packageRoot: string): string {
  // The directory name is not the package name (`components/core` is `@lostgradient/cinder`).
  const manifest: { name: string } = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf8'),
  );
  return `bunx turbo run metadata --filter=${manifest.name}`;
}

/** Parse one generated metadata file, or throw naming the command that generates it. */
export function readMetadataFile<T>(path: string, packageRoot: string): T {
  if (!existsSync(path)) {
    throw new Error(`${path} does not exist: run \`${metadataCommand(packageRoot)}\` first.`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function readComponentMetadata<T>(
  packageRoot: string,
  id: string,
  kind: ComponentMetadataKind,
): T {
  return readMetadataFile<T>(componentMetadataPath(packageRoot, id, kind), packageRoot);
}

const CINDER_PACKAGE_ROOT = join(import.meta.dir, '../../../../components/core');

/** A component's generated props schema (cinder's unless `packageRoot` names another package). */
export function readComponentSchema(
  id: string,
  packageRoot: string = CINDER_PACKAGE_ROOT,
): ComponentSchema {
  return readComponentMetadata<ComponentSchema>(packageRoot, id, 'schema');
}

/** The custom properties a component declares (cinder's unless `packageRoot` says otherwise). */
export function readComponentVariables(
  id: string,
  packageRoot: string = CINDER_PACKAGE_ROOT,
): readonly string[] {
  return readComponentMetadata<string[]>(packageRoot, id, 'variables');
}
