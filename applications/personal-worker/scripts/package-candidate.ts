/**
 * Builds an installable candidate of the personal Worker: one npm package file and the record of
 * what is in it. It publishes nothing and has no way to.
 *
 * Usage: `bun run package:candidate --version <version> --out <directory>`
 *
 * The workspace packages the Worker imports have no version and export TypeScript, so they are
 * bundled with their third-party dependencies into one file, beside a launcher that checks for Bun.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { readSearchPath } from '../src/environment-configuration.ts';

const applicationDirectory = resolve(import.meta.dir, '..');
const repositoryRoot = resolve(applicationDirectory, '..', '..');
const manifestPath = join(applicationDirectory, 'package.json');
const bundleName = 'corvidae-worker.js';
const usage = 'Usage: package:candidate --version <version> --out <directory>';

/** `major.minor.patch` with an optional pre-release. npm drops build metadata, so none is taken. */
const identifier = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const versionShape = new RegExp(
  `^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-${identifier}(?:\\.${identifier})*)?$`,
);

export type CandidateArguments = { readonly version: string; readonly out: string };

export function parseCandidateArguments(argumentList: readonly string[]): CandidateArguments {
  const values = new Map<string, string>();
  for (let index = 0; index < argumentList.length; index += 2) {
    const flag = argumentList[index]!;
    const value = argumentList[index + 1];
    if (flag !== '--version' && flag !== '--out') throw new Error(`Unknown argument. ${usage}`);
    if (values.has(flag) || value === undefined || value === '') throw new Error(usage);
    values.set(flag, value);
  }
  const version = values.get('--version');
  const out = values.get('--out');
  if (version === undefined || out === undefined) throw new Error(usage);
  const parts = versionShape.exec(version);
  if (parts === null) throw new Error(`Not a version: ${version}`);
  if (parts.slice(1, 4).every((part) => part === '0'))
    throw new Error('0.0.0 is the version of the unbuilt source, not of a candidate.');
  return { version, out: resolve(out) };
}

/** Refuses a destination that holds anything, so a candidate is never mixed with another. */
export function requireEmptyDirectory(directory: string): void {
  if (!existsSync(directory)) return;
  if (!statSync(directory).isDirectory()) throw new Error(`Not a folder: ${directory}`);
  if (readdirSync(directory).length > 0) throw new Error(`The folder is not empty: ${directory}`);
}

export type BundledPackage = {
  readonly name: string;
  readonly version: string;
  readonly license: string;
};

type PackageManifest = {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly license?: unknown;
};

const licenseName = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i;
const noticeFile = /^notice(?:[.-].*)?$/i;

/** Code copied inside an installed package's files, which has no folder of its own to read. */
export type CopiedCode = BundledPackage & { readonly licenseFile: string };

/** The copies whose notices are kept by hand. */
export type Listing = {
  /** By the `name@version` a `.pnpm` marker in a source file gives. */
  readonly marked: ReadonlyMap<string, { readonly license: string; readonly licenseFile: string }>;
  /** A copy with no marker, by `package/folder`. Its license file is inside that package. */
  readonly folders: ReadonlyMap<
    string,
    {
      readonly name: string;
      /** Left out where the copy does not say which version it was taken from. */
      readonly version?: string;
      readonly license: string;
      readonly licenseFile: string;
    }
  >;
};

const kept = (file: string, license: string) =>
  [
    file,
    { license, licenseFile: join(applicationDirectory, 'third-party', `${file}.txt`) },
  ] as const;

/**
 * The MCP packages ship their own dependencies inside their files, and no license text for them, so
 * each text here was taken from that exact version's published package. `openai` ships the texts of
 * its copies beside them.
 */
const listed: Listing = {
  marked: new Map([
    kept('ajv@8.18.0', 'MIT'),
    kept('ajv-formats@3.0.1', 'MIT'),
    kept('content-type@1.0.5', 'MIT'),
    kept('fast-deep-equal@3.1.3', 'MIT'),
    kept('fast-uri@3.1.8', 'BSD-3-Clause'),
    kept('json-schema-traverse@1.0.0', 'MIT'),
  ]),
  folders: new Map([
    [
      'openai/internal/qs',
      { name: 'qs', license: 'BSD-3-Clause', licenseFile: 'src/internal/qs/LICENSE.md' },
    ],
    [
      'openai/_vendor/partial-json-parser',
      {
        name: 'partial-json-parser',
        version: '0.1.7',
        license: 'MIT',
        licenseFile: 'src/_vendor/partial-json-parser/LICENSE',
      },
    ],
  ]),
};

/**
 * The code copied into these installed sources. A `.pnpm` marker or a vendor folder that nothing
 * lists fails, so a notice is never silently missing.
 */
export function copiedCode(
  sources: readonly string[],
  listing: Listing = listed,
): readonly CopiedCode[] {
  const copies = new Map<string, CopiedCode>();
  for (const source of sources) {
    const directory = packageDirectoryOf(source);
    const segments = directory.split(sep);
    const owner = segments.slice(segments.lastIndexOf('node_modules') + 1).join('/');
    const within = `${owner}/${relative(directory, source).split(sep).join('/')}`;
    for (const [, marked, version] of readFileSync(source, 'utf8').matchAll(
      /\.pnpm\/((?:@[\w.-]+\+)?[\w.-]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g,
    )) {
      const name = marked!.replace('+', '/');
      const key = `${name}@${version}`;
      const entry = listing.marked.get(key);
      if (entry === undefined)
        throw new Error(`No notice is listed for ${key}, copied into ${within}.`);
      copies.set(key, { name, version: version!, ...entry });
    }
    const folder = [...listing.folders].find(([path]) => within.startsWith(`${path}/`));
    if (folder !== undefined) {
      const { name, version, license, licenseFile } = folder[1];
      const manifest = JSON.parse(
        readFileSync(join(directory, 'package.json'), 'utf8'),
      ) as PackageManifest;
      copies.set(folder[0], {
        name,
        version: version ?? `copied into ${owner} ${String(manifest.version)}`,
        license,
        licenseFile: join(directory, licenseFile),
      });
    } else if (/\/_?vendor(?:ed)?\//.test(within))
      throw new Error(`No notice is listed for the copy in ${within}.`);
  }
  return [...copies.values()];
}

const textOf = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();

/**
 * The notices that travel with the bundled code: for each package in `directories` its license text
 * and any notice file, or its declared license where it ships no text, and the text of each copy.
 */
export function thirdPartyNotices(
  directories: readonly string[],
  copies: readonly CopiedCode[] = [],
): {
  readonly text: string;
  readonly packages: readonly BundledPackage[];
} {
  const copied = copies.map(({ name, version, license, licenseFile: file }) => ({
    name,
    version,
    license,
    section: `## ${name} ${version}\n\n${textOf(file)}\n`,
  }));
  const own = directories.map((directory) => {
    const manifest = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8'),
    ) as PackageManifest;
    const name = String(manifest.name);
    const version = String(manifest.version);
    const declared = typeof manifest.license === 'string' ? manifest.license.trim() : '';
    const files = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .toSorted();
    const texts = (shape: RegExp) =>
      files
        .filter((file) => shape.test(file))
        .map((file) => textOf(join(directory, file)))
        .filter((text) => text !== '');
    const licenses = texts(licenseName);
    if (licenses.length === 0 && declared === '')
      throw new Error(`${name}@${version} ships no license text and declares no license.`);
    const body = [
      ...(licenses.length > 0
        ? licenses
        : [`This package ships no license text. Its declared license is ${declared}.`]),
      ...texts(noticeFile),
    ];
    return {
      name,
      version,
      license: declared === '' ? 'see its license text' : declared,
      section: `## ${name} ${version}\n\n${body.join('\n\n')}\n`,
    };
  });
  const sorted = [...own, ...copied].toSorted((first, second) =>
    `${first.name}@${first.version}` < `${second.name}@${second.version}` ? -1 : 1,
  );
  return {
    text: [
      '# Third-party licenses\n\nThe bundled program includes code from these packages.\n',
      ...sorted.map((entry) => entry.section),
    ].join('\n'),
    packages: sorted.map(({ name, version, license }) => ({ name, version, license })),
  };
}

/**
 * The folder of the package a bundled source belongs to. An installed package is named by the path
 * after its last `node_modules`, so a manifest deeper inside it is not taken for another package.
 */
export function packageDirectoryOf(source: string): string {
  const parts = source.split(sep);
  const modules = parts.lastIndexOf('node_modules');
  if (modules >= 0)
    return parts.slice(0, modules + (parts[modules + 1]!.startsWith('@') ? 3 : 2)).join(sep);
  let directory = dirname(source);
  while (!existsSync(join(directory, 'package.json'))) {
    if (directory === dirname(directory)) throw new Error(`No package holds ${source}.`);
    directory = dirname(directory);
  }
  return directory;
}

/** Bundles the program. It runs in a process of its own, started in the repository's root. */
async function bundle(version: string, outfile: string, sourcesFile: string): Promise<void> {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PackageManifest;
  const result = await Bun.build({
    entrypoints: [join(applicationDirectory, 'src', 'main.ts')],
    target: 'bun',
    env: 'disable',
    metafile: true,
    plugins: [
      {
        name: 'candidate-manifest',
        setup(build) {
          // The program reads its version from its manifest. It gets the candidate's, and none of
          // the rest.
          const exactly = manifestPath.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&');
          build.onLoad({ filter: new RegExp(`^${exactly}$`) }, () => ({
            contents: JSON.stringify({ name: manifest.name, version }),
            loader: 'json',
          }));
          // `environmentalist` imports `jiti` to load TypeScript configuration under Node.js. Under
          // Bun it never calls it, and no setting the Worker reads comes from such a file, so it is
          // left out rather than shipped with the code it carries inside it.
          build.onResolve({ filter: /^jiti$/ }, () => ({ path: 'jiti', namespace: 'left-out' }));
          build.onLoad({ filter: /^jiti$/, namespace: 'left-out' }, () => ({
            contents: `export function createJiti() { throw new Error('This build leaves jiti out.'); }`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const [output, ...others] = result.outputs;
  if (output === undefined || others.length > 0) throw new Error('The bundle is not one file.');
  await writeFile(outfile, await output.text());
  // A module the plugin made up has no file, and no package.
  const sources = Object.keys(result.metafile!.inputs)
    .map((path) => resolve(repositoryRoot, path))
    .filter((path) => existsSync(path));
  await writeFile(sourcesFile, JSON.stringify(sources));
}

async function run(
  command: string[],
  cwd: string,
  env?: Record<string, string | undefined>,
): Promise<string> {
  const child = Bun.spawn(command, {
    cwd,
    ...(env === undefined ? {} : { env }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${command[0]} failed (${code}): ${errors || output}`);
  return output;
}

const sha256 = (content: Uint8Array) => createHash('sha256').update(content).digest('hex');

/** Every file below `directory`, by its path inside it. */
function filesBelow(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => statSync(join(directory, path)).isFile())
    .toSorted();
}

function requiredBunVersion(range: unknown): string {
  const minimum = typeof range === 'string' ? /^>=(\d+\.\d+\.\d+)$/.exec(range)?.[1] : undefined;
  if (minimum === undefined) throw new Error('The root engines.bun is not ">=major.minor.patch".');
  return minimum;
}

async function packageCandidate({ version, out }: CandidateArguments): Promise<void> {
  requireEmptyDirectory(out);
  const head = await run(['git', 'rev-parse', 'HEAD'], repositoryRoot);
  const sourceCommit = head.trim();
  const changes = await run(['git', 'status', '--porcelain'], repositoryRoot);
  const clean = changes === '';
  const source = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    name: string;
    description: string;
  };
  const root = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8')) as {
    license: string;
    engines: { bun: string };
  };

  const working = await mkdtemp(join(tmpdir(), 'personal-worker-candidate-'));
  try {
    const staging = join(working, 'package');
    const home = join(working, 'home');
    for (const directory of [join(staging, 'bin'), join(staging, 'dist'), home])
      await mkdir(directory, { recursive: true });

    // A fixed environment and no `.env` or `bunfig.toml`, so nothing of the builder's gets in. From
    // the root, so the source paths Bun writes into the bundle are the repository's own.
    const sourcesFile = join(working, 'sources.json');
    await run(
      [
        process.execPath,
        '--no-env-file',
        '--config=/dev/null',
        import.meta.path,
        'bundle',
        version,
        join(staging, 'dist', bundleName),
        sourcesFile,
      ],
      repositoryRoot,
      { PATH: readSearchPath(), HOME: home },
    );
    const sources = JSON.parse(await readFile(sourcesFile, 'utf8')) as string[];
    const directories = [...new Set(sources.map((path) => packageDirectoryOf(path)))];
    const installed = (directory: string) =>
      relative(repositoryRoot, directory).split(sep).includes('node_modules');
    const notices = thirdPartyNotices(
      directories.filter((directory) => installed(directory)),
      copiedCode(sources.filter((path) => installed(path))),
    );
    const tools = { PATH: readSearchPath(), HOME: home };
    const nodeVersion = await run(['node', '--version'], staging, tools);
    const npmVersion = await run(['npm', '--version'], staging, tools);
    const workspacePackages = directories
      .filter((directory) => !installed(directory))
      .map((directory) =>
        String(
          (JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as PackageManifest)
            .name,
        ),
      )
      .toSorted();

    const launcher = await readFile(join(applicationDirectory, 'bin', 'corvidae-worker'), 'utf8');
    await writeFile(
      join(staging, 'bin', 'corvidae-worker'),
      launcher.replace('@REQUIRED_BUN_VERSION@', requiredBunVersion(root.engines.bun)),
    );
    await writeFile(join(staging, 'THIRD_PARTY_LICENSES'), notices.text);
    await writeFile(
      join(staging, 'LICENSE'),
      await readFile(join(repositoryRoot, 'LICENSE'), 'utf8'),
    );
    await writeFile(
      join(staging, 'README.md'),
      await readFile(join(applicationDirectory, 'README.md'), 'utf8'),
    );
    const manifest = {
      name: source.name,
      version,
      description: source.description,
      license: root.license,
      // npm refuses a provenance statement for a package that does not name its source.
      repository: {
        type: 'git',
        url: 'git+https://github.com/stevekinney/corvidae.git',
        directory: 'applications/personal-worker',
      },
      type: 'module',
      bin: { 'corvidae-worker': 'bin/corvidae-worker' },
      files: ['bin', 'dist', 'THIRD_PARTY_LICENSES'],
      engines: { bun: root.engines.bun },
      os: ['darwin', 'linux'],
    };
    await writeFile(join(staging, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    // Set, not left to the builder's umask: the modes are part of the packed bytes.
    for (const path of filesBelow(staging))
      await chmod(join(staging, path), path === join('bin', 'corvidae-worker') ? 0o755 : 0o644);

    const packed = JSON.parse(
      await run(
        ['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', working],
        staging,
        {
          PATH: readSearchPath(),
          HOME: home,
          npm_config_userconfig: join(home, 'npmrc'),
          npm_config_globalconfig: join(home, 'global-npmrc'),
          npm_config_cache: join(working, 'cache'),
          npm_config_offline: 'true',
        },
      ),
    ) as object;
    // npm prints a list or an object keyed by package name, depending on its version.
    const [entry] = Object.values(packed) as { filename: string; integrity: string }[];
    if (entry === undefined) throw new Error('npm pack reported no file.');
    const file = entry.filename.replace('@', '').replace('/', '-');
    const tarball = await readFile(join(working, file));

    // The record is of what the file holds, not of what was staged.
    const extracted = join(working, 'extracted');
    await mkdir(extracted);
    await run(['tar', '-xzf', join(working, file), '-C', extracted], working);
    const unpacked = join(extracted, 'package');
    const files = await Promise.all(
      filesBelow(unpacked).map(async (path) => {
        const content = await readFile(join(unpacked, path));
        return { path, size: content.byteLength, sha256: sha256(content) };
      }),
    );

    const candidate = {
      version,
      file,
      sha256: sha256(tarball),
      integrity: entry.integrity,
      sourceCommit,
      cleanCheckout: clean,
      bunVersion: Bun.version,
      nodeVersion: nodeVersion.trim(),
      npmVersion: npmVersion.trim(),
      files,
      thirdPartyPackages: notices.packages,
      workspacePackages,
    };
    await mkdir(out, { recursive: true });
    requireEmptyDirectory(out);
    await writeFile(join(out, file), tarball);
    await writeFile(join(out, 'candidate.json'), `${JSON.stringify(candidate, null, 2)}\n`);
    console.info(`${join(out, file)}\nsha256 ${candidate.sha256}`);
  } finally {
    await rm(working, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argumentList = Bun.argv.slice(2);
  try {
    if (argumentList[0] === 'bundle') {
      const [, version, outfile, sourcesFile] = argumentList;
      await bundle(version!, outfile!, sourcesFile!);
    } else await packageCandidate(parseCandidateArguments(argumentList));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
