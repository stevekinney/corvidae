/**
 * Type-equality test proving the per-directory migration did not drift the
 * public AccordionItem prop surface.
 */

import { expect, test } from 'bun:test';
import type { ComponentProps, Snippet } from 'svelte';

import AccordionItem from './accordion-item.svelte';
import type { AccordionItemProps } from './accordion-item.types.ts';

type SnapshotAccordionItemProps = {
  id: string;
  title: string;
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  disabled?: boolean;
  class?: string;
  style?: string;
  children: Snippet;
};

type Assignable<A, B> = A extends B ? true : false;

const aliasForward: Assignable<AccordionItemProps, SnapshotAccordionItemProps> = true;
const aliasBackward: Assignable<SnapshotAccordionItemProps, AccordionItemProps> = true;
const componentAcceptsSnapshot: Assignable<
  SnapshotAccordionItemProps,
  ComponentProps<typeof AccordionItem>
> = true;

test('AccordionItem public props match the snapshot', () => {
  expect(aliasForward).toBe(true);
  expect(aliasBackward).toBe(true);
  expect(componentAcceptsSnapshot).toBe(true);
});
