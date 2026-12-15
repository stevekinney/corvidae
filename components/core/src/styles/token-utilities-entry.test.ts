import { expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const STYLES_DIRECTORY = import.meta.dir;
const SPECIFIER_PATTERN = /@import\s+'(@lostgradient\/tokens\/[^']+)'\s*;/u;

test('@lostgradient/cinder/utilities.css resolves to a stylesheet that reaches the tokens workspace by its package specifier', () => {
  const entry = realpathSync(
    Bun.resolveSync('@lostgradient/cinder/utilities.css', STYLES_DIRECTORY),
  );
  const specifier = SPECIFIER_PATTERN.exec(readFileSync(entry, 'utf8'))?.[1];
  expect(specifier).toBeDefined();

  const stylesheet = realpathSync(Bun.resolveSync(specifier as string, dirname(entry)));
  expect(stylesheet).toBe(
    realpathSync(Bun.resolveSync('@lostgradient/tokens/utilities.css', STYLES_DIRECTORY)),
  );
  expect(stylesheet).toBe(
    realpathSync(
      join(STYLES_DIRECTORY, '..', '..', '..', 'tokens', 'src', 'styles', 'token-utilities.css'),
    ),
  );
});
