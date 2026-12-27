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

const licenseFile = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i;
const noticeFile = /^notice(?:[.-].*)?$/i;

/**
 * The notices that travel with the bundled code of the packages in `directories`: each one's license
 * text and any notice file, or its declared license where it ships no text.
 */
export function thirdPartyNotices(directories: readonly string[]): {
  readonly text: string;
  readonly packages: readonly BundledPackage[];
} {
  const found = directories.map((directory) => {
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
        .map((file) => readFileSync(join(directory, file), 'utf8').replaceAll('\r\n', '\n').trim())
        .filter((text) => text !== '');
    const licenses = texts(licenseFile);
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
  const sorted = found.toSorted((first, second) =>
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
        },
      },
    ],
  });
  const [output, ...others] = result.outputs;
  if (output === undefined || others.length > 0) throw new Error('The bundle is not one file.');
  await writeFile(outfile, await output.text());
  const sources = Object.keys(result.metafile!.inputs).map((path) => resolve(repositoryRoot, path));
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
    const notices = thirdPartyNotices(directories.filter((directory) => installed(directory)));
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
