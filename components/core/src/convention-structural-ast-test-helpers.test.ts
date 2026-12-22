import { describe, expect, test } from 'bun:test';

import { delegatesClassMerging } from '@lostgradient/component-tooling/scripts/component-conventions-tests.ts';

const wrapper = `<script>
  import Inner from './inner.svelte';
  let { value, ...rest } = $props();
  </script>
  <Inner {value} {...rest} />`;
const merges = () => `<script>let { class: className } = $props();</script>
  <div class={classNames('cinder-inner', className)}></div>`;

describe('delegatesClassMerging', () => {
  test('accepts a wrapper that spreads its rest props onto a sibling that merges the class', () => {
    expect(delegatesClassMerging(wrapper, merges)).toBe(true);
  });

  test('recognizes a single forwarded component inside a key block', () => {
    const keyed = wrapper.replace('<Inner', '{#key value}<Inner') + '{/key}';
    expect(delegatesClassMerging(keyed, merges)).toBe(true);
  });

  test('refuses a sibling that does not merge the class', () => {
    expect(delegatesClassMerging(wrapper, () => '<div></div>')).toBe(false);
  });

  test('refuses a wrapper that never spreads its rest props onto the sibling', () => {
    expect(delegatesClassMerging(wrapper.replace('{...rest} /', '/'), merges)).toBe(false);
  });

  test('refuses a wrapper that takes the class out of its rest props', () => {
    const taken = wrapper.replace('{ value,', '{ value, class: className,');
    expect(delegatesClassMerging(taken, merges)).toBe(false);
  });

  test('refuses a class that the wrapper overwrites after the spread', () => {
    const overwritten = wrapper.replace('{...rest} /', '{...rest} class="fixed" /');
    expect(delegatesClassMerging(overwritten, merges)).toBe(false);
  });

  test('refuses a merge that omits the forwarded class', () => {
    const unrelated = () => merges().replace("', className)", "')");
    expect(delegatesClassMerging(wrapper, unrelated)).toBe(false);
  });

  test('refuses a wrapper with no rest props', () => {
    expect(delegatesClassMerging(wrapper.replace(', ...rest', ''), merges)).toBe(false);
  });
});
