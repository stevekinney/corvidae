import { expect, test } from 'bun:test';
import type { ComponentProps, Snippet } from 'svelte';

import AccordionItem from './accordion-item.svelte';
import type { AccordionItemProps } from './accordion-item.types.ts';

type SnapshotAccordionItemProps = {
  id: string;
  title: string;
  meta?: Snippet;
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

test('AccordionItem accepts the documented public props', () => {
  expect(aliasForward).toBe(true);
  expect(aliasBackward).toBe(true);
  expect(componentAcceptsSnapshot).toBe(true);
});
