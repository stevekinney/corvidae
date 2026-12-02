/**
 * Compile-time regression tests for the `Accordion` compound-component namespace.
 * svelte-check processes this file; tsc does not (it excludes .svelte imports).
 *
 * These verify that the `Object.assign` namespace members resolve and stay
 * correctly typed WITHOUT a hand-maintained `as typeof Root & { ... }` cast.
 * If a member is renamed in the `Object.assign` literal, the assignment below
 * stops compiling — surfacing the drift as a type error instead of silently
 * keeping the old declared type.
 */
import type { Component, ComponentProps } from 'svelte';

import AccordionItem from '../accordion-item/accordion-item.svelte';
import { Accordion } from './index.ts';

const item: typeof AccordionItem = Accordion.Item;

Accordion satisfies Component<never>;

type GroupHeadingLevel = ComponentProps<typeof Accordion>['headingLevel'];
type ItemHeadingLevel = ComponentProps<typeof Accordion.Item>['headingLevel'];

void ([2, 3, 4, 5, 6] satisfies GroupHeadingLevel[]);
void ([2, 3, 4, 5, 6] satisfies ItemHeadingLevel[]);

// @ts-expect-error - Accordion headings start at level 2.
void (1 satisfies GroupHeadingLevel);
// @ts-expect-error - Accordion headings end at level 6.
void (7 satisfies GroupHeadingLevel);
// @ts-expect-error - AccordionItem headings start at level 2.
void (1 satisfies ItemHeadingLevel);
// @ts-expect-error - AccordionItem headings end at level 6.
void (7 satisfies ItemHeadingLevel);

void item;
