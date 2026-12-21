/**
 * Validate committed component example metadata and its manifest relationship.
 *
 * Catches a component page that renders only a heading, because the component has no example
 * file; an `*.examples.json` entry with no example file behind it; an example file that no entry
 * lists, so the page and the machine-readable examples disagree; and an entry whose `code` has
 * drifted from its file (`generate-component-artifacts.ts --fix` rewrites it). A compose-only
 * part needs no examples of its own: its page renders its parent's, so it needs a parent that has
 * them. There is no allowlist; a component that cannot have an example is compose-only.
 *
 * Added with the examples check (2026-12-15) after about thirty component pages shipped with no
 * rendered example, declared examples had no file, and about forty `code` strings had drifted.
 * Review by 2027-03-15: keep it only if it has caught a missing or drifted example by then.
 */

import { existsSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

import type { Manifest } from './generate-manifest.ts';
import {
  exampleFileIds,
  readExecutableExamples,
  syncExampleCode,
} from './lib/component-example-code.ts';
import { cinderExampleRoots, familyPackageRoots } from './lib/component-families.ts';
import { declaredComponents, readComponentMeta } from './lib/component-meta.ts';
import {
  componentPackage,
  packageRelative,
  type ComponentPackage,
} from './lib/component-package.ts';
import { componentMetadataPath, manifestMetadataPath } from './lib/metadata-files.ts';
import { readJsonFile } from './lib/read-json-file.ts';

/** Every package's examples validate against the examples schema the tooling owns. */
const SCHEMA_PATH = join(import.meta.dir, '../src/schemas/examples.schema.json');

/**
 * The package `checkCommittedExamples` is checking (cinder unless it was given another root). The
 * check runs one package at a time, so the helpers below read it instead of threading it through.
 */
let active: ComponentPackage = componentPackage();
let PACKAGE_ROOT = active.root;
let COMPONENTS_ROOT = active.componentsRoot;
let MANIFEST_PATH = manifestMetadataPath(PACKAGE_ROOT);
let PUBLIC_ROOT_IMPORT = active.publicImport;

function activate(pkg: ComponentPackage): void {
  active = pkg;
  PACKAGE_ROOT = pkg.root;
  COMPONENTS_ROOT = pkg.componentsRoot;
  MANIFEST_PATH = manifestMetadataPath(PACKAGE_ROOT);
  PUBLIC_ROOT_IMPORT = pkg.publicImport;
}

export type ExampleArtifact = {
  component: string;
  import: string;
  examples: Array<{ code: string }>;
};
type ExampleValidator = ValidateFunction<ExampleArtifact>;

export type ComponentLocation = {
  directory: string;
  id: string;
};

/** Compare a generated artifact with the current executable sources, including its presence. */
export function validateGeneratedExamples(
  actual: unknown,
  expected: unknown,
  path: string,
): string[] {
  return JSON.stringify(actual) === JSON.stringify(expected)
    ? []
    : [`${path}: generated examples differ from executable scenarios`];
}

function formatSchemaErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map((error) => `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`)
    .join('; ');
}

async function componentLocations(): Promise<ComponentLocation[]> {
  const locations: ComponentLocation[] = [];
  // Core holds no component directory; each family's own check covers its components.
  if (!existsSync(COMPONENTS_ROOT)) return locations;
  const entries = await readdir(COMPONENTS_ROOT, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name === 'icons') continue;
    locations.push({
      directory: join(COMPONENTS_ROOT, entry.name),
      id: entry.name,
    });
  }

  return locations.toSorted((a, b) => a.directory.localeCompare(b.directory));
}

/** Where the manifest says the examples are: the `metadata` task's copy in `.metadata/`. */
function artifactPath(location: ComponentLocation): string {
  return packageRelative(active, componentMetadataPath(PACKAGE_ROOT, location.id, 'examples'));
}

function readManifest(): Promise<Manifest> {
  return readJsonFile<Manifest>(MANIFEST_PATH);
}

async function validateArtifact(
  location: ComponentLocation,
  entryName: string,
  validator: ExampleValidator,
  manifestById: ReadonlyMap<string, Manifest['components'][number]>,
): Promise<string[]> {
  const path = join(location.directory, entryName);
  const packagePath = relative(PACKAGE_ROOT, path);
  const artifactId = entryName.slice(0, -'.examples.json'.length);
  let artifact: unknown;

  try {
    artifact = await Bun.file(path).json();
  } catch (error) {
    return [
      `${packagePath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    ];
  }

  return validateExampleArtifactValue(
    artifact,
    location,
    artifactId,
    packagePath,
    validator,
    manifestById.get(artifactId),
  );
}

export function validateExampleArtifactValue(
  artifact: unknown,
  location: ComponentLocation,
  artifactId: string,
  packagePath: string,
  validator: ExampleValidator,
  manifestComponent: Manifest['components'][number] | undefined,
): string[] {
  if (!validator(artifact)) {
    return [`${packagePath}: schema validation failed (${formatSchemaErrors(validator.errors)})`];
  }

  const metadataIssues = validateArtifactMetadata(artifact, location, artifactId, packagePath);
  if (manifestComponent === undefined) {
    return [...metadataIssues, `${packagePath}: no matching component in components.json`];
  }
  return [
    ...metadataIssues,
    ...validateManifestRelation(manifestComponent, location, artifactId, packagePath),
  ];
}

function validateArtifactMetadata(
  value: ExampleArtifact,
  location: ComponentLocation,
  artifactId: string,
  packagePath: string,
): string[] {
  const issues: string[] = [];
  if (artifactId !== location.id) {
    issues.push(`${packagePath}: filename does not match owning directory "${location.id}"`);
  }
  if (value.component !== location.id) {
    issues.push(
      `${packagePath}: component "${value.component}" does not match owning directory "${location.id}"`,
    );
  }
  if (value.import !== PUBLIC_ROOT_IMPORT) {
    issues.push(`${packagePath}: import must use public root "${PUBLIC_ROOT_IMPORT}"`);
  }
  if (
    value.examples.some((example) =>
      new RegExp(`(?:from|import)\\s+['"]${PUBLIC_ROOT_IMPORT.replaceAll('/', '\\/')}\\/`).test(
        example.code,
      ),
    )
  ) {
    issues.push(
      `${packagePath}: example code must use the public root import "${PUBLIC_ROOT_IMPORT}"`,
    );
  }
  return issues;
}

function validateManifestRelation(
  manifestComponent: Manifest['components'][number],
  location: ComponentLocation,
  artifactId: string,
  packagePath: string,
): string[] {
  const issues: string[] = [];
  if (!manifestComponent.hasExamples) {
    issues.push(`${packagePath}: components.json does not advertise this examples artifact`);
  }
  if (manifestComponent.import !== PUBLIC_ROOT_IMPORT) {
    issues.push(
      `components.json ${artifactId}: import is not the public root "${PUBLIC_ROOT_IMPORT}"`,
    );
  }
  if (manifestComponent.artifacts.examples !== artifactPath(location)) {
    issues.push(
      `${packagePath}: manifest artifact path is "${manifestComponent.artifacts.examples ?? 'absent'}"`,
    );
  }
  return issues;
}

async function validateLocation(
  location: ComponentLocation,
  validator: ExampleValidator,
  manifestById: ReadonlyMap<string, Manifest['components'][number]>,
): Promise<{ issues: string[]; paths: string[] }> {
  const issues: string[] = [];
  const paths: string[] = [];
  for (const entry of await readdir(location.directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.examples.json')) continue;
    if (entry.name === `${location.id}.examples.json`) paths.push(artifactPath(location));
    issues.push(...(await validateArtifact(location, entry.name, validator, manifestById)));
  }
  return { issues, paths };
}

/** The ids an `*.examples.json` lists, or none when the component has no such file. */
function listedExampleIds(directory: string, componentId: string): string[] {
  const path = join(directory, `${componentId}.examples.json`);
  if (!existsSync(path)) return [];
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const examples = (parsed as { examples?: Array<{ id?: unknown }> }).examples;
  return (examples ?? []).flatMap((entry) => (typeof entry.id === 'string' ? [entry.id] : []));
}

/** Entries and files must pair one to one, and each entry's code must match its file. */
export function validateExamplePairing(
  where: string,
  directory: string,
  componentId: string,
  files: readonly string[],
): string[] {
  const issues: string[] = [];
  const listed = listedExampleIds(directory, componentId);
  for (const id of listed) {
    if (!files.includes(id)) {
      issues.push(`${where}: example "${id}" has no examples/${id}.example.svelte`);
    }
  }
  for (const id of files) {
    if (!listed.includes(id)) {
      issues.push(
        `${where}: examples/${id}.example.svelte is not listed in ${componentId}.examples.json`,
      );
    }
  }
  const { drifted, failures } = syncExampleCode(directory, componentId, false);
  for (const id of drifted) {
    issues.push(
      `${where}: example "${id}" code differs from its file (generate-component-artifacts.ts --fix rewrites it)`,
    );
  }
  for (const failure of failures) issues.push(`${where}: ${failure}`);
  return issues;
}

/**
 * Every component renders an example: its own file or, when it is compose-only, its parent's.
 * Entries and files pair one to one.
 */
function validateExampleCoverage(): string[] {
  const issues: string[] = [];
  const components = active.isCinder
    ? familyPackageRoots(PACKAGE_ROOT).flatMap(declaredComponents)
    : declaredComponents(PACKAGE_ROOT);
  const rootsByPart = new Map<string, string>();
  const composeOnly = new Set<string>();
  for (const component of components) {
    const result = readComponentMeta(component.directory, component.id);
    if (!result.ok) continue;
    for (const part of result.metadata.compound?.parts ?? []) rootsByPart.set(part, component.id);
    if (result.metadata.composeOnly === true) composeOnly.add(component.id);
  }
  const fileIds = new Map(
    components.map((component) => [
      component.id,
      exampleFileIds(component.directory, component.id),
    ]),
  );
  for (const component of components) {
    const files = fileIds.get(component.id) ?? [];
    const where = packageRelative(active, component.directory);
    if (active.publicImport !== '@lostgradient/cinder') {
      issues.push(...validateExamplePairing(where, component.directory, component.id, files));
    }
    if (files.length > 0) continue;
    if (!composeOnly.has(component.id)) {
      issues.push(
        `${where}: renders no example; add examples/<name>.example.svelte, or mark it composeOnly in its meta`,
      );
      continue;
    }
    const root = rootsByPart.get(component.id);
    if (root === undefined) {
      issues.push(`${where}: is composeOnly but no component lists it in compound.parts`);
    } else if ((fileIds.get(root) ?? []).length === 0) {
      issues.push(`${where}: is composeOnly but its parent "${root}" has no example`);
    }
  }
  return issues;
}

/** Return every committed example-sidecar issue; an empty array means valid. */
export async function checkCommittedExamples(packageRoot?: string): Promise<string[]> {
  activate(componentPackage(packageRoot));
  const [locations, manifest, schema] = await Promise.all([
    componentLocations(),
    readManifest(),
    Bun.file(SCHEMA_PATH).json(),
  ]);
  const validator = new Ajv({ allErrors: true, strict: false }).compile<ExampleArtifact>(schema);
  const manifestById = new Map(manifest.components.map((component) => [component.id, component]));
  const issues: string[] = [];
  const discoveredArtifacts = new Set<string>();

  if (active.isCinder) {
    const components = familyPackageRoots(PACKAGE_ROOT).flatMap(declaredComponents);
    const declared = new Set(components.map((component) => component.id));
    for (const root of cinderExampleRoots(PACKAGE_ROOT)) {
      if (!existsSync(root)) continue;
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          !declared.has(entry.name) &&
          existsSync(join(root, entry.name, 'examples'))
        ) {
          issues.push(`${entry.name}: scenarios have no owning component`);
        }
      }
    }
    for (const component of components) {
      const location = { directory: component.directory, id: component.id };
      try {
        const target = componentMetadataPath(PACKAGE_ROOT, component.id, 'examples');
        const artifact = readExecutableExamples(
          component.directory,
          component.id,
          PUBLIC_ROOT_IMPORT,
          relative(dirname(target), SCHEMA_PATH).split('\\').join('/'),
        );
        const actual = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : undefined;
        issues.push(...validateGeneratedExamples(actual, artifact, artifactPath(location)));
        if (artifact === undefined && manifestById.get(component.id)?.hasExamples) {
          issues.push(
            `components.json ${component.id}: advertises examples without executable scenarios`,
          );
        }
        if (artifact === undefined) continue;
        const path = artifactPath(location);
        issues.push(
          ...validateExampleArtifactValue(
            artifact,
            location,
            component.id,
            path,
            validator,
            manifestById.get(component.id),
          ),
        );
        discoveredArtifacts.add(path);
      } catch (error) {
        issues.push(`${component.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  for (const location of locations) {
    const result = await validateLocation(location, validator, manifestById);
    issues.push(...result.issues);
    for (const path of result.paths) discoveredArtifacts.add(path);
  }

  // Core's manifest also lists each family's components; a family's own lint checks their
  // sidecars, so this package checks only the components it holds.
  const packageDirectory = relative(dirname(dirname(PACKAGE_ROOT)), PACKAGE_ROOT)
    .split('\\')
    .join('/');
  for (const component of manifest.components) {
    if (!component.sourceDirectory.startsWith(`${packageDirectory}/`)) continue;
    const expected = component.artifacts.examples;
    if (component.hasExamples && expected !== undefined && !discoveredArtifacts.has(expected)) {
      issues.push(
        `components.json ${component.id}: advertised examples artifact "${expected}" is missing`,
      );
    }
  }

  issues.push(...validateExampleCoverage());

  return issues;
}

async function main(): Promise<void> {
  const issues = await checkCommittedExamples();
  if (issues.length > 0) {
    for (const issue of issues) process.stderr.write(`component examples: ${issue}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write('component examples: OK\n');
}

if (import.meta.main) await main();
