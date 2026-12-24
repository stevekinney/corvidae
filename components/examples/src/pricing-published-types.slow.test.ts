/**
 * PricingCard's and PricingComparison's declarations as an application that checks library types
 * reads them (COR-3566). Both take a `formAction` beside their other calls to action, and a union
 * like that once reached TS2590 only here, under `skipLibCheck: false` (COR-239), so the
 * declarations are emitted and compiled that way rather than type-checked from source.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

import { emitDts } from 'svelte2tsx';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const EXAMPLES = resolve(import.meta.dir, '..');
const COMPONENTS = resolve(EXAMPLES, '..');
const PACKAGES = ['pricing-card', 'pricing-comparison'];

const CONSUMER = `import type { ComponentProps } from 'svelte';
import PricingCard from './pricing-card/components/pricing-card/pricing-card.svelte';
import type { PricingCardProps } from './pricing-card/components/pricing-card/index.js';
import PricingComparison from './pricing-comparison/components/pricing-comparison/pricing-comparison.svelte';
import type {
  PricingComparisonCallToAction,
  PricingComparisonProps,
} from './pricing-comparison/components/pricing-comparison/index.js';

const base = { name: 'Pro', price: '$9', features: ['Projects'], callToActionLabel: 'Choose Pro' };
const formAction = { action: '/checkout', fields: { plan: 'pro' } };

export const card: ComponentProps<typeof PricingCard> = { ...base, formAction };
export const tracked: PricingCardProps = { ...base, formAction, onPlanSelect: () => {} };
export const linked: PricingCardProps = { ...base, href: '/checkout' };
export const pressed: PricingCardProps = { ...base, onPlanSelect: () => {} };
// @ts-expect-error formAction and href are two different calls to action
export const both: PricingCardProps = { ...base, formAction, href: '/checkout' };

export const link: PricingComparisonCallToAction = { label: 'Choose', href: '/checkout' };
export const form: PricingComparisonCallToAction = { label: 'Choose', formAction };
// @ts-expect-error a call to action takes one of href and formAction
export const either: PricingComparisonCallToAction = { label: 'Choose', href: '/a', formAction };
// @ts-expect-error a call to action needs one of href and formAction
export const neither: PricingComparisonCallToAction = { label: 'Choose' };

export const comparison: ComponentProps<typeof PricingComparison> = {
  caption: 'Plans',
  groups: [],
  tiers: [{ id: 'pro', name: 'Pro', price: '$9', callToAction: form }],
} satisfies PricingComparisonProps;
`;

let directory: string;
const temporaryDirectories: string[] = [];

/** A scratch directory in a package's own cache, so imports resolve from that package. */
async function temporaryDirectory(packageRoot: string): Promise<string> {
  const cache = join(packageRoot, 'node_modules', '.cache');
  await mkdir(cache, { recursive: true });
  const created = await mkdtemp(join(cache, 'pricing-published-types-'));
  temporaryDirectories.push(created);
  return created;
}

beforeAll(async () => {
  directory = await temporaryDirectory(EXAMPLES);
  let consumer = CONSUMER;
  for (const name of PACKAGES) {
    const declarations = await temporaryDirectory(join(COMPONENTS, name));
    await emitDts({
      libRoot: join(COMPONENTS, name, 'src'),
      declarationDir: declarations,
      svelteShimsPath: require.resolve('svelte2tsx/svelte-shims-v4.d.ts'),
      tsconfig: join(COMPONENTS, name, 'tsconfig.browser.json'),
    });
    consumer = consumer.replaceAll(`'./${name}/`, `'${declarations}/`);
  }
  await writeFile(join(directory, 'consumer.ts'), consumer);
  await writeFile(join(directory, 'ambient.d.ts'), "declare module '*.css' {}\n");
});

afterAll(async () => {
  await Promise.all(temporaryDirectories.map((path) => rm(path, { force: true, recursive: true })));
});

describe('the published pricing types', () => {
  test('compile under skipLibCheck: false with no TS2590', () => {
    const program = ts.createProgram(
      [join(directory, 'consumer.ts'), join(directory, 'ambient.d.ts')],
      {
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
        types: [],
      },
    );
    const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) => ({
      code: diagnostic.code,
      file: diagnostic.file?.fileName,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    }));
    expect(diagnostics).toEqual([]);
  });
});
