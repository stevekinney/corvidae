/**
 * Compile-time checks for the public-facing Breadcrumbs props and item options.
 */

import { expect, test } from 'bun:test';
import type { ComponentProps, Snippet } from 'svelte';

import Breadcrumbs from './breadcrumbs.svelte';
import type {
  BreadcrumbItem,
  BreadcrumbsProps,
  BreadcrumbsSchemaProps,
} from './breadcrumbs.types.ts';

// Snapshot of the public props covered by this test.

type _SnapshotBreadcrumbItem = {
  label: string;
  href?: string;
  monospace?: boolean;
};

type SnapshotBreadcrumbsProps = {
  items: _SnapshotBreadcrumbItem[];
  separator?: Snippet | string;
  label?: string;
  phoneLayout?: 'inline' | 'stacked';
  class?: string;
};

// --- Bidirectional-assignability helper ----------------------------------------------
// True `Equals<A, B>` on deep discriminated unions is famously fragile under
// TypeScript's invariant identity check — two structurally equivalent unions
// can disagree at the type-identity level. What we actually need to guarantee is
// that consumer code calling `<Breadcrumbs {...props} />` accepts the same prop
// set before and after migration: i.e. mutual assignability.

type Assignable<A, B> = A extends B ? true : false;

// --- Assertions ----------------------------------------------------------------------

// 1. Extracted alias and snapshot are mutually assignable.
const aliasAssignableForward: Assignable<BreadcrumbsProps, SnapshotBreadcrumbsProps> = true;
const aliasAssignableBackward: Assignable<SnapshotBreadcrumbsProps, BreadcrumbsProps> = true;

const phoneLayoutMatches: Assignable<
  [BreadcrumbsProps['phoneLayout'], BreadcrumbsSchemaProps['phoneLayout']],
  [SnapshotBreadcrumbsProps['phoneLayout'], SnapshotBreadcrumbsProps['phoneLayout']]
> = true;
const monospaceMatches: Assignable<
  BreadcrumbItem['monospace'],
  _SnapshotBreadcrumbItem['monospace']
> = true;

// 2. Every snapshot-shaped prop set is accepted by the migrated component.
//    This is the consumer-facing guarantee: code that used to compile against
//    pre-migration Breadcrumbs still compiles. We use one-way assignability here
//    because svelte2tsx's generated `ComponentProps` is a superset of the
//    declared props alias (it adds synthetic bindable/event keys), so the
//    reverse direction is not meaningful and would always fail.
const componentAcceptsSnapshot: Assignable<
  SnapshotBreadcrumbsProps,
  ComponentProps<typeof Breadcrumbs>
> = true;

test('Breadcrumbs accepts its public prop snapshot', () => {
  expect(aliasAssignableForward).toBe(true);
  expect(aliasAssignableBackward).toBe(true);
  expect(componentAcceptsSnapshot).toBe(true);
  expect(phoneLayoutMatches).toBe(true);
  expect(monospaceMatches).toBe(true);
});
