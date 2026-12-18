/// <reference lib="dom" />
/**
 * An email field is never autocapitalised, autocorrected or left without an autofill hint: the
 * defaults make the right thing the default, and a consumer's own attribute still wins.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const { default: Input } = await import('./input.svelte');

function inputIn(container: Element): HTMLInputElement {
  return requiredInstance(container.querySelector('input'), HTMLInputElement);
}

describe('Input type="email" defaults', () => {
  test('turns off capitalisation and spellcheck and names the autofill token', () => {
    const { container } = render(Input, { props: { id: 'email', type: 'email', value: '' } });
    const input = inputIn(container);
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.getAttribute('autocomplete')).toBe('email');
  });

  test('a consumer-set attribute replaces the default', () => {
    const { container } = render(Input, {
      props: {
        id: 'email',
        type: 'email',
        value: '',
        autocomplete: 'username',
        autocapitalize: 'words',
        spellcheck: true,
      },
    });
    const input = inputIn(container);
    expect(input.getAttribute('autocomplete')).toBe('username');
    expect(input.getAttribute('autocapitalize')).toBe('words');
    expect(input.getAttribute('spellcheck')).toBe('true');
  });

  test('other types get none of the email defaults', () => {
    const { container } = render(Input, { props: { id: 'name', type: 'text', value: '' } });
    const input = inputIn(container);
    expect(input.hasAttribute('autocapitalize')).toBe(false);
    expect(input.hasAttribute('spellcheck')).toBe(false);
    expect(input.hasAttribute('autocomplete')).toBe(false);
  });
});
