import ts from 'typescript';

/** Split independently mounted cases while keeping their Playwright titles and assertions. */
export function splitA11yRegressions(source: string): Map<string, string> {
  const file = ts.createSourceFile(
    'a11y-regressions.playwright.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const declarations = new Map<string, string>();
  let suite: ts.ArrowFunction | undefined;
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      declarations.set(statement.name.text, statement.getText(file));
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          declarations.set(declaration.name.text, statement.getText(file));
      }
    }
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression))
      continue;
    const call = statement.expression;
    if (call.expression.getText(file) !== 'test.describe') continue;
    const callback = call.arguments[1];
    if (callback && ts.isArrowFunction(callback)) suite = callback;
  }
  if (!suite || !ts.isBlock(suite.body))
    throw new Error('The a11y regression suite changed shape.');

  const grouped = new Map<string, string[]>();
  for (const statement of suite.body.statements) {
    const text = statement.getText(file);
    const matches = [...text.matchAll(/\bgetEntry\(\s*['"]([^'"]+)['"]\s*\)/g)];
    const slugs = new Set(matches.map((match) => match[1]!));
    if (slugs.size !== 1)
      throw new Error('Each a11y regression case must name exactly one fixture.');
    const slug = [...slugs][0]!;
    const cases = grouped.get(slug) ?? [];
    cases.push(text);
    grouped.set(slug, cases);
  }

  const result = new Map<string, string>();
  for (const [slug, cases] of grouped) {
    const body = cases.join('\n\n');
    const usesFixture = /\bgetFixture\(/.test(body);
    const usesAxe = /\b(?:runAxe|expectNoViolations)\(/.test(body);
    const imports = [
      'loadManifest',
      ...(usesAxe ? ['runAxe'] : []),
      'type ComponentEntry',
      ...(usesFixture ? ['type ManifestFixtureEntry'] : []),
    ];
    const names = ['entriesBySlug', 'getEntry'];
    for (const name of [
      'desktopViewport',
      'mobileViewport',
      'lightTheme',
      'getFixture',
      'expectNoViolations',
    ]) {
      if (new RegExp(`\\b${name}\\b`).test(body)) names.push(name);
    }
    const helpers = names.map((name) => {
      const declaration = declarations.get(name);
      if (!declaration) throw new Error(`Missing a11y regression helper ${name}.`);
      return declaration;
    });
    result.set(
      slug,
      [
        `import { ${imports.join(', ')} } from '@lostgradient/testing';`,
        "import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';",
        '',
        helpers.join('\n\n'),
        '',
        "test.describe('a11y regressions', () => {",
        body,
        '});',
        '',
      ].join('\n'),
    );
  }
  return result;
}
