import { describe, expect, test } from 'bun:test';

import { TokenKnowledge, hasTokenWord } from './token-knowledge.ts';
import { projectTokens } from './token-projection.ts';

const entry = (path: string, overrides: Record<string, unknown> = {}) => ({
  path,
  cssProperty: `--cinder-${path.replaceAll('.', '-')}`,
  category: 'color',
  public: true,
  deprecated: false,
  description: `The ${path} token.`,
  ...overrides,
});

describe('projectTokens', () => {
  const document = projectTokens(
    [
      entry('surface.raised'),
      entry('accent.text'),
      entry('old.thing', { deprecated: true }),
      entry('hidden.thing', { public: false }),
      entry('button.height', { component: 'button', description: undefined }),
    ],
    { '--cinder-accent-text': 'indigo', '--cinder-surface-raised': 'white' },
    { '--cinder-accent-text': 'periwinkle' },
    new Map([['--cinder-accent-text', ['button', 'input']]]),
  );

  test('lists the public tokens that are not deprecated, by custom property', () => {
    expect(document.tokens.map((token) => token.name)).toEqual([
      '--cinder-accent-text',
      '--cinder-button-height',
      '--cinder-surface-raised',
    ]);
  });

  test('carries each token’s light and dark values, and null for a theme with none', () => {
    const [accent, , surface] = document.tokens;
    expect(accent).toMatchObject({ light: 'indigo', dark: 'periwinkle', namespace: 'accent' });
    expect(surface).toMatchObject({ light: 'white', dark: null });
  });

  test('lists each namespace once, sorted', () => {
    expect(document.namespaces).toEqual(['accent', 'button', 'surface']);
  });

  test('lists the components that read a token, and none for a token nothing reads', () => {
    const [accent, button] = document.tokens;
    expect(accent?.readBy).toEqual(['button', 'input']);
    expect(button?.readBy).toEqual([]);
  });
});

describe('the resolved values of a token', () => {
  const resolvedLight = (values: Record<string, string>, name: string) =>
    projectTokens(
      [entry(name.replace('--cinder-', '').replaceAll('-', '.'))],
      values,
      {},
      new Map(),
    ).tokens[0]?.resolved.light;

  test('converts rem to px at a 16px root, so the smallest text reads 12px', () => {
    expect(resolvedLight({ '--cinder-text-xs': '0.75rem' }, '--cinder-text-xs')).toBe('12px');
    expect(resolvedLight({ '--cinder-space-5': '1.25rem' }, '--cinder-space-5')).toBe('20px');
    expect(resolvedLight({ '--cinder-space-0': '-0.5rem' }, '--cinder-space-0')).toBe('-8px');
  });

  test('follows a var() chain to its final value, whatever its depth', () => {
    const values = {
      '--cinder-control-background-disabled': 'var(--cinder-surface-inset)',
      '--cinder-surface-inset': 'var(--cinder-neutral-92)',
      '--cinder-neutral-92': 'oklch(92.5% 0.005 265)',
    };
    expect(resolvedLight(values, '--cinder-control-background-disabled')).toBe(
      'oklch(92.5% 0.005 265)',
    );
  });

  test('follows a var() nested in a function, and uses a fallback for a name the theme lacks', () => {
    const values = {
      '--cinder-accent-background': 'color-mix(in oklch, var(--cinder-accent-solid), white 12%)',
      '--cinder-accent-solid': 'oklch(50% 0.2 270)',
      '--cinder-gap': 'calc(var(--cinder-space-2) + var(--cinder-missing, 0.25rem))',
      '--cinder-space-2': '0.5rem',
    };
    expect(resolvedLight(values, '--cinder-accent-background')).toBe(
      'color-mix(in oklch, oklch(50% 0.2 270), white 12%)',
    );
    expect(resolvedLight(values, '--cinder-gap')).toBe('calc(8px + 4px)');
  });

  test('leaves a name nothing defines as written, and survives a cycle', () => {
    expect(resolvedLight({ '--cinder-a': 'var(--cinder-nowhere)' }, '--cinder-a')).toBe(
      'var(--cinder-nowhere)',
    );
    const cycle = { '--cinder-a': 'var(--cinder-b)', '--cinder-b': 'var(--cinder-a)' };
    expect(typeof resolvedLight(cycle, '--cinder-a')).toBe('string');
  });

  test('is null for a theme that holds no value, and keeps the value as written beside it', () => {
    const token = projectTokens(
      [entry('text.xs')],
      { '--cinder-text-xs': '0.75rem' },
      {},
      new Map(),
    ).tokens[0];
    expect(token).toMatchObject({
      light: '0.75rem',
      dark: null,
      resolved: { light: '12px', dark: null },
    });
  });
});

describe('TokenKnowledge', () => {
  const knowledge = new TokenKnowledge(
    projectTokens(
      [
        entry('text.muted', { description: 'Secondary text on a surface.' }),
        entry('surface.raised', { description: 'A lifted surface.' }),
        entry('surface.inset', { description: 'A well, set below text.' }),
      ],
      {},
      {},
      new Map(),
    ),
  );

  test('needs every word of the query, and ranks a word in the name above one in the description', () => {
    expect(knowledge.search('surface').tokens.map((token) => token.name)).toEqual([
      '--cinder-surface-inset',
      '--cinder-surface-raised',
      '--cinder-text-muted',
    ]);
    expect(knowledge.search('text well').tokens.map((token) => token.name)).toEqual([
      '--cinder-surface-inset',
    ]);
  });

  test('falls back to the tokens that match some of the words, the most words first, when none matches them all', () => {
    expect(knowledge.search('surface well zebra').tokens.map((token) => token.name)).toEqual([
      '--cinder-surface-inset',
      '--cinder-surface-raised',
      '--cinder-text-muted',
    ]);
    expect(knowledge.search('surface well zebra').total).toBe(3);
  });

  test('skips filler words, so a sentence about nothing here finds nothing', () => {
    expect(knowledge.search('between the of')).toEqual({ tokens: [], total: 0 });
    expect(knowledge.search('zebra between the')).toEqual({ tokens: [], total: 0 });
  });

  test('puts an exact custom property name first', () => {
    expect(knowledge.search('--cinder-text-muted').tokens[0]?.name).toBe('--cinder-text-muted');
  });

  test('cuts the list at the limit and still counts every match', () => {
    const found = knowledge.search('surface', { limit: 1 });
    expect(found.tokens).toHaveLength(1);
    expect(found.total).toBe(3);
  });

  test('keeps to a namespace, and is empty when nothing in it matches', () => {
    expect(knowledge.search('surface', { namespace: 'text' }).tokens.map((t) => t.name)).toEqual([
      '--cinder-text-muted',
    ]);
    expect(knowledge.search('raised', { namespace: 'text' })).toEqual({ tokens: [], total: 0 });
  });

  test('a query of punctuation holds no word', () => {
    expect(hasTokenWord('--')).toBe(false);
    expect(hasTokenWord('--a')).toBe(true);
  });
});
