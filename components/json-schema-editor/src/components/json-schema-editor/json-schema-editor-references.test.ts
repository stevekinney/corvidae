import { describe, expect, test } from 'bun:test';

import { localDefinitions, matchesLocalDefinition } from './json-schema-editor-references.ts';

describe('local schema references', () => {
  test('offers both definition keywords and escapes JSON Pointer segments', () => {
    expect(localDefinitions({ $defs: { 'a/b~c': {} }, definitions: { 'Old name': {} } })).toEqual([
      { label: 'a/b~c', value: '#/$defs/a~1b~0c' },
      { label: 'Old name', value: '#/definitions/Old%20name' },
    ]);
  });

  test('matches either the name or pointer and rejects unrelated text', () => {
    const option = { label: 'Region', value: '#/$defs/Region' };
    expect(matchesLocalDefinition(option, 'region')).toBe(true);
    expect(matchesLocalDefinition(option, '#/$defs/')).toBe(true);
    expect(matchesLocalDefinition(option, 'missing')).toBe(false);
  });
});
