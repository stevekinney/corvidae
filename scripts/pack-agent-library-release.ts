import { $ } from 'bun';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { z } from 'zod';
import { catalog, catalogs } from '../package.json';
import { libraryManifests, releaseEntries } from './agent-library-release-entries.ts';
import { importCinderComponentsByPath } from './cinder-component-imports.ts';
import {
  isInternalPackage,
  openReleaseRange,
  publishedInternalDependency,
} from './release-ranges.ts';

const repository = resolve(import.meta.dir, '..');
const { values } = parseArgs({
  options: {
    package: { type: 'string' },
    version: { type: 'string' },
    'armorer-version': { type: 'string' },
    'conversationalist-version': { type: 'string' },
    'weft-version': { type: 'string' },
    'storage-version': { type: 'string' },
    'storage-postgres-version': { type: 'string' },
    'credentials-version': { type: 'string' },
    'hoard-version': { type: 'string' },
    'operative-version': { type: 'string' },
    'operative-openai-version': { type: 'string' },
    'codex-app-server-version': { type: 'string' },
    'model-connections-version': { type: 'string' },
    'backchannel-version': { type: 'string' },
    'backchannel-svelte-version': { type: 'string' },
    'cinder-version': { type: 'string' },
    'mcp-version': { type: 'string' },
    outdir: { type: 'string' },
  },
});
const versionSchema = z
  .string()
  .refine((version) => !version.includes('+') && Bun.semver.satisfies(version, version));
const library = z
  .enum([
    'api-key-settings',
    'armorer',
    'backchannel',
    'backchannel-mcp',
    'backchannel-svelte',
    'billing',
    'bungalow',
    'bureau-sdk',
    'chatgpt-sign-in',
    'codex-app-server',
    'connected-apps',
    'conversationalist',
    'credentials',
    'cryptography',
    'hoard',
    'mcp',
    'model-connections',
    'operative',
    'operative-anthropic',
    'operative-codex',
    'operative-gemini',
    'operative-openai',
    'operative-openrouter',
    'storage',
    'storage-cloudflare',
    'storage-d1',
    'storage-postgres',
    'velveteen',
    'web-push',
    'worker-host',
    'workerd-testing',
  ])
  .parse(values.package);
const version = versionSchema.parse(values.version);
// The published version each of our packages was built against; `dependencyVersion` turns it into
// the range the release names.
const publicWorkspaceVersions = new Map<string, string>();
// Storage identity is shared across published packages, so its dependents never inline it.
if (
  library === 'billing' ||
  library === 'credentials' ||
  library === 'mcp' ||
  library === 'storage-cloudflare' ||
  library === 'storage-d1' ||
  library === 'storage-postgres' ||
  library === 'worker-host'
) {
  publicWorkspaceVersions.set(
    '@lostgradient/storage',
    versionSchema.parse(values['storage-version']),
  );
}
// Bungalow hands Hoard's object operations and presigners to its callers, so one copy of Hoard's
// types is shared: Bungalow depends on the published Hoard and never inlines it.
if (library === 'bungalow') {
  publicWorkspaceVersions.set('@lostgradient/hoard', versionSchema.parse(values['hoard-version']));
}
// Backchannel, its bindings and its MCP mount form one chain, and none inlines the package beneath
// it.
if (library === 'mcp') {
  publicWorkspaceVersions.set(
    '@lostgradient/storage-postgres',
    versionSchema.parse(values['storage-postgres-version']),
  );
}
if (library === 'backchannel' || library === 'api-key-settings') {
  publicWorkspaceVersions.set(
    '@lostgradient/credentials',
    versionSchema.parse(values['credentials-version']),
  );
}
// The settings packages depend on the published Backchannel and its Svelte bindings, and name
// Cinder as an optional peer.
if (library === 'api-key-settings' || library === 'connected-apps') {
  publicWorkspaceVersions.set(
    '@lostgradient/backchannel',
    versionSchema.parse(values['backchannel-version']),
  );
  publicWorkspaceVersions.set(
    '@lostgradient/backchannel-svelte',
    versionSchema.parse(values['backchannel-svelte-version']),
  );
  publicWorkspaceVersions.set(
    '@lostgradient/cinder',
    versionSchema.parse(values['cinder-version']),
  );
}
if (
  library === 'backchannel-svelte' ||
  library === 'backchannel-mcp' ||
  library === 'bureau-sdk' ||
  library === 'worker-host'
) {
  publicWorkspaceVersions.set(
    '@lostgradient/backchannel',
    versionSchema.parse(values['backchannel-version']),
  );
}
if (library === 'backchannel-mcp') {
  publicWorkspaceVersions.set('@lostgradient/mcp', versionSchema.parse(values['mcp-version']));
}
if (
  library === 'conversationalist' ||
  library === 'operative' ||
  library === 'operative-anthropic' ||
  library === 'operative-codex' ||
  library === 'operative-gemini' ||
  library === 'operative-openai' ||
  library === 'operative-openrouter'
) {
  publicWorkspaceVersions.set('armorer', versionSchema.parse(values['armorer-version']));
}
if (library === 'operative') {
  publicWorkspaceVersions.set(
    'conversationalist',
    versionSchema.parse(values['conversationalist-version']),
  );
}
if (library === 'operative' || library === 'worker-host') {
  publicWorkspaceVersions.set('@lostgradient/weft', versionSchema.parse(values['weft-version']));
}
// The Worker host and the Codex integration take a caller's connections, so both name the published
// Model Connections instead of carrying a copy.
if (library === 'operative-codex' || library === 'worker-host') {
  publicWorkspaceVersions.set(
    '@lostgradient/model-connections',
    versionSchema.parse(values['model-connections-version']),
  );
}
if (library === 'operative-codex') {
  publicWorkspaceVersions.set(
    '@lostgradient/codex-app-server',
    versionSchema.parse(values['codex-app-server-version']),
  );
}
if (
  library === 'operative-anthropic' ||
  library === 'operative-codex' ||
  library === 'operative-gemini' ||
  library === 'operative-openai' ||
  library === 'operative-openrouter'
) {
  publicWorkspaceVersions.set(
    '@lostgradient/operative',
    versionSchema.parse(values['operative-version']),
  );
  publicWorkspaceVersions.set(
    'conversationalist',
    versionSchema.parse(values['conversationalist-version']),
  );
}
if (library === 'operative-openrouter') {
  publicWorkspaceVersions.set(
    '@lostgradient/operative-openai',
    versionSchema.parse(values['operative-openai-version']),
  );
}
// The testing helper lives under testing/ rather than packages/.
const workspaceDirectory =
  library === 'workerd-testing' ? 'testing/workerd' : 'packages/' + library;
const workspace = join(repository, workspaceDirectory);
const output = resolve(z.string().min(1).parse(values.outdir));
const privateEntries = new Map([
  ...(library === 'operative'
    ? [
        [
          '@lostgradient/backchannel',
          join(repository, 'packages/backchannel/src/index.ts'),
        ] as const,
        [
          '@lostgradient/backchannel/semantic-events',
          join(repository, 'packages/backchannel/src/semantic-events.ts'),
        ] as const,
        [
          '@lostgradient/backchannel/semantic-events-v2',
          join(repository, 'packages/backchannel/src/semantic-events-v2.ts'),
        ] as const,
        [
          '@lostgradient/backchannel/accounting',
          join(repository, 'packages/backchannel/src/accounting.ts'),
        ] as const,
        [
          '@lostgradient/credentials/api-key-verification',
          join(repository, 'packages/credentials/src/api-key-verification.ts'),
        ] as const,
      ]
    : []),
  ['@lostgradient/cryptography', join(repository, 'packages/cryptography/src/index.ts')],
  ['@lostgradient/lifecycle', join(repository, 'packages/lifecycle/src/index.ts')],
  // Types alone: the port the Worker host takes, without the private package that implements it.
  [
    '@lostgradient/host-eligibility/port',
    join(repository, 'packages/host-eligibility/src/port.ts'),
  ],
  // The MCP mount depends on the published issuer package, so it never inlines its HTTP entry.
  ...(library === 'backchannel-mcp'
    ? []
    : [['@lostgradient/mcp/http', join(repository, 'packages/mcp/src/http.ts')] as const]),
]);

const privateOwners = new Set(
  [...privateEntries.values()].map(
    (entry) => relative(join(repository, 'packages'), entry).split('/')[0],
  ),
);
const publicSpecifiers = new Map(
  library === 'operative' ? [['@lostgradient/storage', '@lostgradient/weft/storage']] : [],
);

// A Svelte component entry names its component and its hand-written declaration.
type ReleaseEntry = string | { types: string; svelte: string; default: string };
const releaseEntryList = Object.entries(releaseEntries[library] as Record<string, ReleaseEntry>);
const entries = new Map(
  releaseEntryList.map(([key, entry]) => [
    key,
    resolve(workspace, typeof entry === 'string' ? entry : entry.svelte),
  ]),
);
const componentDeclarations = new Map(
  releaseEntryList.flatMap(([, entry]) =>
    typeof entry === 'string'
      ? []
      : [[resolve(workspace, entry.svelte), resolve(workspace, entry.types)] as const],
  ),
);
const workspaceManifest = libraryManifests[library];
const packageName = workspaceManifest.name;
// The peer ranges a workspace declares are the ranges it publishes, and a peer the workspace marks
// optional stays optional. A catalog version that is a bare number becomes a caret range.
const manifestPeers: Record<string, string> =
  'peerDependencies' in workspaceManifest ? workspaceManifest.peerDependencies : {};
const manifestOptionalPeers = new Set(
  Object.entries(
    ('peerDependenciesMeta' in workspaceManifest
      ? workspaceManifest.peerDependenciesMeta
      : {}) as Record<string, { optional?: boolean }>,
  )
    .filter(([, meta]) => meta.optional === true)
    .map(([name]) => name),
);
const declaredDependencies = new Map(
  Object.entries({
    ...workspaceManifest.devDependencies,
    ...('dependencies' in workspaceManifest ? workspaceManifest.dependencies : {}),
    ...manifestPeers,
  }),
);
const externalDependencies = new Set<string>();
// A command the package installs ships with its entries, though none of them imports it.
const commands = Object.entries(
  ('bin' in workspaceManifest ? workspaceManifest.bin : {}) as Record<string, string>,
).map(([name, path]) => [name, resolve(workspace, path)] as const);
const pending = new Set([...entries.values(), ...commands.map(([, source]) => source)]);
const catalogVersions = new Map(Object.entries(catalog));
const namedCatalogs = new Map<string, Record<string, string>>(Object.entries(catalogs));

function releasePath(source: string): string {
  if (library === 'workerd-testing' && source.startsWith(join(workspace, 'src') + '/')) {
    return join('dist', relative(join(workspace, 'src'), source)).replace(/\.ts$/, '');
  }
  const [owner, sourceDirectory, ...parts] = relative(join(repository, 'packages'), source).split(
    '/',
  );
  // A package's own `scripts/` directory holds sources an entry re-exports (Backchannel's client
  // generator); they keep their directory so they cannot collide with `src/` files.
  const ownScripts = sourceDirectory === 'scripts' && owner === library;
  if (
    (sourceDirectory !== 'src' && !ownScripts) ||
    owner === undefined ||
    (owner !== library && !privateOwners.has(owner)) ||
    !(source.endsWith('.ts') || (source.endsWith('.svelte') && owner === library))
  ) {
    throw new Error(`Unexpected library source: ${source}`);
  }
  return join(
    'dist',
    ...(owner === library ? [] : ['internal', owner]),
    ...(ownScripts ? ['scripts'] : []),
    ...parts,
  ).replace(/\.ts$/, '');
}

function moduleReferences(file: ts.SourceFile): ts.StringLiteralLike[] {
  const result: ts.StringLiteralLike[] = [];
  function visit(node: ts.Node): void {
    let target: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      target = node.moduleSpecifier;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      target = node.argument.literal;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      target = node.arguments[0];
      if (!target || !ts.isStringLiteralLike(target)) {
        throw new Error(`Nonliteral dynamic import in ${file.fileName}`);
      }
    }
    // `new URL('./module.ts', import.meta.url)` names a module the package loads by path, such as
    // the in-isolate files the workerd-testing runner hands to a bundler. Ship it and rewrite it
    // like an import.
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments?.[1]?.getText() === 'import.meta.url'
    ) {
      const reference = node.arguments[0];
      if (reference && ts.isStringLiteralLike(reference) && reference.text.startsWith('.')) {
        result.push(reference);
      }
    }
    if (target && ts.isStringLiteralLike(target)) result.push(target);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result;
}

function rewriteModules(code: string, source: string): string {
  const file = ts.createSourceFile(source, code, ts.ScriptTarget.ESNext, true);
  for (const reference of moduleReferences(file).toReversed()) {
    const specifier = publicSpecifiers.get(reference.text) ?? reference.text;
    let target = specifier;
    const resolved = specifier.startsWith('.')
      ? Bun.resolveSync(specifier, dirname(source))
      : privateEntries.get(specifier);
    if (library === 'backchannel' && resolved?.endsWith('.json')) {
      // A fixture ships as itself, at its workspace path, from the copy list below.
      const path = relative(dirname(releasePath(source)), relative(workspace, resolved));
      target = path.startsWith('../') ? path : './' + path;
    } else if (resolved !== undefined) {
      pending.add(resolved);
      // A Svelte component ships as itself; every other module ships as JavaScript.
      const path =
        relative(dirname(releasePath(source)), releasePath(resolved)) +
        (resolved.endsWith('.svelte') ? '' : '.js');
      target = path.startsWith('../') ? path : './' + path;
    } else if (
      // Bun recognizes `ws` as built in, but the same package still needs it on Node.
      (!isBuiltin(specifier) || declaredDependencies.has(specifier)) &&
      !((library === 'bungalow' || library === 'operative') && specifier === 'bun:test')
    ) {
      const name = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
      externalDependencies.add(name);
    }
    if (target !== reference.text) {
      code =
        code.slice(0, reference.getStart(file)) +
        JSON.stringify(target) +
        code.slice(reference.end);
    }
  }
  return code;
}

function dependencyVersion(name: string): string {
  const publishedVersion = publicWorkspaceVersions.get(name);
  if (publishedVersion !== undefined) return internalDependency(name, publishedVersion).range;
  const declared = declaredDependencies.get(name);
  // `catalog:` is the default catalog and `catalog:<name>` one of the named ones.
  const catalogName = declared?.startsWith('catalog:') ? declared.slice(8) : undefined;
  const resolved =
    catalogName === undefined
      ? declared
      : catalogName === ''
        ? catalogVersions.get(name)
        : namedCatalogs.get(catalogName)?.[name];
  if (!resolved || resolved.startsWith('workspace:')) {
    throw new Error(`No public dependency version for ${name}`);
  }
  // A package of ours released from another repository is pinned exactly in the catalog.
  return isInternalPackage(name) && /^\d/.test(resolved) ? openReleaseRange(resolved) : resolved;
}

function internalDependency(name: string, builtVersion: string) {
  return publishedInternalDependency({
    packageName,
    version,
    dependency: name,
    dependencyVersion: builtVersion,
  });
}

/** Whether a release names this package as an exact peer of its lockstep family. */
function isLockstepPeer(name: string): boolean {
  const publishedVersion = publicWorkspaceVersions.get(name);
  return publishedVersion !== undefined && internalDependency(name, publishedVersion).peer;
}

/**
 * Velveteen publishes its TypeScript source. Its build bundles the framework's own client sources
 * and Svelte root by path, and generates modules that import framework files by path, so a
 * transpiled `dist` would lose the files it reads. Only test files stay out of the tarball.
 */
async function packSourceLibrary(): Promise<void> {
  const stage = await mkdtemp(join(tmpdir(), 'corvidae-agent-library-'));
  try {
    const dependencies = Object.fromEntries(
      Object.keys('dependencies' in workspaceManifest ? workspaceManifest.dependencies : {})
        .toSorted()
        .map((name) => [name, dependencyVersion(name)] as const),
    );
    const peerDependencies = Object.fromEntries(
      Object.keys(manifestPeers)
        .toSorted()
        .map((name) => {
          const range = dependencyVersion(name);
          return [name, /^\d/.test(range) ? '^' + range : range] as const;
        }),
    );
    const declared = new Set([...Object.keys(dependencies), ...Object.keys(peerDependencies)]);
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const sourceDirectory = join(workspace, 'src');
    const sources = new Bun.Glob('**/*').scan({ cwd: sourceDirectory, onlyFiles: true });
    for await (const path of sources) {
      if (/\.test(-d)?\.ts$/.test(path)) continue;
      const source = join(sourceDirectory, path);
      if (path.endsWith('.ts')) {
        // Every bare import of a shipped module names a declared dependency or a builtin.
        // The transpiler reads a module, and a command-line entry's `#!` line is not part of one.
        const text = await Bun.file(source).text();
        for (const { path: specifier } of transpiler.scanImports(text.replace(/^#!.*/, ''))) {
          if (specifier.startsWith('.') || isBuiltin(specifier)) continue;
          const name = specifier
            .split('/')
            .slice(0, specifier.startsWith('@') ? 2 : 1)
            .join('/');
          if (!declared.has(name)) throw new Error(`${path} imports undeclared package ${name}`);
        }
      }
      await mkdir(dirname(join(stage, 'src', path)), { recursive: true });
      await copyFile(source, join(stage, 'src', path));
    }
    await Bun.write(
      join(stage, 'package.json'),
      JSON.stringify(
        {
          name: packageName,
          version,
          description: workspaceManifest.description,
          type: 'module',
          license: 'MIT',
          repository: {
            type: 'git',
            url: 'git+https://github.com/stevekinney/corvidae.git',
            directory: workspaceDirectory,
          },
          // The build and development server use Bun's bundler and file APIs.
          engines: { bun: '>=1.4.4' },
          // `velveteen dev` is a shipped source file too.
          ...('bin' in workspaceManifest ? { bin: workspaceManifest.bin } : {}),
          exports: workspaceManifest.exports,
          dependencies,
          peerDependencies,
          peerDependenciesMeta: Object.fromEntries(
            [...manifestOptionalPeers].map((name) => [name, { optional: true }]),
          ),
        },
        undefined,
        2,
      ),
    );
    await copyFile(join(repository, 'LICENSE'), join(stage, 'LICENSE'));
    await copyFile(join(workspace, 'README.md'), join(stage, 'README.md'));
    const receipt = await $`npm pack --ignore-scripts --json --pack-destination ${output}`
      .cwd(stage)
      .text();
    process.stdout.write(receipt);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

await mkdir(output, { recursive: true });
if (library === 'velveteen') {
  await packSourceLibrary();
} else {
  const declarationBuild = await $`bun run --cwd ${workspace} types`.quiet().nothrow();
  process.stderr.write(declarationBuild.stdout);
  process.stderr.write(declarationBuild.stderr);
  if (declarationBuild.exitCode !== 0) process.exit(declarationBuild.exitCode);
  const stage = await mkdtemp(join(tmpdir(), 'corvidae-agent-library-'));
  try {
    for (const source of pending) {
      const [owner, ...sourcePath] = relative(join(repository, 'packages'), source).split('/');
      const base = join(stage, releasePath(source));
      if (source.endsWith('.svelte')) {
        // Components keep their markup and TypeScript for the consumer's Svelte compiler; only the
        // module specifiers in their scripts change.
        const component = await Bun.file(source).text();
        await Bun.write(
          base,
          component.replace(
            /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g,
            (_match, open: string, script: string, close: string) =>
              open + rewriteModules(importCinderComponentsByPath(script), source) + close,
          ),
        );
        const componentDeclaration = componentDeclarations.get(source);
        if (componentDeclaration !== undefined) {
          await Bun.write(
            base + '.d.ts',
            rewriteModules(await Bun.file(componentDeclaration).text(), source),
          );
        }
        continue;
      }
      const declaration = (
        library === 'workerd-testing'
          ? join(workspace, '.types', relative(join(workspace, 'src'), source))
          : join(repository, 'packages', owner ?? '', '.types', ...sourcePath)
      ).replace(/\.ts$/, '.d.ts');
      const runtime = ts.transpileModule(await Bun.file(source).text(), {
        fileName: source,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          verbatimModuleSyntax: true,
        },
      }).outputText;
      await Bun.write(base + '.js', rewriteModules(runtime, source));
      await Bun.write(base + '.d.ts', rewriteModules(await Bun.file(declaration).text(), source));
    }
    if (externalDependencies.has('js-yaml')) externalDependencies.add('@types/js-yaml');
    if (externalDependencies.has('pg')) externalDependencies.add('@types/pg');
    // The provider loads its optional SDK with createRequire only when a host omits its client.
    if (library === 'operative-anthropic') externalDependencies.add('@anthropic-ai/sdk');
    // The settings packages reach the query client only through Backchannel's bindings, but a
    // host that mounts them supplies it, so they publish the peers their workspace declares.
    if (library === 'api-key-settings' || library === 'connected-apps') {
      for (const name of Object.keys(manifestPeers)) externalDependencies.add(name);
    }
    const dependencyVersions = [...externalDependencies]
      .toSorted()
      .map((name) => [name, dependencyVersion(name)] as const);
    const optionalPeer = library === 'armorer' ? '@openai/agents' : '@anthropic-ai/sdk';
    const peerNames = new Set([
      'zod',
      '@opentelemetry/api',
      optionalPeer,
      ...Object.keys(manifestPeers),
      ...[...externalDependencies].filter(isLockstepPeer),
    ]);
    const optionalPeerNames = new Set([optionalPeer, ...manifestOptionalPeers]);
    const dependencies = Object.fromEntries(
      dependencyVersions.filter(([name]) => !peerNames.has(name)),
    );
    const peerDependencies = Object.fromEntries(
      dependencyVersions
        .filter(([name]) => peerNames.has(name))
        .map(([name, range]) => [
          name,
          Object.hasOwn(manifestPeers, name) &&
          !publicWorkspaceVersions.has(name) &&
          /^\d/.test(range)
            ? '^' + range
            : range,
        ]),
    );
    const peerDependenciesMeta = Object.fromEntries(
      Object.keys(peerDependencies)
        .filter((name) => optionalPeerNames.has(name))
        .map((name) => [name, { optional: true }]),
    );
    const nodeOnly = new Set(['./export', './markdown', './adapters/anthropic/sdk']);
    const exports = Object.fromEntries(
      [...entries].map(([key, source]) => {
        const base = './' + releasePath(source);
        if (source.endsWith('.svelte')) {
          return [key, { types: base + '.d.ts', svelte: base, default: base }];
        }
        return [
          key,
          {
            types: base + '.d.ts',
            ...(library === 'conversationalist' && nodeOnly.has(key) ? { browser: null } : {}),
            ...(library === 'operative' &&
            (key === './decision-testing' || key === './provider-testing')
              ? { bun: base + '.js' }
              : { default: base + '.js' }),
          },
        ];
      }),
    );
    await Bun.write(
      join(stage, 'package.json'),
      JSON.stringify(
        {
          name: packageName,
          version,
          description: workspaceManifest.description,
          type: 'module',
          license: 'MIT',
          sideEffects: false,
          repository: {
            type: 'git',
            url: 'git+https://github.com/stevekinney/corvidae.git',
            directory: workspaceDirectory,
          },
          // The helper bundles with Bun.build, so only Bun runs a Worker through it.
          // Cryptography's synchronous helpers read `node:crypto` through
          // `process.getBuiltinModule`, which the Node 22 line has from 22.3.
          engines:
            library === 'bungalow'
              ? { node: '>=22', bun: '>=1.4.4' }
              : library === 'workerd-testing'
                ? { bun: '>=1.4.0' }
                : {
                    node:
                      // Its command loads a catalog module with `require`, which Node 22 has from
                      // 22.12.
                      library === 'billing'
                        ? '>=22.12'
                        : library === 'cryptography' ||
                            // Its inlined Cryptography hashes synchronously in the credential store.
                            library === 'model-connections' ||
                            library === 'operative' ||
                            library === 'operative-anthropic' ||
                            library === 'operative-codex' ||
                            library === 'operative-gemini' ||
                            library === 'worker-host'
                          ? '>=22.3'
                          : '>=22',
                    bun: '>=1.4.0',
                  },
          ...(library === 'bungalow' ? { os: ['darwin', 'linux'] } : {}),
          ...(commands.length > 0
            ? {
                bin: Object.fromEntries(
                  commands.map(([name, source]) => [name, releasePath(source) + '.js']),
                ),
              }
            : {}),
          exports,
          dependencies,
          peerDependencies,
          ...(Object.keys(peerDependenciesMeta).length > 0 ? { peerDependenciesMeta } : {}),
        },
        undefined,
        2,
      ),
    );
    await copyFile(join(repository, 'LICENSE'), join(stage, 'LICENSE'));
    if (library === 'armorer') {
      await copyFile(join(workspace, 'CHANGELOG.md'), join(stage, 'CHANGELOG.md'));
    }
    if (library === 'backchannel') {
      const fixtures = 'src/__fixtures__';
      await mkdir(join(stage, fixtures), { recursive: true });
      for (const name of [
        'semantic-events-v1.json',
        'semantic-event-outcomes-v1.json',
        'semantic-events-v2.json',
        'worker-pairing-v1.json',
        'budget-transition-vectors-v1.json',
        'accounting-extension-vectors-v1.json',
      ]) {
        await copyFile(join(workspace, fixtures, name), join(stage, fixtures, name));
      }
      await mkdir(join(stage, 'documentation'), { recursive: true });
      const workerDocumentation = 'documentation/worker-contracts.md';
      await copyFile(join(workspace, workerDocumentation), join(stage, workerDocumentation));
    }
    const readme = await Bun.file(join(workspace, 'README.md')).text();
    await Bun.write(
      join(stage, 'README.md'),
      readme
        .replace(
          /^## Workspace usage\n\n[^\n]+/m,
          '## Installation\n\n```sh\nnpm install ' + packageName + '\n```',
        )
        .replaceAll('(#workspace-usage)', '(#installation)'),
    );
    const receipt = await $`npm pack --ignore-scripts --json --pack-destination ${output}`
      .cwd(stage)
      .text();
    process.stdout.write(receipt);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
