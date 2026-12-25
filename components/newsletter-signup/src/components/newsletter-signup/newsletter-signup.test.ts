/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: NewsletterSignup } = await import('./newsletter-signup.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

/** The element matching `selector`, failing the test when it is missing. */
function required<T extends HTMLElement>(container: ParentNode, selector: string): T {
  const element = container.querySelector<T>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

/** Types an address into the field and submits the form. */
async function submitWith(container: HTMLElement, address: string): Promise<void> {
  const field = required<HTMLInputElement>(container, 'input');
  await fireEvent.input(field, { target: { value: address } });
  await fireEvent.submit(required(container, 'form'));
}

describe('NewsletterSignup', () => {
  test('the button keeps its compact face on a touch screen', () => {
    const { container } = render(NewsletterSignup, {});
    expect(
      required(container, 'button[type="submit"]').hasAttribute('data-cinder-touch-face'),
    ).toBe(false);
  });

  test('is a form with one required, named email field and a submit button', () => {
    const { container } = render(NewsletterSignup, {});
    const field = required<HTMLInputElement>(container, 'form input');
    expect(field.type).toBe('email');
    expect(field.required).toBe(true);
    expect(field.getAttribute('autocomplete')).toBe('email');
    expect(container.querySelector(`label[for="${field.id}"]`)?.textContent).toContain(
      'Email address',
    );
    const button = required<HTMLButtonElement>(container, 'form button');
    expect(button.type).toBe('submit');
    expect(button.textContent).toContain('Subscribe');
  });

  test('uses the label, placeholder and submit label it is given', () => {
    const { container } = render(NewsletterSignup, {
      label: 'Work email',
      placeholder: 'you@example.com',
      submitLabel: 'Join the list',
    });
    const field = required<HTMLInputElement>(container, 'input');
    expect(container.querySelector(`label[for="${field.id}"]`)?.textContent).toContain(
      'Work email',
    );
    expect(field.placeholder).toBe('you@example.com');
    expect(required(container, 'button').textContent).toContain('Join the list');
  });

  test('describes the field with the note, and draws no note when it has none', () => {
    const without = render(NewsletterSignup, {});
    expect(without.container.querySelector('.cinder-newsletter-signup__note')).toBeNull();
    expect(required(without.container, 'input').hasAttribute('aria-describedby')).toBe(false);
    cleanup();
    const note = createRawSnippet(() => ({ render: () => '<span>One email a month.</span>' }));
    const { container } = render(NewsletterSignup, { note });
    const noteElement = required(container, '.cinder-newsletter-signup__note');
    expect(noteElement.textContent).toBe('One email a month.');
    expect(required(container, 'input').getAttribute('aria-describedby')).toContain(noteElement.id);
  });

  test('submits the trimmed address to the callback', async () => {
    const received: string[] = [];
    const { container } = render(NewsletterSignup, {
      onSubmit: (email: string) => {
        received.push(email);
      },
    });
    await submitWith(container, '  ada@example.com  ');
    expect(received).toEqual(['ada@example.com']);
  });

  test('does not submit an invalid or empty address', async () => {
    const received: string[] = [];
    const { container } = render(NewsletterSignup, {
      onSubmit: (email: string) => {
        received.push(email);
      },
    });
    await submitWith(container, 'not-an-address');
    await submitWith(container, '');
    expect(received).toEqual([]);
    expect(container.querySelector('.cinder-newsletter-signup__success')).toBeNull();
  });

  test('shows the loading state and ignores repeat submits while the promise is pending', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const { container } = render(NewsletterSignup, {
      onSubmit: () => {
        calls += 1;
        return pending;
      },
    });
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => required(container, 'button').getAttribute('aria-busy') === 'true');
    await fireEvent.submit(required(container, 'form'));
    expect(calls).toBe(1);
    release();
    await waitUntil(() => container.querySelector('.cinder-newsletter-signup__success') !== null);
  });

  test('replaces the form with a polite success message once the promise resolves', async () => {
    const { container } = render(NewsletterSignup, {
      onSubmit: () => Promise.resolve(),
      successMessage: 'You are on the list.',
    });
    const status = required(container, '.cinder-newsletter-signup__status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => (status.textContent ?? '').includes('You are on the list.'));
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('moves focus from the removed form to the success message', async () => {
    const { container } = render(NewsletterSignup, { onSubmit: () => Promise.resolve() });
    required<HTMLButtonElement>(container, 'button').focus();
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => container.querySelector('.cinder-newsletter-signup__success') !== null);
    const success = required(container, '.cinder-newsletter-signup__success');
    expect(document.activeElement).toBe(success);
    expect(success.getAttribute('tabindex')).toBe('-1');
  });

  test('leaves focus alone when it was outside the form at success', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const { container } = render(NewsletterSignup, { onSubmit: () => Promise.resolve() });
    await submitWith(container, 'ada@example.com');
    outside.focus();
    await waitUntil(() => container.querySelector('.cinder-newsletter-signup__success') !== null);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test('announces an error and keeps the typed address when the promise rejects', async () => {
    const { container } = render(NewsletterSignup, {
      onSubmit: () => Promise.reject(new Error('offline')),
      errorMessage: 'Could not subscribe.',
    });
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => container.querySelector('[role="alert"]') !== null);
    expect(required(container, '[role="alert"]').textContent).toBe('Could not subscribe.');
    expect(required<HTMLInputElement>(container, 'input').value).toBe('ada@example.com');
    expect(container.querySelector('form')).not.toBeNull();
    expect(container.querySelector('.cinder-newsletter-signup__success')).toBeNull();
  });

  test('clears an earlier error when the next submit starts', async () => {
    let attempts = 0;
    const { container } = render(NewsletterSignup, {
      onSubmit: () => {
        attempts += 1;
        return attempts === 1 ? Promise.reject(new Error('offline')) : Promise.resolve();
      },
    });
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => container.querySelector('[role="alert"]') !== null);
    await fireEvent.submit(required(container, 'form'));
    await waitUntil(() => container.querySelector('.cinder-newsletter-signup__success') !== null);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('reports its layout, and merges a custom class', () => {
    const { container } = render(NewsletterSignup, { layout: 'stacked', class: 'my-signup' });
    const root = required(container, '.cinder-newsletter-signup');
    expect(root.getAttribute('data-cinder-layout')).toBe('stacked');
    expect(root.classList.contains('my-signup')).toBe(true);
  });
});

describe('NewsletterSignup label and outcome', () => {
  test('the label is drawn by default and only hidden when the caller opts out', () => {
    const shown = render(NewsletterSignup, {});
    const shownField = required<HTMLInputElement>(shown.container, 'input');
    expect(
      shown.container
        .querySelector(`label[for="${shownField.id}"]`)
        ?.classList.contains('cinder-sr-only'),
    ).toBe(false);
    cleanup();
    const hidden = render(NewsletterSignup, { labelVisible: false });
    const hiddenField = required<HTMLInputElement>(hidden.container, 'input');
    expect(
      hidden.container
        .querySelector(`label[for="${hiddenField.id}"]`)
        ?.classList.contains('cinder-sr-only'),
    ).toBe(true);
  });

  test('a successful sign-up shows a check beside the message', async () => {
    const { container } = render(NewsletterSignup, { onSubmit: () => {} });
    await submitWith(container, 'ada@example.com');
    await waitUntil(() => container.querySelector('.cinder-newsletter-signup__success') !== null);
    expect(container.querySelector('.cinder-newsletter-signup__success-icon')).not.toBeNull();
  });

  test('a banner row fills its column, and a stacked hint follows the field before the button', async () => {
    const css = await Bun.file(new URL('./newsletter-signup.css', import.meta.url)).text();
    expect(css).toMatch(
      /__actions:has\(> \.cinder-newsletter-signup\) \{[^}]*justify-self: stretch;\s*inline-size: 100%;/s,
    );
    expect(css).toMatch(
      /\[data-cinder-layout='stacked'\] \.cinder-newsletter-signup__note \{\s*order: 2;/,
    );
    expect(css).toMatch(/__form\s*> \.cinder-button \{\s*order: 3;/);
  });

  test('the form fills the room it is given up to 26rem, so it can never push a shrink-to-fit parent wider than the screen', async () => {
    const css = await Bun.file(new URL('./newsletter-signup.css', import.meta.url)).text();
    // A definite 26rem width counted in full toward a call to action's shrink-to-fit actions, so
    // at 375px the form (416px) overflowed the card and made the page scroll sideways.
    expect(css).toMatch(
      /\.cinder-newsletter-signup \{[^}]*inline-size: 100%;[^}]*max-inline-size: 26rem;/s,
    );
    expect(css).not.toMatch(/\.cinder-newsletter-signup \{[^}]*[^-]inline-size: 26rem;/s);
    expect(css).toMatch(
      /\.cinder-call-to-action__actions:has\(> \.cinder-newsletter-signup\) \{\s*align-self: stretch;/,
    );
  });
});

describe('NewsletterSignup native submission (COR-3462)', () => {
  /** Dispatches a cancelable submit and reports whether the component kept the browser from sending. */
  function preventsSubmit(container: HTMLElement): boolean {
    required<HTMLInputElement>(container, 'input[type="email"]').value = 'ada@example.com';
    const event = new Event('submit', { bubbles: true, cancelable: true });
    required(container, 'form').dispatchEvent(event);
    return event.defaultPrevented;
  }

  test('with `action` and no `onSubmit`, it posts natively', () => {
    const { container } = render(NewsletterSignup, { action: '/subscribe' });
    const form = required<HTMLFormElement>(container, 'form');
    expect(form.getAttribute('action')).toBe('/subscribe');
    expect(form.getAttribute('method')).toBe('post');
    expect(preventsSubmit(container)).toBe(false);
    expect(container.querySelector('.cinder-newsletter-signup__success')).toBeNull();
  });

  test('with `action` and `onSubmit`, a hydrated form calls back and sends nothing itself', async () => {
    const received: string[] = [];
    const { container } = render(NewsletterSignup, {
      action: '/subscribe',
      onSubmit: (email: string) => {
        received.push(email);
      },
    });
    expect(preventsSubmit(container)).toBe(true);
    await waitUntil(() => received.length === 1);
  });

  test('names the email field and renders the hidden fields inside the form', () => {
    const { container } = render(NewsletterSignup, {
      action: '/subscribe',
      method: 'get',
      emailName: 'email_address',
      hiddenFields: { tag: 'blog', embed: '1' },
    });
    const form = required<HTMLFormElement>(container, 'form');
    expect(form.getAttribute('method')).toBe('get');
    expect(required<HTMLInputElement>(form, 'input[type="email"]').name).toBe('email_address');
    expect(
      Array.from(form.querySelectorAll<HTMLInputElement>('input[type="hidden"]'), (field) => [
        field.name,
        field.value,
      ]),
    ).toEqual([
      ['tag', 'blog'],
      ['embed', '1'],
    ]);
    const root = required(container, '.cinder-newsletter-signup');
    for (const attribute of ['action', 'method', 'emailname', 'hiddenfields']) {
      expect(root.hasAttribute(attribute)).toBe(false);
    }
  });

  test('posts by default with no `action`, so the address never lands in a URL', () => {
    const { container } = render(NewsletterSignup, {});
    const form = required<HTMLFormElement>(container, 'form');
    expect(form.getAttribute('method')).toBe('post');
    expect(form.hasAttribute('action')).toBe(false);
    expect(required<HTMLInputElement>(form, 'input').name).toBe('email');
  });
});

test('the one field is required without a marker saying so', async () => {
  const { container } = render(NewsletterSignup, { title: 'Monthly letter' });
  expect(required<HTMLInputElement>(container, 'input').required).toBe(true);

  const css = await Bun.file(new URL('./newsletter-signup.css', import.meta.url)).text();
  expect(css).toMatch(
    /\.cinder-newsletter-signup \.cinder-_required-marker\s*\{[^}]*display:\s*none;/,
  );
});
