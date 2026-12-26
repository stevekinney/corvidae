import { setupHappyDom } from '@lostgradient/testing';
import { expect, test } from 'bun:test';
setupHappyDom();
const { fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: PolicyLock } = await import('./policy-lock.svelte');
test('renders reason, source, scope badge, and tooltip association', () => {
  const { container } = render(PolicyLock, {
    props: {
      id: 'lock-reason',
      reason: 'Managed by policy',
      source: 'Workspace administrator',
      scope: 'workspace',
    },
  });
  expect(container.querySelector('#lock-reason')?.textContent).toContain('Managed by policy');
  expect(container.querySelector('#lock-reason-description')?.textContent).toContain(
    'Workspace administrator',
  );
  expect(container.textContent).toContain('workspace');
  expect(container.querySelector('[aria-describedby]')).not.toBeNull();
  expect(container.querySelector<HTMLButtonElement>('.cinder-policy-lock__explanation')?.type).toBe(
    'button',
  );
  expect(
    container.querySelector('.cinder-policy-lock__explanation')?.getAttribute('aria-label'),
  ).toBe('Policy details');
});

test('policy details button has a 44px hit-area pseudo-element', async () => {
  const css = await Bun.file(new URL('./policy-lock.css', import.meta.url)).text();
  expect(css).toMatch(
    /\.cinder-policy-lock__explanation::after\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/s,
  );
});

test('the lock button changes on hover and press', async () => {
  const css = await Bun.file(new URL('./policy-lock.css', import.meta.url)).text();
  expect(css).toMatch(/__explanation:hover \{\s*background: var\(--cinder-surface-hover\)/);
  expect(css).toMatch(/__explanation:active \{\s*background: var\(--cinder-surface-pressed\)/);
});

test('joins the reason and source with a full stop whatever the reason ends with', () => {
  const descriptionOf = (reason: string) => {
    const { container, unmount } = render(PolicyLock, {
      props: { id: 'lock-join', reason, source: 'Security policy' },
    });
    const text = container.querySelector('#lock-join-description')?.textContent;
    unmount();
    return text;
  };
  expect(descriptionOf('Managed by your organization')).toBe(
    'Managed by your organization. Source: Security policy.',
  );
  expect(descriptionOf('Managed by your organization.')).toBe(
    'Managed by your organization. Source: Security policy.',
  );
});

test('the icon button has a 24px box of its own', async () => {
  const css = await Bun.file(new URL('./policy-lock.css', import.meta.url)).text();
  expect(css).toMatch(
    /\.cinder-policy-lock__explanation\s*\{[^}]*min-inline-size:\s*1\.5rem;[^}]*min-block-size:\s*1\.5rem;/s,
  );
});

test('names the button after what is locked and ties it to the written reason', () => {
  const { container } = render(PolicyLock, {
    props: { id: 'lock-named', reason: 'Managed by policy', label: 'Retention policy' },
  });
  const button = container.querySelector('.cinder-policy-lock__explanation');
  expect(button?.getAttribute('aria-label')).toBe('Retention policy');
  expect(button?.getAttribute('aria-describedby')?.split(' ')).toContain('lock-named-description');
});

test('reasonVisible writes the reason beside the lock instead of hiding it for screen readers only', () => {
  const hidden = render(PolicyLock, { props: { id: 'lock-hidden', reason: 'Managed by policy' } });
  expect(hidden.container.querySelector('#lock-hidden-description')?.className).toBe(
    'cinder-sr-only',
  );
  hidden.unmount();
  const shown = render(PolicyLock, {
    props: { id: 'lock-shown', reason: 'Managed by policy', reasonVisible: true },
  });
  const reason = shown.container.querySelector('#lock-shown-description');
  expect(reason?.className).toBe('cinder-policy-lock__reason');
  expect(reason?.textContent).toBe('Managed by policy');
});

test('reasonVisible draws no tooltip that would repeat the sentence beside the lock', () => {
  const hidden = render(PolicyLock, { props: { id: 'lock-quiet', reason: 'Managed by policy' } });
  const quietTrigger = hidden.container.querySelector('.cinder-policy-lock__explanation');
  expect(quietTrigger?.closest('.cinder-tooltip-wrapper')).not.toBeNull();
  hidden.unmount();
  const shown = render(PolicyLock, {
    props: { id: 'lock-loud', reason: 'Managed by policy', reasonVisible: true },
  });
  const loudTrigger = shown.container.querySelector('.cinder-policy-lock__explanation');
  expect(loudTrigger?.closest('.cinder-tooltip-wrapper')).toBeNull();
});

// COR-3635: a Tooltip closes when its trigger is pressed. This button's only job is to show it, and
// a tap is how a touch screen asks.
test('pressing the lock button keeps its explanation open', async () => {
  const { container, unmount } = render(PolicyLock, {
    props: { id: 'lock-press', reason: 'Managed by policy' },
  });
  const button = container.querySelector<HTMLButtonElement>('.cinder-policy-lock__explanation')!;
  const shown = () => document.querySelector('[role="tooltip"][data-cinder-visible]');
  await fireEvent.focusIn(button);
  await waitFor(() => expect(shown()).not.toBeNull());
  await fireEvent.click(button);
  await waitFor(() => expect(shown()?.hasAttribute('data-cinder-closing')).toBe(false));
  unmount();
});
