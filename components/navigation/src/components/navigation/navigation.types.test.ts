/**
 * Type-level test proving that NavigationProps exposes `class` as `string | undefined`
 * rather than the wider `ClassValue` union that an uninstrumented HTMLAttributes intersection
 * produces. Consumers composing over NavigationProps must be able to extend it without
 * needing their own `Omit<NavigationProps, 'class'> & { class?: string }` dance.
 */
import { expect, test } from 'bun:test';

import type {
  NavigationItemsContext,
  NavigationLabelVisibility,
  NavigationMenuTogglePlacement,
  NavigationPlacement,
  NavigationProps,
  NavigationToggleAttributes,
  NavigationVariant,
} from './navigation.types.ts';

// Verify all exported types are importable — compile-time smoke test.
// The _Variables prefix signals intentional use-for-type-check-only.
const navigationItemsContext: NavigationItemsContext = {
  variant: 'horizontal',
  placement: 'top',
  labelsVisible: 'always',
};
const navigationToggleAttributes: NavigationToggleAttributes = {
  'aria-expanded': 'false',
  'aria-controls': 'menu-id',
};
const navigationVariant: NavigationVariant = 'horizontal';
const navigationPlacement: NavigationPlacement = 'bottom';
const navigationLabelVisibility: NavigationLabelVisibility = 'active';
const navigationMenuTogglePlacement: NavigationMenuTogglePlacement = 'before-brand';

// Verify the resolved class type is string (not ClassValue / any).
type NavigationClass = NavigationProps['class'];
type ClassIsString = NavigationClass extends string | undefined ? true : false;
const classIsString: ClassIsString = true;

// A consumer-style wrapper that extends NavigationProps directly — no Omit needed.
type ConsumerExtendedProps = NavigationProps & {
  customProp?: string;
};
// If `class` were ClassValue, this would widen and the extract-string check below would fail.
type ExtendedClass = ConsumerExtendedProps['class'];
type ExtendedClassIsString = ExtendedClass extends string | undefined ? true : false;
const extendedClassIsString: ExtendedClassIsString = true;

test('NavigationProps["class"] resolves to string | undefined, not ClassValue', () => {
  expect(classIsString).toBe(true);
  expect(extendedClassIsString).toBe(true);
  // Smoke-test the other types compile (their values are assigned above).
  expect(navigationItemsContext.variant).toBe('horizontal');
  expect(navigationToggleAttributes['aria-expanded']).toBe('false');
  expect(navigationVariant).toBe('horizontal');
  expect(navigationPlacement).toBe('bottom');
  expect(navigationLabelVisibility).toBe('active');
  expect(navigationMenuTogglePlacement).toBe('before-brand');
});
