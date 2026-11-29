import { $ } from 'bun';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { z } from 'zod';
import { catalog } from '../package.json';
import { libraryManifests, releaseEntries } from './agent-library-release-entries.ts';

const repository = resolve(import.meta.dir, '..');
const { values } = parseArgs({
  options: {
    package: { type: 'string' },
    version: { type: 'string' },
    'armorer-version': { type: 'string' },
    'conversationalist-version': { type: 'string' },
    'weft-version': { type: 'string' },
    'storage-version': { type: 'string' },
    'credentials-version': { type: 'string' },
    'backchannel-version': { type: 'string' },
    'mcp-version': { type: 'string' },
    outdir: { type: 'string' },
  },
});
const versionSchema = z
  .string()
  .refine((version) => !version.includes('+') && Bun.semver.satisfies(version, version));
const library = z
  .enum([
    'armorer',
    'backchannel',
    'backchannel-mcp',
    'backchannel-svelte',
    'bungalow',
    'conversationalist',
    'credentials',
    'mcp',
    'operative',
    'storage',
    'storage-cloudflare',
    'storage-d1',
    'storage-postgres',
    'workerd-testing',
  ])
  .parse(values.package);
const version = versionSchema.parse(values.version);
const publicWorkspaceVersions = new Map<string, string>();
// Storage identity is shared across published packages, so its dependents take the published
// version exactly and never inline it.
if (
  library === 'credentials' ||
  library === 'mcp' ||
  library === 'storage-cloudflare' ||
  library === 'storage-d1' ||
  library === 'storage-postgres'
) {
  publicWorkspaceVersions.set(
    '@lostgradient/storage',
    versionSchema.parse(values['storage-version']),
  );
}
// Backchannel, its bindings and its MCP mount form one chain: each takes the published version of
// the package beneath it exactly, and never inlines it.
if (library === 'backchannel') {
  publicWorkspaceVersions.set(
    '@lostgradient/credentials',
    versionSchema.parse(values['credentials-version']),
  );
}
if (library === 'backchannel-svelte' || library === 'backchannel-mcp') {
  publicWorkspaceVersions.set(
    '@lostgradient/backchannel',
    versionSchema.parse(values['backchannel-version']),
  );
}
if (library === 'backchannel-mcp') {
  publicWorkspaceVersions.set('@lostgradient/mcp', versionSchema.parse(values['mcp-version']));
}
if (library === 'conversationalist' || library === 'operative') {
  publicWorkspaceVersions.set('armorer', versionSchema.parse(values['armorer-version']));
}
if (library === 'operative') {
  publicWorkspaceVersions.set(
    'conversationalist',
    versionSchema.parse(values['conversationalist-version']),
  );
  publicWorkspaceVersions.set('@lostgradient/weft', versionSchema.parse(values['weft-version']));
}
// The testing helper lives under testing/ and emits its declarations to dist, not .types.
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
          '@lostgradient/credentials/api-key-verification',
          join(repository, 'packages/credentials/src/api-key-verification.ts'),
        ] as const,
      ]
    : []),
  ['@lostgradient/cryptography', join(repository, 'packages/cryptography/src/index.ts')],
  ['@lostgradient/lifecycle', join(repository, 'packages/lifecycle/src/index.ts')],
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
const pending = new Set(entries.values());
const catalogVersions = new Map(Object.entries(catalog));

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
    if (resolved !== undefined) {
      pending.add(resolved);
      // A Svelte component ships as itself; every other module ships as JavaScript.
      const path =
        relative(dirname(releasePath(source)), releasePath(resolved)) +
        (resolved.endsWith('.svelte') ? '' : '.js');
      target = path.startsWith('../') ? path : './' + path;
    } else if (
      !isBuiltin(specifier) &&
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

// The range an optional workspace peer publishes. The workspace declares it `workspace:*`, which
// npm cannot resolve, and no release input names it. Storage Postgres releases `^0.1.0` against the
// Storage that MCP pins, so a later minor needs this range and the MCP release reviewed together.
const workspacePeerRanges = new Map([['@lostgradient/storage-postgres', '^0.1.0']]);

function dependencyVersion(name: string): string {
  const publishedVersion = publicWorkspaceVersions.get(name);
  if (publishedVersion !== undefined) return publishedVersion;
  const declared = declaredDependencies.get(name);
  const resolved =
    declared === 'catalog:'
      ? catalogVersions.get(name)
      : declared?.startsWith('workspace:') && Object.hasOwn(manifestPeers, name)
        ? workspacePeerRanges.get(name)
        : declared;
  if (!resolved || resolved.startsWith('workspace:')) {
    throw new Error(`No public dependency version for ${name}`);
  }
  return resolved;
}

const declarationBuild = await $`bun run --cwd ${workspace} types`.quiet().nothrow();
process.stderr.write(declarationBuild.stdout);
process.stderr.write(declarationBuild.stderr);
if (declarationBuild.exitCode !== 0) process.exit(declarationBuild.exitCode);
await mkdir(output, { recursive: true });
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
            open + rewriteModules(script, source) + close,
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
        ? join(workspace, 'dist', relative(join(workspace, 'src'), source))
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
  const dependencyVersions = [...externalDependencies]
    .toSorted()
    .map((name) => [name, dependencyVersion(name)] as const);
  const optionalPeer = library === 'armorer' ? '@openai/agents' : '@anthropic-ai/sdk';
  const peerNames = new Set([
    'zod',
    '@opentelemetry/api',
    optionalPeer,
    ...Object.keys(manifestPeers),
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
        Object.hasOwn(manifestPeers, name) && /^\d/.test(range) ? '^' + range : range,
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
        engines:
          library === 'bungalow'
            ? { node: '>=22', bun: '>=1.4.4' }
            : library === 'workerd-testing'
              ? { bun: '>=1.4.0' }
              : { node: library === 'operative' ? '>=22.3' : '>=22', bun: '>=1.4.0' },
        ...(library === 'bungalow' ? { os: ['darwin', 'linux'] } : {}),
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
