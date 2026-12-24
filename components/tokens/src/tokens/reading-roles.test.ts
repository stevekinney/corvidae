/**
 * Every type role's size is a `rem` length, so it follows the reader's font size, and none is
 * below 12px (COR-3471).
 */

import { describe, expect, test } from 'bun:test';

import foundation from './sets/foundation.tokens.json';
import semantic from './sets/semantic.tokens.json';

type Node = { [key: string]: unknown };

const SMALLEST_ROLE_REM = 0.75;

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function tokenAt(path: string): Node {
  let node: unknown = { ...foundation, ...semantic };
  for (const segment of path.split('.')) node = isNode(node) ? node[segment] : undefined;
  if (!isNode(node)) throw new Error(`No token at ${path}`);
  return node;
}

function resolve(value: unknown): unknown {
  return typeof value === 'string' && value.startsWith('{')
    ? resolve(tokenAt(value.slice(1, -1))['$value'])
    : value;
}

/** Every font size under a group: the application roles themselves, and each reading role's. */
function sizes(group: Node, path: string): { path: string; value: unknown }[] {
  return Object.entries(group).flatMap(([name, node]) => {
    if (name.startsWith('$') || !isNode(node)) return [];
    const nodePath = `${path}.${name}`;
    if (!('$value' in node)) return sizes(node, nodePath);
    const extensions = node['$extensions'] as {
      'com.lostgradient.cinder': { cssProperty: string };
    };
    const property = extensions['com.lostgradient.cinder'].cssProperty;
    return /^--cinder-text-|-font-size$/.test(property)
      ? [{ path: nodePath, value: resolve(node['$value']) }]
      : [];
  });
}

const roleSizes = sizes(semantic['type-role'], 'type-role');

describe('type role sizes', () => {
  test('include the reading roles beside the application roles', () => {
    expect(roleSizes.some((size) => size.path.startsWith('type-role.reading.'))).toBe(true);
    expect(roleSizes.some((size) => size.path === 'type-role.body')).toBe(true);
  });

  test('are all in rem, none below 0.75rem', () => {
    const offenders = roleSizes.filter(({ value }) => {
      const size = value as { value: number; unit: string };
      return size.unit !== 'rem' || size.value < SMALLEST_ROLE_REM;
    });
    expect(offenders).toEqual([]);
  });
});
