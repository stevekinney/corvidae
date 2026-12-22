import { describe, expect, test } from 'bun:test';

import { delegatesClassMerging } from './convention-structural-ast-test-helpers.ts';

const wrapper = `
  import Inner from './inner.svelte';
  let { value, ...rest } = $props();
  </script>
  <Inner {value} {...rest} />`;
const merges = () => `class={classNames('cinder-inner', className)}`;

describe('delegatesClassMerging', () => {
  test('accepts a wrapper that spreads its rest props onto a sibling that merges the class', () => {
    expect(delegatesClassMerging(wrapper, 'rest', merges)).toBe(true);
  });

  test('refuses a sibling that does not merge the class', () => {
    expect(delegatesClassMerging(wrapper, 'rest', () => '<div></div>')).toBe(false);
  });

  test('refuses a wrapper that never spreads its rest props onto the sibling', () => {
    expect(delegatesClassMerging(wrapper.replace('{...rest} /', '/'), 'rest', merges)).toBe(false);
  });

  test('refuses a wrapper that takes the class out of its rest props', () => {
    const taken = wrapper.replace('{ value,', '{ value, class: className,');
    expect(delegatesClassMerging(taken, 'rest', merges)).toBe(false);
  });

  test('refuses a wrapper with no rest props', () => {
    expect(delegatesClassMerging(wrapper, undefined, merges)).toBe(false);
  });
});
