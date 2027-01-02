/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom, waitUntil } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: SpeedDialAction } = await import('./speed-dial-action.svelte');
const { default: SpeedDialActionFixture } = await import('./speed-dial-action.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

async function openAction(): Promise<HTMLElement> {
  await fireEvent.click(screen.getByRole('button', { name: 'Quick actions' }));
  await waitUntil(() => screen.queryByRole('button', { name: 'Create' }) !== null, {
    message: 'the positioned Create action to become available',
  });
  return screen.getByRole('button', { name: 'Create' });
}

describe('SpeedDialAction', () => {
  test('throws a clear error outside a SpeedDial parent', () => {
    const icon = createRawSnippet(() => ({
      render: () => '<span aria-hidden="true">C</span>',
    }));

    expect(() =>
      render(SpeedDialAction, {
        props: {
          label: 'Create',
          icon,
        },
      }),
    ).toThrow('SpeedDial.Action must be rendered inside a SpeedDial parent.');
  });

  test('threads label placement and closes through the parent after activation', async () => {
    const onAction = mock(() => {});
    const { container } = render(SpeedDialActionFixture, {
      props: { labelPlacement: 'start', onAction },
    });

    const trigger = screen.getByRole('button', { name: 'Quick actions' });
    await fireEvent.click(await openAction());
    await waitUntil(() => document.activeElement === trigger, {
      message: 'focus to return to Quick actions',
    });

    const action = container.querySelector('.cinder-speed-dial-action');
    expect(action?.getAttribute('data-cinder-label-placement')).toBe('start');
    expect(action?.hasAttribute('data-cinder-open')).toBe(false);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  test('visible label activates the underlying action button', async () => {
    const onAction = mock(() => {});
    render(SpeedDialActionFixture, {
      props: { labelPlacement: 'start', onAction },
    });

    await openAction();
    await fireEvent.click(screen.getByText('Create'));

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('group', { name: 'Quick actions' }).hasAttribute('data-cinder-open'),
    ).toBe(false);
  });

  test('a disabled action ignores a direct click and neither calls onclick nor closes the dial', async () => {
    const onAction = mock(() => {});
    render(SpeedDialActionFixture, {
      props: { labelPlacement: 'start', onAction, disabled: true },
    });

    const actionButton = await openAction();
    await fireEvent.click(actionButton);

    expect(onAction).not.toHaveBeenCalled();
    expect(
      screen.getByRole('group', { name: 'Quick actions' }).hasAttribute('data-cinder-open'),
    ).toBe(true);
  });

  test('omits the visible label when labelPlacement is none', () => {
    const { container } = render(SpeedDialActionFixture, {
      props: { labelPlacement: 'none' },
    });

    expect(container.querySelector('.cinder-speed-dial-action__label')).toBeNull();
  });

  test('an action with no visible label names itself with a title, and a labelled one does not', async () => {
    render(SpeedDialActionFixture, { props: { labelPlacement: 'none' } });
    const unlabelledAction = await openAction();
    expect(unlabelledAction.getAttribute('title')).toBe('Create');
    cleanup();
    render(SpeedDialActionFixture, { props: { labelPlacement: 'start' } });
    const labelledAction = await openAction();
    expect(labelledAction.hasAttribute('title')).toBe(false);
  });

  test('flat index import is SSR-safe', async () => {
    const module = await import('./index.ts');
    expect(typeof module.default).toBe('function');
    expect(module.SpeedDialAction).toBe(module.default);
  });
});

describe('SpeedDialAction disabled row', () => {
  test('marks a disabled action row so its label chip dims with the circle, and only that row', async () => {
    render(SpeedDialActionFixture, { props: { disabled: true } });
    const action = await openAction();
    const row = action.closest('.cinder-speed-dial-action');
    expect(row?.hasAttribute('data-cinder-disabled')).toBe(true);
  });

  test('an enabled action row carries no disabled marker', async () => {
    render(SpeedDialActionFixture, { props: {} });
    const action = await openAction();
    const row = action.closest('.cinder-speed-dial-action');
    expect(row?.hasAttribute('data-cinder-disabled')).toBe(false);
  });
});
