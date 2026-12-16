/**
 * Locations the design-system build reads from and writes to, resolved from this file so the
 * build runs the same from any working directory and any worktree.
 */

import { join, relative, resolve, sep } from 'node:path';

import {
  cinderExampleRoots,
  familyPackageRoots,
} from '@lostgradient/component-tooling/scripts/lib/component-families.ts';

/** The repository root. */
export const repositoryRoot = resolve(import.meta.dir, '../../../..');
/** The Cinder workspace. */
export const cinderRoot = join(repositoryRoot, 'components/core');
/** The editor workspace, whose components the design system documents and bundles with Cinder's. */
export const editorRoot = join(repositoryRoot, 'components/editor');
/** The playground workspace, whose toolchain bundles the previews. */
export const playgroundRoot = join(repositoryRoot, 'applications/playground');
/** The design-system build's checked-in assets: the brand book, the recipe and the cover card. */
export const assetsRoot = join(import.meta.dir, 'assets');
/** The archetype pages and their shared layout, under the assets. */
export const archetypesRoot = join(assetsRoot, 'archetypes');
/** The default output directory; the publishable folder is its `project/` child. */
export const defaultOutputRoot = join(repositoryRoot, 'tmp/cinder-design-system/out');

/**
 * The repository-relative components roots of Cinder: its own and each family dependency's, which
 * core's manifest lists components from.
 */
const cinderComponentRoots = [
  'components/core/src/components',
  ...familyPackageRoots(cinderRoot).map(
    (root) => `${relative(repositoryRoot, root).split(sep).join('/')}/src/components`,
  ),
];

/**
 * The absolute directories holding Cinder's `<component>/examples/` folders: the examples
 * workspace's `src/components`.
 */
export const cinderExampleDirectories = cinderExampleRoots(cinderRoot);

/** The repository-relative source paths `tokens.json` records in its `meta`. */
export const sourcePaths = {
  tokens: [
    'components/tokens/src/tokens/resolved/light.json',
    'components/tokens/src/tokens/resolved/dark.json',
  ],
  styles: ['components/core/src/styles/all.css'],
  // Each package's manifest is built from the authored `<name>.meta.json` under these.
  components: [...cinderComponentRoots, 'components/editor/src/lib/components'],
  // Each component's `*.example.svelte` files sit in an `examples/` folder: Cinder's in the
  // examples workspace, the editor's beside its components.
  examples: [
    ...cinderExampleDirectories.map((root) => relative(repositoryRoot, root).split(sep).join('/')),
    'components/editor/src/lib/components',
  ],
};
