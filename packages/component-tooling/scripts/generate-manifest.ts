/**
 * Builds a component package's `components.json`, the machine-readable index of its public
 * components, which the `metadata` task writes to `.metadata/components.json` and the package
 * exports as `./manifest`.
 *
 * The generator fails loudly when any component's `<name>.meta.json` is missing or invalid — a
 * partial manifest is never written to disk. `hasExamples` and `hasConstraints` follow the
 * generated examples and authored `<name>.constraints.json` on disk.
 */

import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import type { ValidateFunction } from 'ajv';
import Ajv from 'ajv/dist/2020.js';

import type { CategoryId, StatusLevel } from '../src/manifest.meta.ts';
import { categories, overlapFamilies, statusLevels } from '../src/manifest.meta.ts';
import { discoverComponentEnhancements } from './lib/component-enhancements.ts';
import {
  familyPackageRoots,
  resolvePackageComponents,
  type ResolvedComponent,
} from './lib/component-families.ts';
import type { A11yMetadata, AvoidWhenEntry, ComponentMetadata } from './lib/component-meta.ts';
import { extractAllComponentMetadata } from './lib/component-meta.ts';
import {
  componentPackage,
  packageRelative,
  type ComponentPackage,
} from './lib/component-package.ts';
import {
  componentMetadataPath,
  enhancementMetadataPath,
  manifestMetadataPath,
} from './lib/metadata-files.ts';
import { parseJsonFile, readJsonFile } from './lib/read-json-file.ts';
import {
  readPackageRules,
  ruleClaimRoots,
  sortPackageClaims,
  type PackageRuleClaim,
  type RuleClaim,
} from './lib/rule-claims.ts';
import type { SettableVariable } from './lib/settable-variables.ts';
import { readTokenNamespaces } from './token-namespaces.ts';

let cachedSchema: { text: string; validate: ValidateFunction } | undefined;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** A single entry in `components.json#components`. */
export type ManifestComponent = {
  /** PascalCase name for use in prose and documentation. Equals `exportName`. */
  name: string;
  /** Kebab-case canonical identifier, matching the component directory name. */
  id: string;
  /**
   * Import specifier consumers use. E.g. `"@lostgradient/cinder"`.
   */
  import: string;
  /** PascalCase named export the component ships under. */
  exportName: string;
  /** Category identifier from the closed set in `manifest.meta.ts`. */
  category: CategoryId;
  /** Status identifier from the closed set in `manifest.meta.ts`. */
  status: StatusLevel;
  /** One-sentence description of what this component is for. */
  purpose: string;
  /** Free-form classification tags. */
  tags: string[];
  /** When to prefer this component over similar alternatives. */
  useWhen: string[];
  /** When NOT to use this component, each with an optional alternative component id. */
  avoidWhen: AvoidWhenEntry[];
  /** Kebab-case ids of related components. */
  related: string[];
  /** Accessibility metadata, present only when a11y tags were authored. */
  a11y?: A11yMetadata;
  /** Which Loupe rules the component satisfies, and how. Present only when it makes a claim. */
  rules?: RuleClaim[];
  /**
   * The CSS variables a page is meant to set on the component, each with what it does, from its
   * `settableVariables` metadata. Present only when it lists any; `variables` stays the artifact
   * of what its stylesheet declares.
   */
  settableVariables?: SettableVariable[];
  /**
   * True when the component directory contains a `{id}.constraints.json` file.
   * The constraints sidecar is read by local component tooling.
   */
  hasConstraints: boolean;
  /**
   * True when the component has a committed examples sidecar. The sidecar is
   * read by local component tooling.
   */
  hasExamples: boolean;
  /**
   * The component's source directory relative to the repository root, with forward slashes. It
   * names the directory the component lives in, whether core or a family dependency owns it, so a
   * source link never derives it from a package layout.
   */
  sourceDirectory: string;
  /** Package-relative paths for local machine-readable artifacts. */
  artifacts: {
    schema: string;
    variables: string;
    examples?: string;
    constraints?: string;
    enhancement?: string;
  };
};

/** The full shape of `components.json`. */
export type Manifest = {
  $schema: string;
  manifestVersion: 1;
  package: {
    name: string;
    framework: 'svelte';
    frameworkVersionRange: string;
    classPrefix: string;
    cssVarPrefix: string;
    tokenNamespaces: string[];
    stylesEntry: string;
    schemaDialect: string;
  };
  categories: Record<CategoryId, { label: string; description: string }>;
  statusLevels: Record<StatusLevel, string>;
  overlapFamilies: Record<string, readonly string[]>;
  /**
   * Loupe rules the package satisfies where no component owns the answer (a date formatter, a
   * token contrast guarantee), from the `rules.meta.json` of the package and, for core, of the
   * workspaces it vendors. Absent when there are none, so a consumer that ignores rules sees the
   * manifest it always did.
   */
  rules?: PackageRuleClaim[];
  components: ManifestComponent[];
};

// ---------------------------------------------------------------------------
// Filesystem roots (resolved relative to this script)
// ---------------------------------------------------------------------------

const PACKAGE_ROOT = join(import.meta.dir, '../../../components/core');
const REPOSITORY_ROOT = join(PACKAGE_ROOT, '..', '..');
const COMPONENTS_ROOT = join(PACKAGE_ROOT, 'src', 'components');

/** Every package's manifest validates against the manifest schema the tooling owns. */
const SCHEMA_PATH = join(import.meta.dir, '..', 'src', 'schemas', 'manifest.schema.json');

/** Where the `metadata` task writes a package's `components.json`. */
export function manifestPathOf(pkg: ComponentPackage): string {
  return manifestMetadataPath(pkg.root);
}

/**
 * The `$schema` a package's manifest names, relative to the manifest in `.metadata/`: the
 * package's own copy of the manifest schema, or Cinder's.
 */
function manifestSchemaReference(pkg: ComponentPackage): string {
  const from = dirname(manifestPathOf(pkg));
  for (const candidate of [
    join(pkg.root, 'src', 'schemas', 'manifest.schema.json'),
    join(pkg.root, 'src', 'lib', 'schemas', 'manifest.schema.json'),
    SCHEMA_PATH,
  ]) {
    if (existsSync(candidate)) return relative(from, candidate).split('\\').join('/');
  }
  return relative(from, SCHEMA_PATH);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Convert a kebab-case component id to PascalCase.
 * "button-group" → "ButtonGroup"
 */
function kebabToPascal(id: string): string {
  return id
    .split('-')
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join('');
}

/**
 * Check whether the committed examples artifact exists on disk for a
 * component. We base the manifest flag on the artifact's presence so the
 * manifest cannot advertise an artifact that is absent from the package.
 */
function hasExamplesArtifact(directory: string, id: string): boolean {
  return existsSync(join(directory, `${id}.examples.json`));
}

/**
 * Check whether the generated constraints artifact exists on disk. We base
 * the manifest flag on the artifact, not the source sidecar, for the same
 * reason as `hasExamplesArtifact`.
 */
function hasConstraintsArtifact(directory: string, id: string): boolean {
  return existsSync(join(directory, `${id}.constraints.json`));
}

/**
 * Package-relative paths of a component's machine-readable files, all in the package's own
 * `.metadata/<id>/`: the derived schema and variables, and copies of the authored examples,
 * constraints and enhancement module. Cinder's manifest names a family's component by a path in
 * Cinder's own `.metadata/`, never into the family workspace.
 */
function artifactPath(
  id: string,
  suffix: 'schema' | 'variables' | 'examples' | 'constraints' | 'enhancement',
  pkg: ComponentPackage = componentPackage(),
): string {
  return packageRelative(
    pkg,
    suffix === 'enhancement'
      ? enhancementMetadataPath(pkg.root, id)
      : componentMetadataPath(pkg.root, id, suffix),
  );
}

/** Return the manifest subpath when this component owns a runtime enhancement. */
export function enhancementArtifactPath(
  id: string,
  componentsRoot: string = COMPONENTS_ROOT,
): string | undefined {
  const enhancement = discoverComponentEnhancements([{ name: id }], componentsRoot)[0];
  // Only Cinder ships enhancements, and its manifest names the copy in its own `.metadata/`.
  return enhancement === undefined ? undefined : `.metadata/${id}/${id}-enhancement.ts`;
}

// ---------------------------------------------------------------------------
// Core builder
// ---------------------------------------------------------------------------

/**
 * Build the manifest from all discovered component metadata.
 *
 * Throws when:
 * - any component's `<name>.meta.json` is missing or invalid (a partial manifest is never
 *   emitted — callers must fix the metadata first).
 * - The produced manifest fails validation against `manifest.schema.json`.
 */
/**
 * Format an extraction-errors list into the human-readable message that
 * `buildManifest()` throws when annotations are incomplete.
 *
 * Exported separately from `buildManifest()` so tests can exercise the
 * "fail loudly" path without mocking the extractor — mocking entire modules
 * with `mock.module()` leaks across files in a single `bun test` run and
 * breaks unrelated suites.
 */
export function formatExtractionErrorMessage(
  errors: ReadonlyArray<{ componentId: string; reason: string }>,
): string {
  const shown = errors.slice(0, 10);
  const lines = shown.map((e) => `  [${e.componentId}] ${e.reason}`);
  const tail =
    errors.length > 10
      ? `  … and ${errors.length - 10} more errors (${errors.length} total)`
      : `  (${errors.length} error${errors.length === 1 ? '' : 's'} total)`;
  return `Cannot build manifest — ${errors.length} component${errors.length === 1 ? '' : 's'} have extraction errors:\n${lines.join('\n')}\n${tail}\n\nFix every component's <name>.meta.json before generating the manifest.`;
}

/** One dangling `avoidWhen.alternative`: the owning component and the bad id. */
export type DanglingAlternative = { componentId: string; alternative: string };

/**
 * Find every `avoidWhen.alternative` that does not resolve to a real component
 * id in the set. The page renders an alternative as a `/c/<id>` link, so a
 * dangling id would ship a dead link — the generator fails on any hit.
 *
 * Exported (like {@link formatExtractionErrorMessage}) so the referential-
 * integrity check is unit-testable without reading the filesystem.
 */
export function findDanglingAlternatives(
  components: ReadonlyArray<Pick<ManifestComponent, 'id' | 'avoidWhen'>>,
  knownIds: Iterable<string> = [],
): DanglingAlternative[] {
  const componentIds = new Set([...components.map((entry) => entry.id), ...knownIds]);
  const dangling: DanglingAlternative[] = [];
  for (const entry of components) {
    for (const guidance of entry.avoidWhen) {
      if (guidance.alternative !== undefined && !componentIds.has(guidance.alternative)) {
        dangling.push({ componentId: entry.id, alternative: guidance.alternative });
      }
    }
  }
  return dangling;
}

/**
 * Every Cinder component id when `packageRoot` is a Cinder family (a workspace core depends on,
 * `familyPackageRoots`), so the family's guidance can name a component in core or another family;
 * nothing for core, which lists them all itself, or for any other package.
 */
function cinderComponentIds(packageRoot: string, repositoryRoot: string): string[] {
  const coreRoot = join(dirname(packageRoot), 'core');
  if (!existsSync(join(coreRoot, 'package.json'))) return [];
  const root = realpathSync(packageRoot);
  if (root === realpathSync(coreRoot) || !familyPackageRoots(coreRoot, root).includes(root))
    return [];
  return resolvePackageComponents(coreRoot, repositoryRoot, { includeFamilies: true }).map(
    (component) => component.id,
  );
}

/** Format the dangling-alternative failure message thrown by `buildManifest`. */
export function formatDanglingAlternativeMessage(dangling: DanglingAlternative[]): string {
  const lines = dangling.map(
    (d) => `  [${d.componentId}] avoidWhen alternative '${d.alternative}'`,
  );
  return `Cannot build manifest — ${dangling.length} @avoidWhen alternative(s) do not match any component id:\n${lines.join('\n')}\n\nUse the kebab-case id of an existing component, or drop the ' | <id>' suffix.`;
}

/** Where the manifest looks for components, and how it finds the repository. */
export type BuildManifestOptions = {
  /** The repository root `sourceDirectory` is relative to. Defaults to this repository. */
  repositoryRoot?: string;
  /** Metadata directory being assembled, when it has not yet replaced the live directory. */
  metadataDirectory?: string;
  /** Assemble core from completed family manifests during metadata generation. */
  joinFamilyManifests?: boolean;
  stagedFamilies?: ReadonlyMap<string, string>;
  /**
   * List the components of the package's family dependencies beside its own. Defaults to true for
   * core and false for every other package, whose dependencies on core are not its components.
   */
  includeFamilies?: boolean;
};

/** Join family entries against their declarations before applying core-owned paths. */
export function joinManifestComponents(
  families: readonly { ids: readonly string[]; components: readonly ManifestComponent[] }[],
): ManifestComponent[] {
  const entries = new Map<string, ManifestComponent>();
  const allDeclared = new Set<string>();
  for (const family of families) {
    const declared = new Set(family.ids);
    for (const id of family.ids) {
      if (allDeclared.has(id)) throw new Error(`Duplicate manifest component: ${id}`);
      allDeclared.add(id);
    }
    for (const component of family.components) {
      if (!declared.has(component.id))
        throw new Error(`Undeclared manifest component: ${component.id}`);
      if (entries.has(component.id))
        throw new Error(`Duplicate manifest component: ${component.id}`);
      entries.set(component.id, component);
    }
    for (const id of family.ids) {
      if (!family.components.some((component) => component.id === id))
        throw new Error(`Missing manifest component: ${id}`);
    }
  }
  return [...entries.values()].toSorted((left, right) => left.id.localeCompare(right.id));
}

async function joinFamilyManifestComponents(
  pkg: ComponentPackage,
  located: ResolvedComponent[],
  metadataDirectory: string | undefined,
  stagedFamilies: ReadonlyMap<string, string>,
): Promise<ManifestComponent[]> {
  if (!pkg.isCinder) throw new Error('Family manifest assembly requires Cinder core');
  const roots = familyPackageRoots(pkg.root);
  if (located.some((component) => !roots.includes(component.packageRoot)))
    throw new Error('Core components cannot be assembled from family manifests');
  const families = await Promise.all(
    roots.map(async (root) => {
      const manifest = await readJsonFile<Manifest>(
        stagedFamilies.has(root)
          ? join(stagedFamilies.get(root)!, 'components.json')
          : manifestMetadataPath(root),
      );
      return {
        ids: located.filter((component) => component.packageRoot === root).map(({ id }) => id),
        components: manifest.components,
      };
    }),
  );
  const locations = new Map(located.map((component) => [component.id, component]));
  return joinManifestComponents(families).map((component) => {
    const location = locations.get(component.id)!;
    const hasExamples = existsSync(
      metadataDirectory === undefined
        ? componentMetadataPath(pkg.root, component.id, 'examples')
        : join(metadataDirectory, component.id, 'examples.json'),
    );
    const enhancement = enhancementArtifactPath(component.id, dirname(location.directory));
    const artifacts: ManifestComponent['artifacts'] = {
      schema: component.artifacts.schema,
      variables: component.artifacts.variables,
      ...(hasExamples ? { examples: artifactPath(component.id, 'examples', pkg) } : {}),
      ...(component.artifacts.constraints === undefined
        ? {}
        : { constraints: component.artifacts.constraints }),
      ...(enhancement === undefined ? {} : { enhancement }),
    };
    return { ...component, hasExamples, artifacts };
  });
}

export async function buildManifest(
  packageRoot: string = PACKAGE_ROOT,
  options: BuildManifestOptions = {},
): Promise<Manifest> {
  const pkg = componentPackage(packageRoot);
  // 1. Enumerate the components, each exactly once, wherever they live.
  const located = resolvePackageComponents(pkg.root, options.repositoryRoot ?? REPOSITORY_ROOT, {
    includeFamilies: options.includeFamilies ?? pkg.isCinder,
  });
  const locationById = new Map<string, ResolvedComponent>(
    located.map((component) => [component.id, component]),
  );

  // 2. Read every component's `<name>.meta.json` from the package that owns it, in id order.
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT;
  const results = options.joinFamilyManifests
    ? []
    : await Promise.all(
        [...new Set(located.map((component) => component.packageRoot))].map((root) =>
          extractAllComponentMetadata(root, repositoryRoot),
        ),
      );
  const errors = results.flatMap((result) => result.errors);
  if (errors.length > 0) {
    throw new Error(formatExtractionErrorMessage(errors));
  }
  const metadata = results
    .flatMap((result) => result.metadata)
    .toSorted((left, right) => left.id.localeCompare(right.id));

  // The internal library uses the same framework version as the root catalog.
  const rootPackage = await readJsonFile<{ catalog: { svelte: string } }>(
    join(PACKAGE_ROOT, '..', '..', 'package.json'),
  );
  const frameworkVersionRange = rootPackage.catalog.svelte;

  // 3. Build per-component entries in parallel.
  const componentEntries = options.joinFamilyManifests
    ? await joinFamilyManifestComponents(
        pkg,
        located,
        options.metadataDirectory,
        options.stagedFamilies ?? new Map(),
      )
    : await Promise.all(
        metadata.map(async (meta: ComponentMetadata): Promise<ManifestComponent> => {
          const exportName = kebabToPascal(meta.id);
          const location = locationById.get(meta.id)!;
          const hasExamplesFlag = pkg.isCinder
            ? existsSync(
                options.metadataDirectory === undefined
                  ? componentMetadataPath(pkg.root, meta.id, 'examples')
                  : join(options.metadataDirectory, meta.id, 'examples.json'),
              )
            : hasExamplesArtifact(location.directory, meta.id);
          const hasConstraintsFlag = hasConstraintsArtifact(location.directory, meta.id);

          const artifacts: ManifestComponent['artifacts'] = {
            schema: artifactPath(meta.id, 'schema', pkg),
            variables: artifactPath(meta.id, 'variables', pkg),
          };

          if (hasExamplesFlag) {
            artifacts.examples = artifactPath(meta.id, 'examples', pkg);
          }
          if (hasConstraintsFlag) {
            artifacts.constraints = artifactPath(meta.id, 'constraints', pkg);
          }
          const enhancementArtifact =
            pkg.isCinder &&
            discoverComponentEnhancements([{ name: meta.id }], dirname(location.directory))[0]
              ? artifactPath(meta.id, 'enhancement', pkg)
              : undefined;
          if (enhancementArtifact !== undefined) {
            artifacts.enhancement = enhancementArtifact;
          }

          return {
            name: exportName,
            id: meta.id,
            import: pkg.publicImport,
            exportName,
            category: meta.category,
            status: meta.status,
            purpose: meta.purpose,
            tags: meta.tags,
            useWhen: meta.useWhen,
            avoidWhen: meta.avoidWhen,
            related: meta.related,
            hasConstraints: hasConstraintsFlag,
            hasExamples: hasExamplesFlag,
            sourceDirectory: location.sourceDirectory,
            artifacts,
            ...(meta.a11y !== undefined ? { a11y: meta.a11y } : {}),
            ...(meta.rules !== undefined ? { rules: meta.rules } : {}),
            ...(meta.settableVariables !== undefined
              ? { settableVariables: meta.settableVariables }
              : {}),
          };
        }),
      );

  // 4. The metadata is already sorted alphabetically (matching
  //    discoverComponents). No re-sorting needed here.

  // 4a. Cross-check every `avoidWhen.alternative` resolves to a real component
  //     id. The page renders the alternative as a `/c/<id>` link, so a dangling
  //     id would ship a dead link — fail generation instead.
  //     A Cinder family's guidance may point at any Cinder component, wherever it lives.
  let danglingAlternatives = findDanglingAlternatives(componentEntries);
  if (danglingAlternatives.length > 0) {
    danglingAlternatives = findDanglingAlternatives(
      componentEntries,
      cinderComponentIds(pkg.root, options.repositoryRoot ?? REPOSITORY_ROOT),
    );
  }
  if (danglingAlternatives.length > 0) {
    throw new Error(formatDanglingAlternativeMessage(danglingAlternatives));
  }

  // 4b. The claims that belong to no component: the package's own `rules.meta.json`, and for core
  //     those of the workspaces it vendors. A claim that does not read fails the build.
  const packageRules = sortPackageClaims(
    ruleClaimRoots(pkg.root, pkg.isCinder).flatMap((root) => {
      const read = readPackageRules(root, repositoryRoot);
      if (!read.ok) {
        throw new Error(
          `Cannot build manifest — ${relative(repositoryRoot, read.file)} is invalid: ${read.reason}`,
        );
      }
      return read.claims;
    }),
  );

  // 5. Assemble the manifest.
  const manifest: Manifest = {
    $schema: manifestSchemaReference(pkg),
    manifestVersion: 1,
    package: {
      name: pkg.name,
      framework: 'svelte',
      frameworkVersionRange,
      classPrefix: 'cinder-',
      cssVarPrefix: '--cinder-',
      // Derived from the generated registry rather than hand-listed: this array
      // ships in components.json, and the hand-written version advertised
      // `color` -- a namespace CIN-33 deleted -- alongside names that had
      // drifted from the corpus.
      tokenNamespaces: readTokenNamespaces(),
      stylesEntry: '@lostgradient/cinder',
      schemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    },
    categories,
    statusLevels,
    // The overlap families name Cinder's own components.
    overlapFamilies: pkg.isCinder ? overlapFamilies : {},
    ...(packageRules.length > 0 ? { rules: packageRules } : {}),
    components: componentEntries,
  };

  // 6. Validate the manifest against manifest.schema.json before returning.
  const schemaText = await Bun.file(SCHEMA_PATH).text();
  if (cachedSchema?.text !== schemaText) {
    const schema = parseJsonFile<object>(schemaText);
    cachedSchema = { text: schemaText, validate: new Ajv({ strict: false }).compile(schema) };
  }
  const validate = cachedSchema.validate;
  const valid = validate(manifest);

  if (!valid) {
    const validationErrors = (validate.errors ?? [])
      .map((e) => `  ${e.instancePath || '(root)'}: ${e.message ?? 'unknown error'}`)
      .join('\n');
    throw new Error(`Generated manifest failed schema validation:\n${validationErrors}`);
  }

  return manifest;
}

/**
 * The `components.json` of a package (cinder by default), as the `metadata` task writes it into
 * `.metadata/`: plain `JSON.stringify` output, with no Prettier pass, since nothing commits it.
 */
export async function renderManifest(
  packageRoot: string = PACKAGE_ROOT,
  options: BuildManifestOptions = {},
): Promise<string> {
  const manifest = await buildManifest(packageRoot, options);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Build the manifest and write it to the package's `.metadata/components.json`.
 * Throws if extraction errors exist (never writes a partial manifest).
 */
export async function writeManifest(packageRoot: string = PACKAGE_ROOT): Promise<void> {
  const content = await renderManifest(packageRoot);
  await Bun.write(manifestPathOf(componentPackage(packageRoot)), content);
}

if (import.meta.main) {
  try {
    await writeManifest();
    process.stdout.write('manifest:generate — wrote .metadata/components.json\n');
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`manifest:generate — failed:\n${message}\n`);
    process.exit(1);
  }
}
