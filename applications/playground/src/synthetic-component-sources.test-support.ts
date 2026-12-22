/**
 * Three synthetic component sources for the playground's shell tests (COR-2086).
 *
 * The shell (discovery, component sources, watcher invalidation, the server, the component page)
 * has to behave the same whichever packages it documents, so its tests run it over a few small
 * packages written here instead of over the real ones, whose inventory grows and moves. They take
 * the three shapes the real packages have:
 *
 * - `cinder`: located through its manifest, with a family dependency whose components sit in
 *   another package (`alpha`, `beta`, and `family-thing` from the family),
 * - `chat`: a fixed list of component names, each with a stylesheet sidecar (`gamma`, `gamma-panel`),
 * - `editor`: a fixed list, with a sidecar only where one exists on disk (`delta` has it, `epsilon`
 *   has none).
 *
 * This is the one module a shell test may reach package names and layouts through: the guard in
 * `scripts/shell-test-sources.test.ts` fails a shell test that names a real package's source itself.
 * The repository is written under the playground's ignored `.tmp/` so Bun resolves `svelte` from
 * the playground's own dependencies when a test builds a page from it.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { renderManifest } from '@lostgradient/component-tooling/scripts/generate-manifest.ts';

import {
  createCinderComponentSource,
  createPackageComponentSource,
  examplePath,
  overrideComponentSources,
  type ComponentSource,
} from './component-sources.ts';
import { invalidateDiscoveryCache } from './discover.ts';
import { PLAYGROUND_TEMP_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';

/** The components each synthetic source owns, by the source that owns them. */
export const SYNTHETIC_COMPONENTS = {
  cinder: ['alpha', 'beta'],
  family: ['family-thing'],
  chat: ['gamma', 'gamma-panel'],
  editor: ['delta', 'epsilon', 'zeta'],
} as const;

/** A synthetic component, by the name the playground routes it under. */
export const SYNTHETIC_COMPONENT_NAMES = [
  ...SYNTHETIC_COMPONENTS.cinder,
  ...SYNTHETIC_COMPONENTS.family,
  ...SYNTHETIC_COMPONENTS.chat,
  ...SYNTHETIC_COMPONENTS.editor,
].toSorted();

/** The package name the synthetic Chat-shaped source imports its components from. */
const SYNTHETIC_CHAT_PACKAGE_NAME = '@lostgradient/chat';

export type SyntheticSources = {
  /** The repository the synthetic packages are written into. */
  repositoryRoot: string;
  cinder: ComponentSource;
  chat: ComponentSource;
  editor: ComponentSource;
  /** The three sources, in the order the playground lists packages. */
  sources: readonly ComponentSource[];
  /** The directory of the core package, which holds the family dependency. */
  coreRoot: string;
  /** The directory of the family package whose components core's manifest lists. */
  familyRoot: string;
  /** Remove the repository. */
  dispose(): void;
};

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function metadata(purpose: string): string {
  return JSON.stringify({
    category: 'layout',
    status: 'stable',
    purpose,
    tags: ['fixture'],
    useWhen: ['Testing the playground shell.'],
    avoidWhen: [{ reason: 'Building a real interface.' }],
    related: [],
  });
}

function pascal(name: string): string {
  return name
    .split('-')
    .map((segment) => `${segment[0]!.toUpperCase()}${segment.slice(1)}`)
    .join('');
}

type ComponentOptions = {
  /** Write `<name>/<name>.css`. */
  sidecar: boolean;
  /** The examples the component carries. */
  examples: readonly string[];
  /** A sibling component whose README this one links to. */
  linksTo?: string;
  /** The default the generated schema gives `count`, which the Svelte source gives none. */
  schemaCountDefault?: number;
  /** The generated schema marks the component compound: it lists a prop the analyzer skips. */
  compound?: boolean;
  /** A direct fixture, `<name>-fixtures.ts`, and a host fixture over `<name>.fixture.svelte`. */
  fixtures?: boolean;
  /** Import `./baseline.css`, a stylesheet that is not the component's own sidecar. */
  baseline?: boolean;
  /** Render another component through a relative import of its implementation. */
  embeds?: { name: string; path: string };
};

/** One component directory: its implementation, types, metadata, README, examples and artifacts. */
function writeComponent(
  componentsRoot: string,
  metadataRoot: string,
  name: string,
  options: ComponentOptions,
): void {
  const directory = join(componentsRoot, name);
  const exportName = pascal(name);
  write(
    join(directory, `${name}.svelte`),
    `<script lang="ts" module>
  export type { ${exportName}Props } from './${name}.types.ts';
</script>

<script lang="ts">${options.baseline === true ? "\n  import './baseline.css';" : ''}${
      options.embeds === undefined
        ? ''
        : `\n  import ${pascal(options.embeds.name)} from '${options.embeds.path}';`
    }
  import type { ${exportName}Props } from './${name}.types.ts';

  let { label = '${exportName}', count }: ${exportName}Props = $props();
</script>

<div class="cinder-${name}" data-synthetic-component="${name}" data-count={count}>{label}</div>${
      options.embeds === undefined ? '' : `\n<${pascal(options.embeds.name)} />`
    }
`,
  );
  if (options.baseline === true)
    write(join(directory, 'baseline.css'), '.baseline { margin: 0; }\n');
  write(
    join(directory, `${name}.types.ts`),
    `export type ${exportName}Props = {\n  /** The text the component shows. */\n  label?: string;\n  /** How many to show. */\n  count?: number;\n};\n`,
  );
  write(join(directory, `${name}.meta.json`), metadata(`The synthetic ${name} component.`));
  write(
    join(directory, 'README.md'),
    `# ${exportName}\n\nThe synthetic ${name} component, which exists only for the shell's tests.\n\n## Usage\n\n\`\`\`svelte\n<${exportName} label="Hello" />\n\`\`\`\n${
      options.linksTo === undefined
        ? ''
        : `\nSee also [${pascal(options.linksTo)}](../${options.linksTo}/README.md).\n`
    }`,
  );
  if (options.sidecar)
    write(join(directory, `${name}.css`), `.cinder-${name} { color: inherit; }\n`);
  for (const [index, example] of options.examples.entries()) {
    write(
      join(directory, 'examples', `${example}.example.svelte`),
      `<script lang="ts" module>
  export const title = '${exportName} ${example}';
  export const description = 'The ${example} example of the synthetic ${name} component.';${
    index === 0 ? '\n  export const featured = true;' : ''
  }
</script>

<script lang="ts">
  import ${exportName} from '../${name}.svelte';
</script>

<${exportName} label="${example}" />
`,
    );
  }
  write(
    join(metadataRoot, name, 'schema.json'),
    JSON.stringify({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        label: { type: 'string', description: 'The text the component shows.' },
        count: {
          type: 'number',
          description: 'How many to show.',
          ...(options.schemaCountDefault === undefined
            ? {}
            : { default: options.schemaCountDefault }),
        },
      },
      ...(options.compound === true
        ? {
            metadata: {
              unsupportedProps: [
                { name: 'children', required: true, reason: 'function-or-snippet' },
              ],
            },
          }
        : {}),
    }),
  );
  if (options.fixtures === true) {
    write(
      join(directory, `${name}-fixtures.ts`),
      `export default [
  { name: 'disabled', props: { label: 'Disabled value' } },
  { name: 'overview', host: './${name}.fixture.svelte', props: { label: 'Project sections' } },
];
`,
    );
    write(
      join(directory, `${name}.fixture.svelte`),
      `<script lang="ts">
  import ${exportName} from './${name}.svelte';

  let { label = 'Project sections' }: { label?: string } = $props();
</script>

<${exportName} {label} />
`,
    );
  }
  write(join(metadataRoot, name, 'variables.json'), JSON.stringify({ variables: [] }));
  let owner = directory;
  while (!existsSync(join(owner, 'package.json'))) {
    const parent = dirname(owner);
    if (parent === owner) throw new Error(`No package for ${directory}`);
    owner = parent;
  }
  const ownerName = (
    JSON.parse(readFileSync(join(owner, 'package.json'), 'utf8')) as { name: string }
  ).name;
  const factsPath = join(owner, '.metadata', 'component-facts.json');
  const facts: Record<string, unknown> = existsSync(factsPath)
    ? (JSON.parse(readFileSync(factsPath, 'utf8')) as Record<string, unknown>)
    : {};
  facts[name] = {
    playground: {
      name: exportName,
      kebabName: name,
      file: relative(REPOSITORY_ROOT, join(directory, `${name}.svelte`))
        .split(sep)
        .join('/'),
      importPath: metadataRoot !== join(owner, '.metadata') ? '@lostgradient/cinder' : ownerName,
      props: [
        {
          name: 'label',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
          defaultValue: exportName,
          description: 'The text the component shows.',
        },
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: true,
          ...(options.schemaCountDefault === undefined
            ? {}
            : { defaultValue: options.schemaCountDefault }),
          description: 'How many to show.',
        },
      ],
      ...(options.compound === true ? { isCompound: true } : {}),
    },
  };
  write(factsPath, JSON.stringify(facts));
}

function writePackage(
  root: string,
  name: string,
  components: readonly string[],
  dependencies: Record<string, string> = {},
): void {
  // The package declares its components: the manifest generator reads no directory tree.
  write(
    join(root, 'package.json'),
    JSON.stringify({
      name,
      type: 'module',
      exports: { '.': './src/index.ts' },
      dependencies,
      components,
    }),
  );
  write(join(root, 'src', 'index.ts'), 'export {};\n');
  write(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ESNext',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
      },
      include: ['src/**/*'],
    }),
  );
}

/**
 * Write the three synthetic packages into a fresh repository under the playground's `.tmp/`, and
 * the sources over them. Nothing is substituted yet: see {@link useSyntheticSources}.
 */
export async function createSyntheticSources(): Promise<SyntheticSources> {
  const temporaryRoot = PLAYGROUND_TEMP_ROOT;
  mkdirSync(temporaryRoot, { recursive: true });
  const repositoryRoot = realpathSync(mkdtempSync(join(temporaryRoot, 'synthetic-sources-')));

  const coreRoot = join(repositoryRoot, 'components', 'core');
  const familyRoot = join(repositoryRoot, 'components', 'family');
  const chatRoot = join(repositoryRoot, 'components', 'chat');
  const editorRoot = join(repositoryRoot, 'components', 'editor');

  writePackage(coreRoot, '@lostgradient/cinder', SYNTHETIC_COMPONENTS.cinder, {
    '@lostgradient/family': 'workspace:*',
  });
  writePackage(familyRoot, '@lostgradient/family', SYNTHETIC_COMPONENTS.family);
  writePackage(chatRoot, SYNTHETIC_CHAT_PACKAGE_NAME, SYNTHETIC_COMPONENTS.chat);
  writePackage(editorRoot, '@lostgradient/editor', SYNTHETIC_COMPONENTS.editor);
  mkdirSync(join(coreRoot, 'node_modules', '@lostgradient'), { recursive: true });
  symlinkSync(familyRoot, join(coreRoot, 'node_modules', '@lostgradient', 'family'));

  const coreComponents = join(coreRoot, 'src', 'components');
  writeComponent(coreComponents, join(coreRoot, '.metadata'), 'alpha', {
    sidecar: true,
    examples: ['basic', 'second'],
    linksTo: 'beta',
    schemaCountDefault: 5,
    fixtures: true,
    embeds: { name: 'beta', path: '../beta/beta.svelte' },
  });
  writeComponent(coreComponents, join(coreRoot, '.metadata'), 'beta', {
    sidecar: false,
    examples: ['basic'],
    compound: true,
    fixtures: true,
    embeds: {
      name: 'family-thing',
      path: '../../../../family/src/components/family-thing/family-thing.svelte',
    },
  });
  writeComponent(
    join(familyRoot, 'src', 'components'),
    join(coreRoot, '.metadata'),
    'family-thing',
    { sidecar: true, examples: ['basic'] },
  );
  const chatComponents = join(chatRoot, 'src', 'lib', 'components');
  writeComponent(chatComponents, join(chatRoot, '.metadata'), 'gamma', {
    sidecar: true,
    examples: ['basic'],
    linksTo: 'gamma-panel',
  });
  writeComponent(chatComponents, join(chatRoot, '.metadata'), 'gamma-panel', {
    sidecar: true,
    examples: [],
  });
  const editorComponents = join(editorRoot, 'src', 'lib', 'components');
  writeComponent(editorComponents, join(editorRoot, '.metadata'), 'delta', {
    sidecar: true,
    examples: ['basic'],
    baseline: true,
  });
  writeComponent(editorComponents, join(editorRoot, '.metadata'), 'epsilon', {
    sidecar: false,
    examples: ['basic'],
    embeds: { name: 'delta', path: '../delta/delta.svelte' },
  });
  writeComponent(editorComponents, join(editorRoot, '.metadata'), 'zeta', {
    sidecar: false,
    examples: ['basic'],
  });

  write(
    join(coreRoot, '.metadata', 'components.json'),
    await renderManifest(coreRoot, { repositoryRoot, includeFamilies: true }),
  );
  write(
    join(chatRoot, '.metadata', 'components.json'),
    await renderManifest(chatRoot, { repositoryRoot }),
  );
  write(
    join(editorRoot, '.metadata', 'components.json'),
    await renderManifest(editorRoot, { repositoryRoot }),
  );

  const cinder = createCinderComponentSource(coreRoot);
  const chat = createPackageComponentSource({
    id: 'chat',
    packageName: SYNTHETIC_CHAT_PACKAGE_NAME,
    packageRoot: chatRoot,
    componentNames: SYNTHETIC_COMPONENTS.chat,
    stylesheet: 'always',
  });
  const editor = createPackageComponentSource({
    id: 'editor',
    packageName: '@lostgradient/editor',
    packageRoot: editorRoot,
    componentNames: SYNTHETIC_COMPONENTS.editor,
    stylesheet: 'when-present',
  });
  return {
    repositoryRoot,
    cinder,
    chat,
    editor,
    sources: [cinder, chat, editor],
    coreRoot,
    familyRoot,
    dispose: () => rmSync(repositoryRoot, { recursive: true, force: true }),
  };
}

/**
 * Make the synthetic sources the packages the playground documents, until the returned function
 * runs. Discovery forgets what it scanned before, and again when the sources are restored, so a
 * test file that follows scans its own.
 */
export async function useSyntheticSources(): Promise<{
  synthetic: SyntheticSources;
  restore(): void;
}> {
  const synthetic = await createSyntheticSources();
  const restoreSources = overrideComponentSources(synthetic.sources);
  invalidateDiscoveryCache();
  return {
    synthetic,
    restore() {
      restoreSources();
      invalidateDiscoveryCache();
      synthetic.dispose();
    },
  };
}

/**
 * Run `run` with `files` written under the source's components root, then put every file back as
 * it was (or remove it, when it did not exist). A test that needs a component to import something
 * the shared fixtures do not use calls this, so the other tests still see the shared fixtures.
 */
export function withSourceFiles<Result>(
  source: ComponentSource,
  files: Readonly<Record<string, string>>,
  run: () => Result,
): Result {
  const previous = new Map<string, string | null>();
  for (const [relativePath, content] of Object.entries(files)) {
    const path = join(source.componentsRoot, relativePath);
    previous.set(path, existsSync(path) ? readFileSync(path, 'utf8') : null);
    write(path, content);
  }
  const restore = (): void => {
    for (const [path, content] of previous) {
      if (content === null) rmSync(path, { force: true });
      else writeFileSync(path, content);
    }
  };
  let result: Result;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }
  // An asynchronous run keeps the files until it settles.
  if (result instanceof Promise) return result.finally(restore) as Result;
  restore();
  return result;
}

/**
 * Add an example to a synthetic Cinder component that imports the named components from the
 * package root, the way a real Cinder example does. The page bundle would resolve that import to
 * the real package, so only a test that reads stylesheets, and never builds a page, may call this.
 */
export function writeBarrelImportExample(
  source: ComponentSource,
  componentName: string,
  scenario: string,
  importedExportNames: readonly string[],
  importedFrom: ComponentSource = source,
): void {
  write(
    examplePath(source, componentName, scenario),
    `<script lang="ts">\n  import { ${importedExportNames.join(', ')} } from '${importedFrom.packageName}';\n</script>\n`,
  );
}
