import { appendFileSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import ts from 'typescript';

import { interfacePaths } from '../../chef/landing-plan.ts';
import { defaultRunner, type Runner } from '../../chef/process-runner.ts';
import { concreteFixtureSlugs, type EvidencePlan } from '../../chef/verification-plan.ts';
import { componentSlug } from './visual-diff.ts';

const applicationFixtures = 'scripts/browser-fixtures/src/app-fixture-declarations.ts';
const applicationFixturePath =
  /^(?:scripts\/browser-fixtures\/src\/fixtures\/|components\/(?:chat|editor|terminal)\/browser\/fixtures\/)([\w-]+)\.svelte$/;
const componentFixturePath =
  /^components\/(?:cinder\/src\/components|chat\/src\/lib\/components)\/([\w-]+)\/\1-fixtures\.ts$/;

function readGit(runner: Runner, args: string[], cwd?: string): string {
  const result = runner(['git', ...args], { cwd });
  if (result.code !== 0)
    throw new Error(`Could not read fixture comparison paths with git ${args[0]}`, {
      cause: result.stderr,
    });
  return result.stdout;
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
  const slugs = new Set<string>();
  for (const path of paths) {
    const component = componentFixturePath.exec(path)?.[1];
    if (component !== undefined) slugs.add(component);
    const host = applicationFixturePath.exec(path)?.[1];
    if (host !== undefined) applicationHosts.add(host);
  }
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
    throw new Error(`Missing application fixture declarations at ${sha}`);
  }
  return slugs;
}

/** Resolves the reviewed selector against each exact fixture tree and checks plan coverage. */
export function planFixtureComparison(
  base: string,
  head: string,
  components: string,
  plan: Pick<EvidencePlan, 'full_run_rules' | 'fixture_slugs'>,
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
  }
  const armComponentSlugs = {
    before: slugs.filter((slug) => baseline.has(slug)),
    after: slugs.filter((slug) => candidate.has(slug)),
  };
  if (
    (baseline.size > 0 && armComponentSlugs.before.length === baseline.size) ||
    (candidate.size > 0 && armComponentSlugs.after.length === candidate.size)
  )
    throw new Error('The full fixture suite requires the scheduled Main workflow.');
  const changed = readGit(runner, ['diff', '--name-only', '-z', '--no-renames', base, head])
    .split('\0')
    .filter(Boolean);
  const changedInterfacePaths = interfacePaths(changed).toSorted();
  const wildcard = plan.full_run_rules.some(({ rule }) => rule.includes('fixture slug'));
  const concrete = concreteFixtureSlugs(changed, available);
  const required = new Set(wildcard ? concrete : [...plan.fixture_slugs, ...concrete]);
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
  const [base, head] = Bun.argv.slice(2);
  const { COMPONENTS, GITHUB_OUTPUT, RUNNER_TEMP } = process.env;
  if (!base || !head || !COMPONENTS || !GITHUB_OUTPUT || !RUNNER_TEMP) {
    throw new Error(
      'Fixture comparison planning needs both revisions, components and workflow output.',
    );
  }
  const plan = JSON.parse(
    readFileSync(join(RUNNER_TEMP, 'evidence-plan.json'), 'utf8'),
  ) as EvidencePlan;
  const selection = planFixtureComparison(base, head, COMPONENTS, plan, defaultRunner);
  const { before, after } = selection.armComponentSlugs;
  appendFileSync(
    GITHUB_OUTPUT,
    `before_components=${before.join(',')}\nafter_components=${after.join(',')}\nselection=${JSON.stringify(selection)}\n`,
  );
}
