/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { ApprovalCardProps, ApprovalResolution } from '@lostgradient/cinder';
import { setupHappyDom } from '@lostgradient/testing';
import type { ToolApprovalMessagePart } from '../../utilities/types.ts';

setupHappyDom();

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { default: ToolApprovalPart } = await import('./tool-approval-part.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function pendingPart(overrides?: Partial<ToolApprovalMessagePart>): ToolApprovalMessagePart {
  return {
    type: 'tool-approval',
    key: 'm:tool-approval:call-1',
    toolCallId: 'call-1',
    toolName: 'deploy_to_production',
    action: {
      type: 'approval',
      message: 'Deploy to production?',
      risk: 'high',
      operation: {
        kind: 'command',
        command: 'deploy_to_production --environment production',
        filesTouched: ['applications/chat-room/deployments/production.json'],
        argsPreview: { environment: 'production', replicas: 3 },
      },
      sandbox: {
        provider: 'Corvidae',
        name: 'production-release',
        workingDir: '/workspace/corvidae',
      },
      env: ['DEPLOY_TOKEN'],
      snapshotId: 'snapshot-1',
      expiresAt: '2999-01-01T00:00:00.000Z',
      editableArgs: true,
      policyVersion: 'test-policy',
      idempotencyKey: 'test-approval',
    },
    state: 'pending',
    resolutionInFlight: false,
    ...overrides,
  };
}

describe('ToolApprovalPart', () => {
  test('maps approval operation directly to the shared Cinder card operation contract', () => {
    const part = pendingPart();
    const operation: ApprovalCardProps['operation'] = part.action.operation;

    expect(operation).toBe(part.action.operation);
  });
  test('renders one Cinder approval row with the question and a closed Input disclosure', () => {
    const { container, getByRole } = render(ToolApprovalPart, {
      props: { part: pendingPart(), onApprovalResolve: () => undefined },
    });
    const card = container.querySelector('.cinder-approval-card');

    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-cinder-tool-approval')).toBe('true');
    expect(card?.getAttribute('data-cinder-layout')).toBe('decision');
    expect(card?.getAttribute('data-cinder-state')).toBe('pending');
    expect(card?.getAttribute('data-cinder-risk')).toBe('high');
    expect(getByRole('article', { name: 'Deploy to production?' })).toBe(card as HTMLElement);
    const buttons = Array.from(
      container.querySelectorAll(
        '.cinder-approval-card__note-toggle, .cinder-approval-card__row-actions button',
      ),
      (button) => button.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(buttons).toEqual(['Add note', 'Deny', 'Approve']);
    const inputToggle = getByRole('button', { name: 'Input' });
    const inputId = inputToggle.getAttribute('aria-controls');
    if (inputId === null) throw new Error('Input disclosure must name its controlled group.');
    const input = container.querySelector<HTMLElement>(`[id="${inputId}"]`);
    if (input === null) throw new Error('Input disclosure must control its input group.');

    expect(inputToggle.getAttribute('aria-expanded')).toBe('false');
    expect(input.id).toBe(inputId);
    expect(input.hidden).toBe(true);
    // The input remains one row per pair under the command when the disclosure is opened.
    expect(
      Array.from(input.querySelectorAll('.cinder-description-list__row'), (row) =>
        row.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['Environment production', 'Replicas 3']);
    expect(container.textContent).toContain('deploy_to_production --environment production');
  });

  test('reads irreversible and why from the approval action when the host says nothing (COR-2438)', () => {
    const onApprovalResolve = mock(() => undefined);
    const part = pendingPart();
    const { container, getByRole } = render(ToolApprovalPart, {
      props: {
        part: {
          ...part,
          action: {
            ...part.action,
            irreversible: true,
            consequence: 'Replaces the running release.',
            why: 'The fix is verified in staging.',
          },
        },
        onApprovalResolve,
      },
    });

    // Irreversible arms on the first press.
    fireEvent.click(getByRole('button', { name: 'Approve' }));
    expect(onApprovalResolve).not.toHaveBeenCalled();
    expect(container.querySelector('.cinder-approval-card__why-body')?.textContent).toBe(
      'The fix is verified in staging.',
    );
  });

  test('lets the host’s details override what the approval action says', () => {
    const onApprovalResolve = mock(() => undefined);
    const part = pendingPart();
    const { container, getByRole } = render(ToolApprovalPart, {
      props: {
        part: {
          ...part,
          action: { ...part.action, irreversible: true, why: 'From the tool.' },
          details: { irreversible: false, why: 'From the host.' },
        },
        onApprovalResolve,
      },
    });

    fireEvent.click(getByRole('button', { name: 'Approve' }));
    expect(onApprovalResolve).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.cinder-approval-card__why-body')?.textContent).toBe(
      'From the host.',
    );
  });

  test('uses the compact actionable row when grouped with another approval', () => {
    const onApprovalResolve = mock(() => undefined);
    const { container, getByRole } = render(ToolApprovalPart, {
      props: {
        part: pendingPart({ details: { irreversible: true } }),
        layout: 'row',
        onApprovalResolve,
      },
    });
    const card = container.querySelector('.cinder-approval-card');
    expect(card?.getAttribute('data-cinder-layout')).toBe('row');
    expect(container.querySelector('.cinder-approval-card__row-actions')).not.toBeNull();
    expect(container.textContent).toContain('Deny');
    expect(container.textContent).toContain('Approve');
    const approve = getByRole('button', { name: 'Approve' });
    fireEvent.click(approve);
    expect(onApprovalResolve).not.toHaveBeenCalled();
    // The armed button draws "Press again" and is named by the whole sentence.
    expect(container.textContent).toContain('Press again');
    fireEvent.click(getByRole('button', { name: 'Press again to approve' }));
    expect(onApprovalResolve).toHaveBeenCalledTimes(1);
  });

  test('an expired approval asks the host for a fresh approval for its tool call', async () => {
    const calls: string[] = [];
    const { getByRole, queryByRole } = render(ToolApprovalPart, {
      props: {
        part: pendingPart({ state: 'expired' }),
        onApprovalRequestAgain: (toolCallId: string) => calls.push(toolCallId),
      },
    });

    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Ask again' }));
    expect(calls).toEqual(['call-1']);
  });

  test('an expired approval writes when it lapsed under the card, as a message time, not in it', () => {
    const part = pendingPart({ state: 'expired' });
    const { container } = render(ToolApprovalPart, {
      props: {
        part: { ...part, action: { ...part.action, expiresAt: '2026-11-02T10:15:00.000Z' } },
      },
    });

    const time = container.querySelector('.chat-approval-time time');
    expect(time?.getAttribute('datetime')).toBe('2026-11-02T10:15:00.000Z');
    expect(time?.textContent).toMatch(/10:15/);
    expect(container.querySelector('.chat-approval-time')?.previousElementSibling?.tagName).toBe(
      'ARTICLE',
    );
    expect(container.querySelector('article')?.textContent).not.toMatch(/10:15/);
  });

  test('a pending approval whose deadline has passed writes its time as the card reads Expired', () => {
    const part = pendingPart();
    const { container } = render(ToolApprovalPart, {
      props: {
        part: { ...part, action: { ...part.action, expiresAt: '2026-11-02T10:15:00.000Z' } },
      },
    });

    expect(container.querySelector('article')?.getAttribute('data-cinder-state')).toBe('expired');
    expect(container.querySelector('.chat-approval-time time')?.getAttribute('datetime')).toBe(
      '2026-11-02T10:15:00.000Z',
    );
  });

  test('an expired approval on its detail page writes when it lapsed once', async () => {
    const part = pendingPart({ state: 'expired' });
    const expired = { ...part, action: { ...part.action, expiresAt: '2026-11-02T10:15:00.000Z' } };
    const { container, rerender } = render(ToolApprovalPart, {
      props: { part: expired, layout: 'detail' },
    });
    expect(container.textContent?.match(/10:15/g)).toHaveLength(1);

    // A notice of the host's stands in place of the card's own sentence, so the time goes under it.
    await rerender({ appearance: { notice: 'Nothing was refunded.' } });
    expect(container.textContent?.match(/10:15/g)).toHaveLength(1);
  });

  test('a pending approval writes no time line under its card', () => {
    const { container } = render(ToolApprovalPart, { props: { part: pendingPart() } });
    expect(container.querySelector('.chat-approval-time')).toBeNull();
  });

  test('falls back to the tool name when the action has no message', () => {
    const part = pendingPart();
    const { message: _message, ...action } = part.action;
    const { getByRole } = render(ToolApprovalPart, { props: { part: { ...part, action } } });

    expect(getByRole('article', { name: 'Run deploy_to_production?' })).not.toBeNull();
  });

  test('approve forwards the exact approval resolution payload', async () => {
    const resolutions: { toolCallId: string; resolution: ApprovalResolution }[] = [];
    const { getByRole } = render(ToolApprovalPart, {
      props: {
        part: pendingPart(),
        onApprovalResolve: (toolCallId, resolution) => {
          resolutions.push({ toolCallId, resolution });
        },
      },
    });

    await fireEvent.click(getByRole('button', { name: 'Approve' }));
    flushSync();

    expect(resolutions).toEqual([
      { toolCallId: 'call-1', resolution: { decision: 'approve', remember: false } },
    ]);
  });

  test('deny forwards a deny resolution', async () => {
    const resolutions: { toolCallId: string; resolution: ApprovalResolution }[] = [];
    const { getByRole } = render(ToolApprovalPart, {
      props: {
        part: pendingPart(),
        onApprovalResolve: (toolCallId, resolution) => {
          resolutions.push({ toolCallId, resolution });
        },
      },
    });

    await fireEvent.click(getByRole('button', { name: 'Deny' }));
    flushSync();

    expect(resolutions).toEqual([
      { toolCallId: 'call-1', resolution: { decision: 'deny', remember: false } },
    ]);
  });

  test('omits approval actions when no resolution callback is available', () => {
    const { queryByRole } = render(ToolApprovalPart, { props: { part: pendingPart() } });

    expect(queryByRole('group', { name: 'Approval actions' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  test('does not steal focus and keeps the card programmatically focusable with an accessible heading', () => {
    const before = document.createElement('button');
    before.type = 'button';
    before.textContent = 'Before approval';
    document.body.append(before);
    before.focus();

    const { container, getByRole } = render(ToolApprovalPart, {
      props: { part: pendingPart(), onApprovalResolve: () => undefined },
    });

    expect(document.activeElement).toBe(before);
    const heading = container.querySelector('h4.cinder-approval-card__decision-title');
    if (!(heading instanceof HTMLElement)) throw new Error('Missing approval row question');
    expect(heading.textContent).toContain('Deploy to production?');
    const card = getByRole('article', { name: 'Deploy to production?' });
    expect(card.getAttribute('aria-labelledby')).toBe(heading.id);

    card.focus();
    expect(document.activeElement).toBe(card);
  });

  test('Escape forwards cancel with remember false while pending', async () => {
    const onApprovalResolve = mock(() => undefined);
    const { container } = render(ToolApprovalPart, {
      props: { part: pendingPart(), onApprovalResolve },
    });

    const card = container.querySelector('[data-cinder-tool-approval]');
    card && (await fireEvent.keyDown(card, { key: 'Escape' }));
    flushSync();

    expect(onApprovalResolve).toHaveBeenCalledWith('call-1', {
      decision: 'cancel',
      remember: false,
    });
  });

  test('Escape inside a dialog the card hosts (the decision deck) closes the dialog, never cancels the approval', async () => {
    const onApprovalResolve = mock(() => undefined);
    const { container } = render(ToolApprovalPart, {
      props: { part: pendingPart(), onApprovalResolve },
    });

    const card = container.querySelector('[data-cinder-tool-approval]');
    if (!(card instanceof HTMLElement)) throw new Error('Missing approval card');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const later = document.createElement('button');
    dialog.append(later);
    card.append(dialog);

    await fireEvent.keyDown(later, { key: 'Escape' });
    flushSync();

    expect(onApprovalResolve).not.toHaveBeenCalled();
  });

  test('hides default Chat actions while the resolution is in flight', async () => {
    const onApprovalResolve = mock(() => undefined);
    const { container, queryByRole } = render(ToolApprovalPart, {
      props: { part: pendingPart({ resolutionInFlight: true }), onApprovalResolve },
    });

    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    const card = container.querySelector('[data-cinder-tool-approval]');
    card && (await fireEvent.keyDown(card, { key: 'Escape' }));
    expect(onApprovalResolve).not.toHaveBeenCalled();
  });

  test('keeps detail Denying mounted but prevents a second dispatch while the resolution is in flight', async () => {
    const onApprovalResolve = mock(() => undefined);
    const inFlight = render(ToolApprovalPart, {
      props: {
        part: pendingPart({ resolutionInFlight: true }),
        appearance: { resolving: 'deny' },
        onApprovalResolve,
      },
    });
    const denying = inFlight.getByRole('button', { name: 'Denying…' });
    expect(denying.getAttribute('aria-busy')).toBe('true');
    await fireEvent.click(denying);
    expect(onApprovalResolve).not.toHaveBeenCalled();
    const inFlightCard = inFlight.container.querySelector('[data-cinder-tool-approval]');
    inFlightCard && (await fireEvent.keyDown(inFlightCard, { key: 'Escape' }));
    expect(onApprovalResolve).not.toHaveBeenCalled();
    inFlight.unmount();

    const terminal = render(ToolApprovalPart, {
      props: { part: pendingPart({ state: 'approved' }), onApprovalResolve },
    });
    expect(terminal.queryByRole('button', { name: 'Approve' })).toBeNull();
    const card = terminal.container.querySelector('[data-cinder-tool-approval]');
    card && (await fireEvent.keyDown(card, { key: 'Escape' }));
    flushSync();

    expect(onApprovalResolve).toHaveBeenCalledTimes(0);
  });

  test('keeps presentation in Cinder instead of local approval styles', async () => {
    const source = await Bun.file(new URL('./tool-approval-part.svelte', import.meta.url)).text();

    expect(source).toContain('ApprovalCard');
    expect(source).not.toContain('<style>');
    expect(source).not.toContain('.chat-tool-approval');
  });
});
