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
