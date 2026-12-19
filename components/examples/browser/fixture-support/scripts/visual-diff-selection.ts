import { appendFileSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

import { parseFixtureFileStatic } from '@lostgradient/testing';
import ts from 'typescript';

import { identicalMoves } from '../../../../../scripts/chef/identical-moves.ts';
import { interfacePaths } from '../../../../../scripts/chef/landing-plan.ts';
import { defaultRunner, type Runner } from '../../../../../scripts/chef/process-runner.ts';
import {
  comparedFixtureSlugs,
  concreteFixtureSlugs,
  type EvidencePlan,
} from '../../../../../scripts/chef/verification-plan.ts';
import { sweepRendersComponent } from '../src/screenshot-sweep-scope.ts';
import { componentSlug } from './visual-diff.ts';

const applicationFixtures = 'testing/browser-fixtures/src/app-fixture-declarations.ts';
const applicationFixturePath =
  /^(?:testing\/browser-fixtures\/src\/fixtures\/|(?:components|packages)\/[^/]+\/browser\/fixtures\/)([\w-]+)\.svelte$/;
const packageDeclarationsPath =
  /^(?:components|packages)\/[^/]+\/browser\/fixture-declarations\.ts$/;
const componentFixturePath =
  /^components\/(?:[\w-]+\/src\/components|chat\/src\/lib\/components)\/([\w-]+)\/\1-fixtures\.ts$/;

function readGit(runner: Runner, args: string[], cwd?: string, input?: string): string {
  const result = runner(['git', ...args], { cwd, input });
  if (result.code !== 0)
    throw new Error(`Could not read fixture comparison paths with git ${args[0]}`, {
      cause: result.stderr,
    });
  return result.stdout;
}

function componentFixtureSlugs(
  runner: Runner,
  sha: string,
  paths: string[],
  cwd?: string,
): string[] {
  if (paths.length === 0) return [];

  // Read the declarations together. The batch lengths are bytes, including for non-ASCII source.
  const input = paths.map((path) => `${sha}:${path}\n`).join('');
  const output = Buffer.from(readGit(runner, ['cat-file', '--batch'], cwd, input));
  const slugs: string[] = [];
  let offset = 0;
  for (const path of paths) {
    const newline = output.indexOf(10, offset);
    const header = newline < 0 ? '' : output.toString('utf8', offset, newline);
    const match = /^[a-f0-9]+ blob (\d+)$/.exec(header);
    const end = newline + 1 + Number(match?.[1]);
    if (!match || output[end] !== 10)
      throw new Error(`Could not read fixture declaration ${path} at ${sha}`);

    const parsed = parseFixtureFileStatic(path, output.toString('utf8', newline + 1, end));
    if (parsed.kind === 'violations')
      throw new Error(
        `Invalid fixture declaration ${path} at ${sha}: ${parsed.violations.join('\n')}`,
      );
    if (parsed.kind === 'entry') slugs.push(parsed.entry.componentName);
    offset = end + 1;
  }
  if (offset !== output.length)
    throw new Error(`Unexpected Git batch output for fixture declarations at ${sha}`);
  return slugs;
}

function applicationFixtureNames(
  path: string,
  name: string,
  read: (path: string) => string,
  allowSpreads: boolean,
): string[] {
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
  const declarations = source.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations]);
  let value = declarations.find((entry) => entry.name.getText(source) === name)?.initializer;
  while (value && (ts.isSatisfiesExpression(value) || ts.isAsExpression(value)))
    value = value.expression;
  if (!value || !ts.isObjectLiteralExpression(value))
    throw new Error(`Cannot read ${name} fixture declarations in ${path}`);

  const imports = new Map<string, { path: string; name: string }>();
  if (allowSpreads) {
    for (const statement of source.statements.filter(ts.isImportDeclaration)) {
      const { moduleSpecifier, importClause } = statement;
      const bindings = importClause?.namedBindings;
      if (!ts.isStringLiteral(moduleSpecifier) || !bindings || !ts.isNamedImports(bindings))
        continue;
      if (!moduleSpecifier.text.startsWith('.') || !moduleSpecifier.text.endsWith('.ts')) continue;
      for (const entry of bindings.elements) {
        imports.set(entry.name.text, {
          path: posix.join(posix.dirname(path), moduleSpecifier.text),
          name: entry.propertyName?.text ?? entry.name.text,
        });
      }
    }
  }
  return value.properties.flatMap((property) => {
    if (ts.isPropertyAssignment(property)) {
      if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
        return [property.name.text];
    }
    if (ts.isSpreadAssignment(property) && ts.isIdentifier(property.expression)) {
      const imported = imports.get(property.expression.text);
      if (imported) return applicationFixtureNames(imported.path, imported.name, read, false);
    }
    throw new Error(`Unsupported ${name} fixture declaration in ${path}`);
  });
}

/** Reads the fixture declarations from a Git revision without executing its source. */
export function fixtureSlugsAtRevision(
  runner: Runner,
  sha: string,
  cwd?: string,
): ReadonlySet<string> {
  const paths = new Set(
    readGit(runner, ['ls-tree', '-r', '--name-only', '-z', sha], cwd).split('\0'),
  );
  const applicationHosts = new Set<string>();
  const componentPaths: string[] = [];
  for (const path of paths) {
    if (componentFixturePath.test(path)) componentPaths.push(path);
    const host = applicationFixturePath.exec(path)?.[1];
    if (host !== undefined) applicationHosts.add(host);
  }
  const slugs = new Set(componentFixtureSlugs(runner, sha, componentPaths, cwd));
  if (paths.has(applicationFixtures)) {
    const read = (path: string) => {
      if (!paths.has(path)) throw new Error(`Missing fixture declaration file ${path} at ${sha}`);
      return readGit(runner, ['show', `${sha}:${path}`], cwd);
    };
    for (const name of applicationFixtureNames(
      applicationFixtures,
      'appFixtureDeclarations',
      read,
      true,
    )) {
      if (!applicationHosts.has(name))
        throw new Error(`Missing application fixture host ${name} at ${sha}`);
      slugs.add(name);
    }
  } else if (applicationHosts.size > 0) {
    const declarations = [...paths].filter((path) => packageDeclarationsPath.test(path));
    if (declarations.length === 0)
      throw new Error(`Missing application fixture declarations at ${sha}`);
    const sources = new Map<string, string>();
    const read = (path: string) => {
      if (!paths.has(path)) throw new Error(`Missing fixture declaration file ${path} at ${sha}`);
      if (!sources.has(path)) sources.set(path, readGit(runner, ['show', `${sha}:${path}`], cwd));
      return sources.get(path)!;
    };
    for (const path of declarations) {
      const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
      for (const statement of source.statements) {
        if (
          !ts.isVariableStatement(statement) ||
          !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        )
          continue;
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          for (const name of applicationFixtureNames(path, declaration.name.text, read, false)) {
            if (!applicationHosts.has(name))
              throw new Error(`Missing application fixture host ${name} at ${sha}`);
            slugs.add(name);
          }
        }
      }
    }
  }
  return slugs;
}

/** Resolves the reviewed selector against each exact fixture tree and checks plan coverage. */
export function planFixtureComparison(
  base: string,
  head: string,
  components: string,
  plan: Pick<EvidencePlan, 'full_run_rules'>,
  runner: Runner,
) {
  const slugs = [
    ...new Set(components.split(',').map((slug) => componentSlug.parse(slug))),
  ].toSorted();
  const baseline = fixtureSlugsAtRevision(runner, base);
  const candidate = fixtureSlugsAtRevision(runner, head);
  const available = new Set([...baseline, ...candidate]);
  for (const slug of slugs) {
    if (!available.has(slug)) throw new Error(`Unknown fixture component ${slug}`);
    if (!sweepRendersComponent(slug))
      throw new Error(`The fixture sweep renders no images for ${slug}; it captures its own.`);
  }
  const armComponentSlugs = {
    before: slugs.filter((slug) => baseline.has(slug)),
    after: slugs.filter((slug) => candidate.has(slug)),
  };
  const swept = (slugsAtRevision: ReadonlySet<string>) =>
    [...slugsAtRevision].filter(sweepRendersComponent).length;
  if (
    (swept(baseline) > 0 && armComponentSlugs.before.length === swept(baseline)) ||
    (swept(candidate) > 0 && armComponentSlugs.after.length === swept(candidate))
  )
    throw new Error('The full fixture suite requires the scheduled Main workflow.');
  // A file identical to one removed at the merge base asks for no fixture witness (owner decision,
  // 2026-12-13), the rule the landing gate applies to the same diff.
  const moves = identicalMoves(runner, process.cwd(), base, head);
  if (typeof moves === 'string') throw new Error(moves);
  const changed = readGit(runner, ['diff', '--name-only', '-z', '--no-renames', base, head])
    .split('\0')
    .filter((path) => path !== '' && !moves.has(path));
  const changedInterfacePaths = interfacePaths(changed).toSorted();
  const wildcard = plan.full_run_rules.some(({ rule }) => rule.includes('fixture slug'));
  // The plan's own slugs came from every changed path, a moved one included, so plan from the
  // move-narrowed paths the gate checks instead.
  const required = new Set(comparedFixtureSlugs(changed, available, wildcard));
  const shared = changedInterfacePaths.some(
    (path) =>
      path.startsWith('components/') && concreteFixtureSlugs([path], available).length === 0,
  );
  if ([...required].some((slug) => !slugs.includes(slug))) {
    throw new Error(`Fixture selection must include ${[...required].toSorted().join(', ')}`);
  }
  if (!shared && required.size > 0 && slugs.some((slug) => !required.has(slug))) {
    throw new Error('Fixture selection contains components outside the evidence plan.');
  }
  return {
    changedInterfacePaths,
    selectedSpecifications: [],
    fixtureComponentSlugs: slugs,
    armComponentSlugs,
  };
}

if (import.meta.main) {
  const [base, head, components, planPath, outputPath] = Bun.argv.slice(2);
  if (!base || !head || !components || !planPath || !outputPath) {
    throw new Error(
      'Fixture comparison planning needs both revisions, components, a plan path and an output path.',
    );
  }
  const plan = JSON.parse(readFileSync(planPath, 'utf8')) as EvidencePlan;
  const selection = planFixtureComparison(base, head, components, plan, defaultRunner);
  const { before, after } = selection.armComponentSlugs;
  appendFileSync(
    outputPath,
    `before_components=${before.join(',')}\nafter_components=${after.join(',')}\nselection=${JSON.stringify(selection)}\n`,
  );
}
