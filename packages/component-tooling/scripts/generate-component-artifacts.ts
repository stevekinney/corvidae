/**
 * The derived metadata of a component package (cinder, chat, editor or terminal).
 *
 * ```sh
 * bun scripts/generate-component-artifacts.ts                 # the `metadata` task: write .metadata/
 * bun scripts/generate-component-artifacts.ts --check         # in lint: check what is committed
 * bun scripts/generate-component-artifacts.ts --fix           # rewrite the committed generated regions
 * bun ../core/scripts/generate-component-artifacts.ts --package-root .   # another package
 * ```
 *
 * The default mode is each package's `metadata` Turborepo task. It writes only the ignored
 * `.metadata/` directory (see `lib/metadata-files.ts`): each component's schema and variables, a
 * examples and authored constraints, the package's `components.json` and
 * `token-readers.json`, and Cinder's A2UI catalog and guidance, as
 * plain JSON with no Prettier pass. It never writes a committed file, so its outputs cannot
 * invalidate its own cache.
 *
 * `--check` runs in each package's `lint`, which depends on `metadata`: every README's generated
 * regions match `.metadata/`, every component has its README and accessibility review, the
 * authored constraints and examples are valid, and, in cinder, the root registries are current
 * and Bureau's copy of the A2UI catalog matches byte for byte.
 *
 * `--fix` rewrites the README regions, private-package example code and, in Cinder, the root registries.
 * It generates in memory, so it needs no `metadata` run first.
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import type { ComponentMetadataResult } from './generate-component-metadata-parallel.ts';
import { componentPackage, type ComponentPackage } from './lib/component-package.ts';
import { MetadataRollbackError } from './lib/metadata-files.ts';
import {
  componentProducerInputs,
  createProducerSnapshot,
  metadataOutputs,
  producerReceiptPath,
  repositoryRoot,
  tokenProducerInputs,
  tokenProducerOutputs,
} from './lib/producer-inputs.ts';
import {
  captureProducerFiles,
  captureStagedProducerFiles,
  producerReceiptFresh,
  writeCollectionProof,
} from './lib/producer-receipt.ts';

type CheckStage = { issues: string[] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runStage(name: string, stage: () => Promise<string[]>): Promise<CheckStage> {
  try {
    return { issues: await stage() };
  } catch (error) {
    process.stderr.write(`components:check — ${name} stage failed: ${errorMessage(error)}\n`);
    return { issues: [`${name}: stage threw — see error above`] };
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** The `metadata` task: regenerate the package's `.metadata/` from scratch. */
/**
 * Writes `.metadata/` for `pkg`. With `withFamilies` (Cinder only, `--families`), each Cinder
 * family's `.metadata/` is written first in the same run, from one worker pass over every
 * component, the way each family's own `metadata` task writes it: a fresh checkout's recovery
 * (`ensure-cinder-generated.ts`) then starts one process rather than one per family. Turborepo
 * runs each family's task itself (core's `metadata` depends on `^metadata`), so it never passes it.
 */
export function staleFamilyRoots(root: string, families: string[]): string[] {
  const snapshot = createProducerSnapshot();
  return families.filter(
    (family) =>
      !producerReceiptFresh(
        root,
        producerReceiptPath(family),
        componentProducerInputs(root, family, false, undefined, snapshot),
        metadataOutputs(family, snapshot),
        snapshot,
      ),
  );
}

async function runMetadataMode(
  pkg: ComponentPackage,
  withFamilies = false,
  staleOnly = false,
): Promise<void> {
  const { declaredComponentDirectories } = await import('./lib/component-meta.ts');
  const { generateComponentMetadataInWorkers } =
    await import('./generate-component-metadata-parallel.ts');
  const { familyPackageRoots } = await import('./lib/component-families.ts');
  const familyRoots = withFamilies && pkg.isCinder ? familyPackageRoots(pkg.root) : [];
  const packages =
    withFamilies && pkg.isCinder
      ? [
          ...(staleOnly
            ? staleFamilyRoots(repositoryRoot(pkg.root), familyRoots)
            : familyRoots
          ).map((root) => componentPackage(root)),
          pkg,
        ]
      : [pkg];
  const discovered = packages.map((entry) => declaredComponentDirectories(entry.root));
  const root = repositoryRoot(pkg.root);
  const initialSnapshot = createProducerSnapshot();
  const rebuiltFamilies = packages.filter(
    (entry) => !entry.isCinder && entry.publicImport === '@lostgradient/cinder',
  );
  const inputPaths = (entry: ComponentPackage, snapshot = createProducerSnapshot()) =>
    componentProducerInputs(root, entry.root, entry.isCinder, undefined, snapshot).filter(
      (path) =>
        !entry.isCinder ||
        !rebuiltFamilies.some((family) =>
          path.startsWith(`${join(family.root, '.metadata')}${sep}`),
        ),
    );
  const initialInputs = new Map(
    packages
      .filter((entry) => entry.isCinder || entry.publicImport === '@lostgradient/cinder')
      .map((entry) => [
        entry.root,
        captureProducerFiles(root, inputPaths(entry, initialSnapshot), initialSnapshot),
      ]),
  );
  // Core is the aggregator and holds no component: its `.metadata/` is its families' copied in.
  for (const [index, entry] of packages.entries()) {
    if (!entry.isCinder && discovered[index]!.length === 0)
      throw new Error(`${entry.name} has no component directories`);
  }
  // Each worker owns its ts-morph globals; it handles its partition sequentially. Do not remove
  // the old output until both workers have succeeded and their complete result set is verified.
  const results =
    discovered.flat().length === 0
      ? []
      : await generateComponentMetadataInWorkers(discovered.flat());
  let offset = 0;
  const completed: Array<{
    entry: ComponentPackage;
    stage: string;
    stagedMetadata: string;
    liveMetadata: string;
    outputs: ReturnType<typeof captureProducerFiles>;
  }> = [];
  const stagedFamilies = new Map<string, string>();
  let retainStages = false;
  try {
    for (const [index, entry] of packages.entries()) {
      const components = discovered[index]!;
      const cache = join(entry.root, '.cache');
      mkdirSync(cache, { recursive: true });
      const stage = mkdtempSync(join(cache, 'metadata-stage-'));
      const stagedMetadata = join(stage, '.metadata');
      const liveMetadata = join(entry.root, '.metadata');
      completed.push({ entry, stage, stagedMetadata, liveMetadata, outputs: [] });
      await writePackageMetadata(
        entry,
        components,
        results.slice(offset, offset + components.length),
        stagedMetadata,
        stagedFamilies,
      );
      const { reuseUnchangedMetadata } = await import('./lib/metadata-files.ts');
      reuseUnchangedMetadata(stagedMetadata, liveMetadata);
      completed.at(-1)!.outputs = captureStagedProducerFiles(
        root,
        stagedMetadata,
        liveMetadata,
        metadataOutputs(stage),
      );
      if (!entry.isCinder && entry.publicImport === '@lostgradient/cinder')
        stagedFamilies.set(entry.root, stagedMetadata);
      offset += components.length;
    }
    // Snapshot the completed batch once. Shared sources are read once per snapshot, not once per family.
    const outputSnapshot = createProducerSnapshot();
    const candidates = completed.map(({ entry, outputs, stage, stagedMetadata, liveMetadata }) => {
      const initial = initialInputs.get(entry.root);
      if (initial === undefined)
        return { entry, outputs, stage, stagedMetadata, liveMetadata, inputs: undefined };
      const inputs = captureProducerFiles(root, inputPaths(entry, outputSnapshot), outputSnapshot);
      if (JSON.stringify(inputs) !== JSON.stringify(initial))
        throw new Error('Producer inputs changed during generation');
      return { entry, inputs, outputs, stage, stagedMetadata, liveMetadata };
    });
    const { publishStagedMetadata } = await import('./lib/metadata-files.ts');
    publishStagedMetadata(
      candidates.map(({ entry, inputs, outputs, stage, stagedMetadata, liveMetadata }) => ({
        stage,
        stagedMetadata,
        liveMetadata,
        outputs,
        ...(inputs === undefined
          ? {}
          : {
              receiptPath: producerReceiptPath(entry.root),
              inputs: entry.isCinder
                ? [
                    ...inputs,
                    ...candidates
                      .filter((candidate) => stagedFamilies.has(candidate.entry.root))
                      .flatMap((candidate) => candidate.outputs),
                  ].toSorted((a, b) => a.path.localeCompare(b.path))
                : inputs,
            }),
      })),
      () => {
        const finalSnapshot = createProducerSnapshot();
        for (const { entry, inputs } of candidates) {
          if (inputs === undefined) continue;
          const final = captureProducerFiles(root, inputPaths(entry, finalSnapshot), finalSnapshot);
          if (JSON.stringify(final) !== JSON.stringify(inputs))
            throw new Error('Producer inputs changed during generation');
        }
      },
    );
    if (pkg.isCinder) {
      try {
        const families = familyPackageRoots(pkg.root);
        const tokens = join(root, 'components/tokens');
        const snapshot = createProducerSnapshot();
        const tokenInputs = tokenProducerInputs(root, tokens, snapshot);
        const tokenOutputs = tokenProducerOutputs(tokens);
        const coreInputs = componentProducerInputs(root, pkg.root, true, tokens, snapshot);
        const coreOutputs = metadataOutputs(pkg.root, snapshot);
        const familyEvidence = families.map((family) => ({
          family,
          inputs: componentProducerInputs(root, family, false, tokens, snapshot),
          outputs: metadataOutputs(family, snapshot),
        }));
        const receipts = [
          producerReceiptPath(tokens),
          producerReceiptPath(pkg.root),
          ...families.map(producerReceiptPath),
        ];
        const initialReceipts = receipts.every(existsSync)
          ? captureProducerFiles(root, receipts, snapshot)
          : undefined;
        if (
          initialReceipts !== undefined &&
          producerReceiptFresh(
            root,
            producerReceiptPath(tokens),
            tokenInputs,
            tokenOutputs,
            snapshot,
          ) &&
          producerReceiptFresh(
            root,
            producerReceiptPath(pkg.root),
            coreInputs,
            coreOutputs,
            snapshot,
          ) &&
          familyEvidence.every(({ family, inputs, outputs }) =>
            producerReceiptFresh(root, producerReceiptPath(family), inputs, outputs, snapshot),
          )
        ) {
          const paths = new Set([
            ...tokenInputs,
            ...tokenOutputs,
            producerReceiptPath(tokens),
            ...coreInputs,
            ...coreOutputs,
            ...familyEvidence.flatMap(({ family, inputs, outputs }) => [
              ...inputs,
              ...outputs,
              producerReceiptPath(family),
            ]),
          ]);
          for (const path of [
            join(root, 'turbo.json'),
            join(pkg.root, 'scripts/ensure-cinder-generated.ts'),
          ]) {
            snapshot.optionalPaths.set(path, existsSync(path));
            if (existsSync(path)) paths.add(path);
          }
          if (
            JSON.stringify(captureProducerFiles(root, receipts)) !== JSON.stringify(initialReceipts)
          )
            throw new Error('Producer receipts changed during proof generation');
          writeCollectionProof(root, producerReceiptPath(pkg.root), [...paths], snapshot);
        }
      } catch {
        // The ordinary receipts remain authoritative when the optional proof cannot be built.
      }
    }
  } catch (error) {
    retainStages = error instanceof MetadataRollbackError;
    throw error;
  } finally {
    if (!retainStages) {
      for (const { stage } of completed) rmSync(stage, { recursive: true, force: true });
    }
  }
}

/** Writes one package's `.metadata/` from its components' generated results. */
async function writePackageMetadata(
  pkg: ComponentPackage,
  components: readonly { directory: string; name: string }[],
  results: readonly ComponentMetadataResult[],
  targetDirectory: string,
  stagedFamilies: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  const { componentMetadataPath, enhancementMetadataPath, metadataRoot, relocatedJsonDocument } =
    await import('./lib/metadata-files.ts');
  const staged = (live: string) => join(targetDirectory, relative(metadataRoot(pkg.root), live));
  mkdirSync(targetDirectory, { recursive: true });
  for (const [index, { directory, name }] of components.entries()) {
    const result = results[index]!;
    writeJson(staged(componentMetadataPath(pkg.root, name, 'schema')), result.schema);
    writeJson(staged(componentMetadataPath(pkg.root, name, 'variables')), result.variables);
    for (const kind of ['examples', 'constraints'] as const) {
      const authored = join(directory, `${name}.${kind}.json`);
      if (!existsSync(authored)) continue;
      const target = componentMetadataPath(pkg.root, name, kind);
      mkdirSync(dirname(staged(target)), { recursive: true });
      // The authored `$schema` is relative to the component directory; the copy re-points it.
      writeFileSync(
        staged(target),
        relocatedJsonDocument(readFileSync(authored, 'utf8'), authored, target),
      );
    }
  }
  if (!pkg.isCinder) {
    writeJson(
      join(targetDirectory, 'component-facts.json'),
      Object.fromEntries(
        results
          .filter((result) => result.facts !== null)
          .map((result) => [result.name, result.facts]),
      ),
    );
  }
  if (pkg.isCinder) {
    await copyFamilyMetadata(pkg.root, targetDirectory, stagedFamilies);
    const { declaredComponents } = await import('./lib/component-meta.ts');
    const { familyPackageRoots } = await import('./lib/component-families.ts');
    const { readExecutableExamples } = await import('./lib/component-example-code.ts');
    for (const component of familyPackageRoots(pkg.root).flatMap(declaredComponents)) {
      const target = componentMetadataPath(pkg.root, component.id, 'examples');
      const schema = '../../../../packages/component-tooling/src/schemas/examples.schema.json';
      const examples = readExecutableExamples(
        component.directory,
        component.id,
        pkg.publicImport,
        schema,
      );
      if (examples !== undefined) writeJson(staged(target), examples);
    }
  }
  for (const { directory, name } of components) {
    // A runtime enhancement module is copied beside the component's data, so the manifest names it
    // inside this package's `.metadata/` and never in a family workspace's `src`.
    const enhancement = join(directory, `${name}-enhancement.ts`);
    if (!existsSync(enhancement)) continue;
    const target = enhancementMetadataPath(pkg.root, name);
    mkdirSync(dirname(staged(target)), { recursive: true });
    copyFileSync(enhancement, staged(target));
  }
  const { renderManifest } = await import('./generate-manifest.ts');
  writeFileSync(
    join(targetDirectory, 'components.json'),
    await renderManifest(pkg.root, {
      metadataDirectory: targetDirectory,
      joinFamilyManifests: pkg.isCinder,
      stagedFamilies,
    }),
  );
  const { buildCinderTokenReaders, buildTokenReaders } = await import('./lib/token-readers.ts');
  const { tokenReadersMetadataPath } = await import('./lib/metadata-files.ts');
  // Cinder answers for every component, wherever it lives.
  writeJson(
    staged(tokenReadersMetadataPath(pkg.root)),
    pkg.isCinder
      ? await buildCinderTokenReaders(pkg.root, stagedFamilies)
      : await buildTokenReaders(pkg.root),
  );
  if (pkg.isCinder) {
    const { writeA2uiCatalogMetadata } = await import('./generate-a2ui-catalog.ts');
    await writeA2uiCatalogMetadata(targetDirectory);
    const { writeGuidanceMetadata } = await import('./generate-guidance.ts');
    await writeGuidanceMetadata(pkg.root, join(targetDirectory, 'guidance.json'));
    const { writeDecisionsMetadata } = await import('./generate-decisions.ts');
    await writeDecisionsMetadata(pkg.root, join(targetDirectory, 'decisions.json'));
  }
  process.stdout.write(`metadata — ${pkg.name}: ${components.length} component(s)\n`);
}

/**
 * Cinder publishes every component's metadata under its own `.metadata/<id>/`, wherever the
 * component lives, so the core's `metadata` task (which runs after each family's, `^metadata`)
 * copies each family's per-component directories in. A family whose metadata is missing stops it.
 */
async function copyFamilyMetadata(
  coreRoot: string,
  target: string,
  stagedFamilies: ReadonlyMap<string, string>,
): Promise<void> {
  const { familyPackageRoots } = await import('./lib/component-families.ts');
  const { metadataRoot } = await import('./lib/metadata-files.ts');
  for (const root of familyPackageRoots(coreRoot)) {
    const source = stagedFamilies.get(root) ?? metadataRoot(root);
    if (!existsSync(join(source, 'components.json'))) {
      throw new Error(`${root} has no .metadata; run its metadata task before core's.`);
    }
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (existsSync(join(target, entry.name))) {
        throw new Error(`.metadata/${entry.name} comes from both core and ${root}.`);
      }
      cpSync(join(source, entry.name), join(target, entry.name), { recursive: true });
    }
  }
}

/** The commands that make what `--check` compares current again. */
function fixCommand(pkg: ComponentPackage): string {
  const script = pkg.isCinder
    ? 'bun ../../packages/component-tooling/scripts/generate-component-artifacts.ts'
    : 'bun ../../packages/component-tooling/scripts/generate-component-artifacts.ts --package-root .';
  return `cd ${pkg.root.slice(pkg.root.indexOf('components/'))} && ${script} --fix`;
}

async function runCheckMode(pkg: ComponentPackage): Promise<void> {
  const stages: CheckStage[] = [];
  if (pkg.isCinder) {
    stages.push(
      await runStage('root registries', async () => {
        const { planRootRegistries } = await import('./generate-root-registries.ts');
        const { issues } = await planRootRegistries();
        return issues.map((issue) => `root registries: ${issue.file} (${issue.reason})`);
      }),
      await runStage('Bureau catalog copy', async () => {
        const { checkBureauCatalogCopy } = await import('./generate-a2ui-catalog.ts');
        const issues = await checkBureauCatalogCopy();
        return issues.map((issue) => `a2ui catalog: ${issue}`);
      }),
    );
  }
  stages.push(
    await runStage('artifacts', async () => {
      const { checkComponentArtifacts } = await import('./component-artifact-operations.ts');
      const issues = await checkComponentArtifacts(pkg.root);
      return issues.map((issue) => `${issue.component}/${issue.file} (${issue.reason})`);
    }),
    await runStage('constraints', async () => {
      const { checkComponentConstraints } = await import('./check-component-constraints.ts');
      const issues = await checkComponentConstraints(pkg.root);
      return issues.map((issue) => `constraints: ${issue.name}/${issue.file} (${issue.reason})`);
    }),
    await runStage('examples', async () => {
      const { checkCommittedExamples } = await import('./check-component-examples.ts');
      const issues = await checkCommittedExamples(pkg.root);
      return issues.map((issue) => `examples: ${issue}`);
    }),
  );
  const issues = stages.flatMap((stage) => stage.issues);
  if (issues.length === 0) {
    process.stdout.write(`components:check — ${pkg.name} OK\n`);
    return;
  }
  process.stderr.write(
    `components:check — ${pkg.name}: stale or invalid. \`${fixCommand(pkg)}\` rewrites README regions${pkg.isCinder ? ' and the root registries' : ''}:\n`,
  );
  for (const issue of issues) process.stderr.write(`  • ${issue}\n`);
  process.exitCode = 1;
}

async function runFixMode(pkg: ComponentPackage, targetName: string | undefined): Promise<void> {
  const { declaredComponentDirectories } = await import('./lib/component-meta.ts');
  const { generateArtifactsForComponent, writeReadme } =
    await import('./component-artifact-operations.ts');
  const components = declaredComponentDirectories(pkg.root);
  const filtered = targetName
    ? components.filter((component) => component.name === targetName)
    : components;
  // Core holds no component, so with no name to find its registries are all `--fix` rewrites.
  if (filtered.length === 0 && !(pkg.isCinder && targetName === undefined)) {
    process.stderr.write(
      targetName ? `No component named "${targetName}"\n` : 'No component directories found\n',
    );
    process.exitCode = 1;
    return;
  }
  const { syncExampleCode } = await import('./lib/component-example-code.ts');
  for (const component of filtered) {
    const { drifted } =
      pkg.publicImport === '@lostgradient/cinder'
        ? { drifted: [] }
        : syncExampleCode(component.directory, component.name, true);
    if (drifted.length > 0) {
      process.stdout.write(
        `rewrote ${component.name}.examples.json code for ${drifted.join(', ')}\n`,
      );
    }
    if (await writeReadme(await generateArtifactsForComponent(component))) {
      process.stdout.write(`rewrote ${component.name}/README.md\n`);
    }
  }
  if (pkg.isCinder) {
    const { planRootRegistries } = await import('./generate-root-registries.ts');
    const plan = await planRootRegistries();
    for (const file of plan.write()) process.stdout.write(`generated ${file}\n`);
  }
}

/** The `--package-root <dir>` argument, resolved against the working directory. */
function packageRootArgument(args: string[]): string | undefined {
  const index = args.indexOf('--package-root');
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined) throw new Error('--package-root needs a directory');
  return resolve(value);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const pkg = componentPackage(packageRootArgument(args));
  if (args.includes('--check')) return runCheckMode(pkg);
  if (args.includes('--fix')) {
    const names = args.filter(
      (arg, index) => !arg.startsWith('-') && args[index - 1] !== '--package-root',
    );
    return runFixMode(pkg, names[0]);
  }
  // This flag is scoped to the playground's just-completed batch. A receipt still has to
  // prove every input and output; ordinary metadata invocations always regenerate.
  if (!pkg.isCinder && pkg.publicImport === '@lostgradient/cinder') {
    const { environmentConfiguration } = await import('./environment-configuration.ts');
    if (
      environmentConfiguration().cinderPreparedHandoff === '1' &&
      staleFamilyRoots(repositoryRoot(pkg.root), [pkg.root]).length === 0
    )
      return;
  }
  return runMetadataMode(pkg, args.includes('--families'), args.includes('--stale-families'));
}

if (import.meta.main) await main();
