/// <reference lib="dom" />
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import Ajv2020 from 'ajv/dist/2020';

import {
  formatEditableArguments,
  isApprovalActionable,
  prepareArgumentsPreview,
  resolveEffectiveApprovalState,
} from '@lostgradient/approval-card/components/approval-card/approval-card-state.ts';
import type { ApprovalCardProps } from '@lostgradient/approval-card/components/approval-card/approval-card.types.ts';
import { readComponentSchema } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import {
  expectNoLeakedTimers,
  requiredInstance,
  setupHappyDom,
  trackTimers,
} from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { tick } = await import('svelte');
const { default: ApprovalCard } =
  await import('@lostgradient/approval-card/components/approval-card/approval-card.svelte');
const { default: ActionRendererFixture } =
  await import('@lostgradient/approval-card/components/approval-card/approval-card-action-renderer.fixture.svelte');
const approvalCardSchema = readComponentSchema('approval-card');
const { default: CodeHighlighterContextFixture } =
  await import('@lostgradient/code-block/test/fixtures/code-highlighter-context-fixture.svelte');

afterEach(() => {
  cleanup();
  if (jest.isFakeTimers()) {
    jest.useRealTimers();
  }
  jest.restoreAllMocks();
  document.body.replaceChildren();
});

// An approval that passed the time its request set says when, in the viewer's zone.
const EXPIRED_NOTICE =
  /^This approval expired at \d{1,2}:\d{2} [AP]M \w+, the time its request set\.$/;

function approvalCardProps(overrides: Partial<ApprovalCardProps> = {}): ApprovalCardProps {
  return {
    tool: { name: 'deploy-cloud', risk: 'medium' },
    sandbox: {
      provider: 'codex',
      name: 'workspace-write',
      workingDir: '/workspace/project',
    },
    operation: {
      kind: 'command',
      command: 'bun run --filter=@lostgradient/cinder test',
      filesTouched: ['components/core/src/components/approval-card/approval-card.svelte'],
      argsPreview: { dryRun: false, retries: 1 },
    },
    env: ['DATABASE_URL=postgres://fake-secret-value', 'OPENAI_API_KEY'],
    snapshotId: 'snapshot-123',
    policyVersion: 'policy-2026-06',
    idempotencyKey: 'approval-card-test-key',
    state: 'pending',
    rememberScope: 'the rest of this chat',
    onResolve: () => undefined,
    ...overrides,
  };
}

describe('ApprovalCard', () => {
  test('renders guarded controls through the action renderer', async () => {
    const onResolve = mock(() => undefined);
    const { getByTestId, getByRole } = render(ActionRendererFixture, { onResolve });
    const approve = getByRole('button', { name: 'Approve' });
    expect(getByTestId('custom-action-renderer').contains(approve)).toBe(true);
    await fireEvent.click(approve);
    expect(onResolve).not.toHaveBeenCalled();
    await fireEvent.click(approve);
    expect(onResolve).toHaveBeenCalledTimes(1);
  });
  test('draws its heading as the first row of the body, on the card fill with no band', () => {
    const styles = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    const ownedHeaderRule = styles.match(/\.cinder-approval-card__header\s*\{[^}]*\}/)?.[0] ?? '';
    expect(ownedHeaderRule).not.toContain('background');
    expect(ownedHeaderRule).not.toContain('padding');
    expect(ownedHeaderRule).not.toContain('border');

    const { container } = render(ApprovalCard, { ...approvalCardProps() });
    expect(container.querySelector('.cinder-card__header')).toBeNull();
    const body = container.querySelector('.cinder-approval-card__body');
    expect(body?.firstElementChild?.classList.contains('cinder-approval-card__header')).toBe(true);
  });

  test('imports JsonEditor through its public component subpath', () => {
    const actionsSource = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card-actions.svelte',
        import.meta.url,
      ),
      'utf8',
    );

    expect(actionsSource).toContain(
      "from '@lostgradient/json-editor/components/json-editor/index.ts'",
    );
    expect(actionsSource).not.toContain(
      "from '@lostgradient/json-editor/components/json-editor/json-editor.svelte'",
    );
  });

  test('schema represents the required operation prop', () => {
    expect(approvalCardSchema.required).toContain('operation');
    expect(approvalCardSchema.properties).toHaveProperty('operation');
    expect(approvalCardSchema.metadata?.unsupportedProps?.map((prop) => prop.name)).toEqual([
      'actionRenderer',
      'context',
      'decisionReview',
      'detailPreview',
      'onAskAgain',
      'onResolve',
    ]);
  });

  test('schema accepts nested JSON argument previews', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(approvalCardSchema);

    expect(
      validate({
        tool: { name: 'deploy-cloud', risk: 'medium' },
        operation: {
          kind: 'other',
          argsPreview: {
            filters: {
              include: {
                branch: 'main',
              },
            },
          },
        },
        policyVersion: 'policy-2026-06',
        idempotencyKey: 'approval-card-test-key',
        state: 'pending',
      }),
    ).toBe(true);
    expect(validate.errors).toBeNull();
  });

  test('schema accepts nested array argument previews', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(approvalCardSchema);

    expect(
      validate({
        tool: { name: 'deploy-cloud', risk: 'medium' },
        operation: {
          kind: 'other',
          argsPreview: [['cmd', 'arg'], { nested: [['branch', 'main']] }],
        },
        policyVersion: 'policy-2026-06',
        idempotencyKey: 'approval-card-test-key',
        state: 'pending',
      }),
    ).toBe(true);
    expect(validate.errors).toBeNull();
  });

  test('schema rejects command approvals without command payloads', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(approvalCardSchema);

    expect(
      validate({
        tool: { name: 'deploy-cloud', risk: 'medium' },
        operation: {
          kind: 'command',
        },
        policyVersion: 'policy-2026-06',
        idempotencyKey: 'approval-card-test-key',
        state: 'pending',
      }),
    ).toBe(false);
  });

  test('schema rejects patch approvals without diff payloads', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(approvalCardSchema);

    expect(
      validate({
        tool: { name: 'deploy-cloud', risk: 'medium' },
        operation: {
          kind: 'patch',
        },
        policyVersion: 'policy-2026-06',
        idempotencyKey: 'approval-card-test-key',
        state: 'pending',
      }),
    ).toBe(false);
  });

  test('schema rejects file-write approvals without touched files', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(approvalCardSchema);
    const basePayload = {
      tool: { name: 'write-file', risk: 'high' },
      policyVersion: 'policy-2026-06',
      idempotencyKey: 'approval-card-test-key',
      state: 'pending',
    };

    expect(
      validate({
        ...basePayload,
        operation: {
          kind: 'file-write',
        },
      }),
    ).toBe(false);

    expect(
      validate({
        ...basePayload,
        operation: {
          kind: 'file-write',
          filesTouched: [],
        },
      }),
    ).toBe(false);

    expect(
      validate({
        ...basePayload,
        operation: {
          kind: 'file-write',
          filesTouched: ['src/new-file.ts'],
        },
      }),
    ).toBe(true);
    expect(validate.errors).toBeNull();
  });

  test('resolves already-expired approvals before timer state initializes', () => {
    const expirationTimestamp = Date.parse('2026-06-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockReturnValue(expirationTimestamp);

    expect(resolveEffectiveApprovalState('pending', expirationTimestamp, undefined)).toBe(
      'expired',
    );
    expect(isApprovalActionable('pending', expirationTimestamp, undefined)).toBe(false);
    expect(isApprovalActionable('pending', expirationTimestamp, expirationTimestamp - 1)).toBe(
      true,
    );
    expect(resolveEffectiveApprovalState('pending', expirationTimestamp, expirationTimestamp)).toBe(
      'expired',
    );
    expect(isApprovalActionable('pending', expirationTimestamp, expirationTimestamp)).toBe(false);
  });

  test('keeps unserializable argument previews visible without truncation metadata', () => {
    const circularPreview: Record<string, unknown> = { command: 'deploy' };
    circularPreview['self'] = circularPreview;

    const preview = prepareArgumentsPreview(circularPreview);
    expect(preview.value).toBe(circularPreview);
    expect(preview.truncated).toBe(false);
  });

  test('falls back to an empty editable JSON object for unserializable argument previews', () => {
    const circularPreview: Record<string, unknown> = { command: 'deploy' };
    circularPreview['self'] = circularPreview;

    expect(formatEditableArguments(circularPreview)).toBe('{}');
  });

  test('renders as an article without nested region landmarks', () => {
    const { getByRole, queryAllByRole } = render(ApprovalCard, { ...approvalCardProps() });

    expect(getByRole('article', { name: 'Approval required for deploy-cloud' })).toBeTruthy();
    expect(queryAllByRole('region')).toHaveLength(0);
  });

  test('renders pending approval details', () => {
    const { container, getByRole } = render(ApprovalCard, { ...approvalCardProps() });

    expect(container.textContent).toContain('deploy-cloud');
    expect(getByRole('img', { name: 'Medium risk' })).toBeTruthy();
    expect(getByRole('group', { name: 'Approval status' })).toBeTruthy();
    expect(getByRole('group', { name: 'Approval actions' })).toBeTruthy();
    expect(getByRole('button', { name: 'Approve' }).getAttribute('type')).toBe('button');
  });

  test('renders the risk level as a named, focusable signal image per risk level', () => {
    for (const risk of ['low', 'medium', 'high'] as const) {
      const { getByRole, unmount } = render(ApprovalCard, {
        ...approvalCardProps({ tool: { name: 'deploy-cloud', risk } }),
      });

      const expectedName =
        risk === 'low' ? 'Low risk' : risk === 'medium' ? 'Medium risk' : 'High risk';
      const icon = getByRole('img', { name: expectedName });
      expect(icon.getAttribute('tabindex')).toBe('0');
      expect(icon.getAttribute('data-cinder-risk')).toBe(risk);
      unmount();
    }
  });

  test('renders headings at the configured level', () => {
    const { container, unmount } = render(ApprovalCard, { ...approvalCardProps() });
    expect(container.querySelector('h3.cinder-approval-card__title')).not.toBeNull();
    expect(container.querySelector('h4.cinder-approval-card__section-title')).not.toBeNull();
    unmount();

    const { container: leveled } = render(ApprovalCard, {
      ...approvalCardProps({ headingLevel: 2 }),
    });
    expect(leveled.querySelector('h2.cinder-approval-card__title')).not.toBeNull();
    expect(leveled.querySelector('h3.cinder-approval-card__section-title')).not.toBeNull();
  });

  test('renders no action buttons when onResolve is absent', () => {
    const { onResolve: _onResolve, ...withoutResolve } = approvalCardProps();
    const { queryByRole } = render(ApprovalCard, withoutResolve);

    expect(queryByRole('group', { name: 'Approval actions' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('checkbox')).toBeNull();
  });

  test('renders no action buttons and does not throw when onResolve is a truthy non-function', () => {
    const { queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({ onResolve: 'not-a-function' as unknown as () => void }),
    });

    expect(queryByRole('group', { name: 'Approval actions' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('orders actions with the primary decision last, matching the dialog convention', () => {
    const { getByRole } = render(ApprovalCard, {
      ...approvalCardProps({ editableArgs: true }),
    });

    const actionGroup = getByRole('group', { name: 'Approval actions' });
    const buttons = Array.from(actionGroup.querySelectorAll('button')).map((button) =>
      button.textContent?.trim(),
    );

    // Add note opens the row at its start; the decisions follow, the primary last.
    expect(buttons).toEqual(['Add note', 'Deny', 'Approve with edits', 'Approve']);
  });

  test('does not render a Remember action button', () => {
    const { queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({ editableArgs: true }),
    });

    expect(queryByRole('button', { name: 'Remember' })).toBeNull();
  });

  test('emits a complete approval resolution when approving as presented', async () => {
    const onResolve = mock();

    const { getByRole } = render(ApprovalCard, {
      ...approvalCardProps({ editableArgs: false, onResolve }),
    });

    const rememberCheckbox = requiredInstance(
      getByRole('checkbox', {
        name: 'Allow deploy-cloud for the rest of this chat',
      }),
      HTMLInputElement,
    );

    await fireEvent.click(rememberCheckbox);
    await fireEvent.click(getByRole('button', { name: 'Approve' }));

    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve',
      remember: true,
    });
  });

  test('emits reason text and remember state when denying', async () => {
    const onResolve = mock();

    const { getByLabelText, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({ editableArgs: false, onResolve }),
    });

    await fireEvent.click(getByRole('button', { name: 'Add note' }));
    await fireEvent.input(getByLabelText('Note Optional'), {
      target: { value: 'Outside the deployment window.' },
    });
    await fireEvent.click(
      getByRole('checkbox', { name: 'Allow deploy-cloud for the rest of this chat' }),
    );
    await fireEvent.click(getByRole('button', { name: 'Deny' }));

    expect(onResolve).toHaveBeenCalledWith({
      decision: 'deny',
      reason: 'Outside the deployment window.',
      remember: true,
    });
  });

  test('starts with a host-owned decision note when requested', () => {
    const { getByLabelText } = render(ApprovalCard, {
      ...approvalCardProps({
        reason: 'Keep this review-specific note.',
        noteInitiallyOpen: true,
      }),
    });

    expect(requiredInstance(getByLabelText('Note Optional'), HTMLTextAreaElement).value).toBe(
      'Keep this review-specific note.',
    );
  });

  test('offers no Dismiss: Deny and Approve are the only decisions on screen', () => {
    const { queryByRole } = render(ApprovalCard, { ...approvalCardProps() });

    expect(queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  test('resets resolution reason and remember state when the approval request changes', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({
        onResolve,
        idempotencyKey: 'approval-one',
      }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    await fireEvent.input(view.getByLabelText('Note Optional'), {
      target: { value: 'Applies only to the first approval.' },
    });
    await fireEvent.click(
      view.getByRole('checkbox', { name: 'Allow deploy-cloud for the rest of this chat' }),
    );

    await view.rerender({
      ...approvalCardProps({
        onResolve,
        idempotencyKey: 'approval-two',
      }),
    });

    // A new request starts with the note closed and empty.
    expect(view.queryByLabelText('Note Optional')).toBeNull();
    await fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    expect(requiredInstance(view.getByLabelText('Note Optional'), HTMLTextAreaElement).value).toBe(
      '',
    );
    expect(
      requiredInstance(
        view.getByRole('checkbox', {
          name: 'Allow deploy-cloud for the rest of this chat',
        }),
        HTMLInputElement,
      ).checked,
    ).toBe(false);

    await fireEvent.click(view.getByRole('button', { name: 'Approve' }));
    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve',
      remember: false,
    });
  });

  test('preserves in-progress reason text and remember state across an unrelated host re-render', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({ onResolve, idempotencyKey: 'approval-one' }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    await fireEvent.input(view.getByLabelText('Note Optional'), {
      target: { value: 'Still drafting this reason.' },
    });
    await fireEvent.click(
      view.getByRole('checkbox', { name: 'Allow deploy-cloud for the rest of this chat' }),
    );

    // Same idempotencyKey — the host re-rendered for some unrelated reason
    // (e.g. a countdown tick elsewhere on the page), not because a new
    // approval request arrived. The draft must survive this.
    await view.rerender({
      ...approvalCardProps({ onResolve, idempotencyKey: 'approval-one', snapshotId: 'snap-2' }),
    });

    expect(requiredInstance(view.getByLabelText('Note Optional'), HTMLTextAreaElement).value).toBe(
      'Still drafting this reason.',
    );
    expect(
      requiredInstance(
        view.getByRole('checkbox', {
          name: 'Allow deploy-cloud for the rest of this chat',
        }),
        HTMLInputElement,
      ).checked,
    ).toBe(true);
  });

  test('shows the arguments an approver signs off on as fields, with the exact JSON a click away', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: { kind: 'command', command: 'run', argsPreview: { count: 1, label: '1' } },
      }),
    });
    expect(container.querySelector('.cinder-json-viewer')).toBeNull();
    await fireEvent.click(getByRole('button', { name: /^Arguments/ }));
    await fireEvent.click(getByRole('radio', { name: 'JSON' }));
    expect(container.querySelector('.cinder-json-viewer')).not.toBeNull();
    expect(container.textContent).toContain('"1"');
  });

  test('edits arguments as JSON before approving with edits', async () => {
    const onResolve = mock();
    const { getByLabelText, getByRole, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    const editToggle = getByRole('button', { name: 'Approve with edits' });
    expect(editToggle.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('button', { name: 'Approve' })).not.toBeNull();

    await fireEvent.click(editToggle);
    expect(editToggle.getAttribute('aria-expanded')).toBe('true');
    // The edit panel's own confirm is the one way to approve while it is open, so a second Approve
    // beside it cannot send the original arguments by mistake.
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();

    const textarea = requiredInstance(getByLabelText('Edited arguments JSON'), HTMLTextAreaElement);
    expect(textarea.value).toContain('"force": false');

    await fireEvent.input(textarea, { target: { value: '{ broken' } });
    const invalidConfirmButton = requiredInstance(
      getByRole('button', {
        name: 'Confirm edited approval',
      }),
      HTMLButtonElement,
    );
    expect(invalidConfirmButton.disabled).toBe(true);
    expect(getByRole('alert').textContent).toContain('valid JSON');

    await fireEvent.input(textarea, { target: { value: '{ "force": true }' } });
    expect(queryByRole('alert')).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Confirm edited approval' }));

    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve_with_edits',
      editedArgs: { force: true },
      remember: false,
    });
  });

  test('moves focus into the JSON editor when it opens', async () => {
    const { getByLabelText, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({ editableArgs: true }),
    });

    await fireEvent.click(getByRole('button', { name: 'Approve with edits' }));
    await tick();

    expect(document.activeElement).toBe(getByLabelText('Edited arguments JSON'));
  });

  test('seeds editable arguments from serialized JSON previews', async () => {
    const onResolve = mock();
    const { getByLabelText, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        operation: {
          kind: 'other',
          argsPreview: '{"force":false,"files":["src/a.ts"]}',
        },
      }),
    });

    await fireEvent.click(getByRole('button', { name: 'Approve with edits' }));

    const textarea = requiredInstance(getByLabelText('Edited arguments JSON'), HTMLTextAreaElement);
    expect(textarea.value).toContain('"force": false');
    expect(textarea.value).toContain('"files"');

    await fireEvent.click(getByRole('button', { name: 'Confirm edited approval' }));
    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve_with_edits',
      editedArgs: { force: false, files: ['src/a.ts'] },
      remember: false,
    });
  });

  test('preserves null arguments when approving with edits without changes', async () => {
    const onResolve = mock();
    const { getByLabelText, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        operation: {
          kind: 'other',
          argsPreview: null,
        },
      }),
    });

    await fireEvent.click(getByRole('button', { name: 'Approve with edits' }));

    const textarea = requiredInstance(getByLabelText('Edited arguments JSON'), HTMLTextAreaElement);
    expect(textarea.value).toBe('null');

    await fireEvent.click(getByRole('button', { name: 'Confirm edited approval' }));

    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve_with_edits',
      editedArgs: null,
      remember: false,
    });
  });

  test('hides the edit panel and blocks the resolution when editableArgs is disabled after the editor was opened', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    expect(view.getByLabelText('Edited arguments JSON')).toBeTruthy();

    await view.rerender({
      ...approvalCardProps({
        editableArgs: false,
        onResolve,
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    expect(view.queryByLabelText('Edited arguments JSON')).toBeNull();
    expect(view.queryByRole('button', { name: 'Confirm edited approval' })).toBeNull();
    expect(onResolve).not.toHaveBeenCalled();
  });

  test('does not offer edited approval when no preview is provided', () => {
    const { queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        operation: {
          kind: 'other',
        },
      }),
    });

    expect(queryByRole('button', { name: 'Approve with edits' })).toBeNull();
  });

  test('reseeds editable arguments when the approval request changes', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-one',
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    const staleTextarea = requiredInstance(
      view.getByLabelText('Edited arguments JSON'),
      HTMLTextAreaElement,
    );
    await fireEvent.input(staleTextarea, { target: { value: '{ "force": true }' } });

    await view.rerender({
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-two',
        operation: {
          kind: 'other',
          argsPreview: { force: false, region: 'iad' },
        },
      }),
    });

    expect(view.queryByLabelText('Edited arguments JSON')).toBeNull();

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    const nextTextarea = requiredInstance(
      view.getByLabelText('Edited arguments JSON'),
      HTMLTextAreaElement,
    );
    expect(nextTextarea.value).toContain('"region": "iad"');
    expect(nextTextarea.value).not.toContain('"force": true');
  });

  test('closes the edit panel when argsPreview changes for the SAME approval request', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-one',
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    expect(view.getByLabelText('Edited arguments JSON')).toBeTruthy();

    // Same idempotencyKey — the host revised the live arguments (e.g. a
    // websocket update) while the editor was open, not a new request.
    await view.rerender({
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-one',
        operation: {
          kind: 'other',
          argsPreview: { force: true },
        },
      }),
    });

    expect(view.queryByLabelText('Edited arguments JSON')).toBeNull();

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    const reopenedTextarea = requiredInstance(
      view.getByLabelText('Edited arguments JSON'),
      HTMLTextAreaElement,
    );
    expect(reopenedTextarea.value).toContain('"force": true');
  });

  test('closes the edit panel when the request changes even if the new arguments serialize identically', async () => {
    const onResolve = mock();
    const view = render(ApprovalCard, {
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-one',
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Approve with edits' }));
    expect(view.getByLabelText('Edited arguments JSON')).toBeTruthy();

    // A genuinely NEW request (different idempotencyKey) whose arguments
    // happen to serialize to the exact same text as the previous request's.
    // The argumentsValue-snapshot comparison alone wouldn't see a change
    // here — the identity change itself must still close the editor.
    await view.rerender({
      ...approvalCardProps({
        editableArgs: true,
        onResolve,
        idempotencyKey: 'approval-two',
        operation: {
          kind: 'other',
          argsPreview: { force: false },
        },
      }),
    });

    expect(view.queryByLabelText('Edited arguments JSON')).toBeNull();
  });

  test('shows a string argsPreview quoted in the JSON view and copies the original, un-quoted value', async () => {
    const writeText = mock(async () => undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const { container, getByRole } = render(ApprovalCard, {
        ...approvalCardProps({
          operation: {
            kind: 'other',
            argsPreview: '--force',
          },
        }),
      });

      await fireEvent.click(getByRole('button', { name: /^Arguments/ }));
      await fireEvent.click(getByRole('radio', { name: 'JSON' }));
      const viewer = container.querySelector('.cinder-json-viewer');
      expect(viewer?.textContent).toContain('"--force"');

      const copyButton = getByRole('button', { name: 'Copy deploy-cloud arguments' });
      await fireEvent.click(copyButton);
      expect(writeText).toHaveBeenCalledWith('--force');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  test('scopes the arguments copy button name to the tool, so multiple cards on one page stay unambiguous', () => {
    render(ApprovalCard, {
      ...approvalCardProps({ tool: { name: 'deploy-cloud', risk: 'medium' } }),
    });
    render(ApprovalCard, {
      ...approvalCardProps({ tool: { name: 'rotate-secret', risk: 'high' } }),
    });

    expect(
      document.body.querySelector('[aria-label="Copy deploy-cloud arguments"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector('[aria-label="Copy rotate-secret arguments"]'),
    ).not.toBeNull();
  });

  test('truncates large argument previews and renders every touched file', () => {
    const filesTouched = Array.from({ length: 8 }, (_, index) => `src/file-${index + 1}.ts`);
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: {
          kind: 'file-write',
          filesTouched,
          argsPreview: { payload: `start-${'x'.repeat(10_000)}` },
        },
      }),
    });

    expect(container.textContent).toContain('Truncated');
    expect(container.textContent).toContain('8 files touched');
    for (const file of filesTouched) {
      expect(container.textContent).toContain(file);
    }
  });

  test('collapses duplicate touched files into a single row', () => {
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: {
          kind: 'file-write',
          filesTouched: ['src/repeated.ts', 'src/repeated.ts'],
        },
      }),
    });

    expect(
      Array.from(container.querySelectorAll('.cinder-approval-card__file-path')).map((item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(['src/repeated.ts']);
    expect(container.textContent).toContain('File touched');
    expect(container.textContent).not.toContain('1 file');
  });

  test('marks each touched file with a glyph, mutes its directory and keeps the path whole', () => {
    const files = ['packages/components/src/run-step-timeline.svelte', 'README.md'];
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({ operation: { kind: 'patch', filesTouched: files, diff: '+a' } }),
    });

    const heading = container.querySelector('.cinder-approval-card__section-title');
    expect(heading?.textContent?.trim()).toBe('2 files touched');
    expect(container.querySelector('.cinder-approval-card__section .cinder-badge')).toBeNull();
    const rows = Array.from(container.querySelectorAll('.cinder-approval-card__file'));
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(row.querySelector('svg.cinder-approval-card__file-icon')).not.toBeNull();
      // The path's text is the path exactly, with nothing between the directory and the name.
      expect(row.querySelector('.cinder-approval-card__file-path')?.textContent).toBe(files[index]);
    }
    expect(
      Array.from(rows[0]?.querySelectorAll('.cinder-approval-card__file-directory') ?? []).map(
        (segment) => segment.textContent,
      ),
    ).toEqual(['packages/', 'components/', 'src/']);
    expect(rows[0]?.querySelector('.cinder-approval-card__file-name')?.textContent).toBe(
      'run-step-timeline.svelte',
    );
    expect(rows[1]?.querySelector('.cinder-approval-card__file-directory')).toBeNull();
    // The glyph says what happens to the file: a patch, a write and anything else each draw their own.
    const glyphFor = (kind: 'patch' | 'file-write' | 'other') =>
      render(ApprovalCard, {
        ...approvalCardProps({ operation: { kind, filesTouched: ['a.ts'], diff: '+a' } }),
      }).container.querySelector('.cinder-approval-card__file-icon')?.innerHTML;
    expect(new Set([glyphFor('patch'), glyphFor('file-write'), glyphFor('other')]).size).toBe(3);
  });

  test('renders a copy button for each touched file path', async () => {
    const writeText = mock(async () => undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const { getByRole } = render(ApprovalCard, {
        ...approvalCardProps({
          operation: {
            kind: 'file-write',
            filesTouched: ['src/new-file.ts'],
          },
        }),
      });

      await fireEvent.click(getByRole('button', { name: 'Copy path src/new-file.ts' }));
      expect(writeText).toHaveBeenCalledWith('src/new-file.ts');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  test('renders environment names as plain text without leaking supplied values', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        env: ['DATABASE_URL=postgres://fake-secret-value', 'ANTHROPIC_API_KEY'],
      }),
    });

    await fireEvent.click(getByRole('button', { name: 'Details' }));

    expect(container.textContent).toContain('DATABASE_URL');
    expect(container.textContent).toContain('ANTHROPIC_API_KEY');
    expect(
      container
        .querySelector('.cinder-approval-card__environment-list')
        ?.getAttribute('aria-label'),
    ).toContain('values are never shown');
    expect(container.innerHTML).not.toContain('postgres://fake-secret-value');
    expect(container.querySelector('.cinder-secret-value-field')).toBeNull();
  });

  test('deduplicates sanitized environment names', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        env: [
          'DATABASE_URL=postgres://fake-secret-value',
          'DATABASE_URL',
          'DATABASE_URL=postgres://other-fake-secret-value',
        ],
      }),
    });

    await fireEvent.click(getByRole('button', { name: 'Details' }));

    const items = Array.from(
      container.querySelectorAll('.cinder-approval-card__environment-list li'),
    );
    expect(items).toHaveLength(1);
    expect(container.innerHTML).not.toContain('postgres://fake-secret-value');
    expect(container.innerHTML).not.toContain('postgres://other-fake-secret-value');
  });

  test('renders commands with a CodeBlock and no language header chip', () => {
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: {
          kind: 'command',
          command: 'bun run components:check',
          argsPreview: { package: '@lostgradient/cinder' },
        },
      }),
    });

    const codeBlock = container.querySelector<HTMLElement>('.cinder-code-block');
    expect(codeBlock).not.toBeNull();
    expect(codeBlock?.querySelector('.cinder-code-block__language')).toBeNull();
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toContain(
      'bun run components:check',
    );
  });

  test('renders patch operations as unified diff code', () => {
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: {
          kind: 'patch',
          filesTouched: ['src/approval.ts'],
          diff: 'diff --git a/src/approval.ts b/src/approval.ts\n+export const approved = true;',
          argsPreview: { mode: 'patch' },
        },
      }),
    });

    const codeBlock = container.querySelector<HTMLElement>('.cinder-code-block');
    expect(codeBlock).not.toBeNull();
    expect(codeBlock?.querySelector('.cinder-code-block__language')).toBeNull();
    expect(container.textContent).toContain('diff --git a/src/approval.ts b/src/approval.ts');
    expect(container.textContent).toContain('export const approved = true;');
  });

  test('renders the command unhighlighted when no ancestor publishes a highlighter', async () => {
    const { container } = render(ApprovalCard, { ...approvalCardProps() });
    await tick();
    await Promise.resolve();

    expect(container.querySelector('.cinder-code-block__highlighted')).toBeNull();
    expect(container.querySelector('.cinder-code-block__code')?.textContent).toBe(
      'bun run --filter=@lostgradient/cinder test',
    );
  });

  test('highlights the command as shell and the patch as diff through the context highlighter', async () => {
    const highlighter = mock(
      (code: string, language: string) =>
        `<pre class="shiki context-highlighted" data-language="${language}"><code>${code}</code></pre>`,
    );

    const command = render(CodeHighlighterContextFixture, {
      highlighter,
      component: ApprovalCard,
      childProps: approvalCardProps(),
    });
    await waitFor(() => {
      expect(
        command.container.querySelector('.cinder-code-block__highlighted .context-highlighted'),
      ).not.toBeNull();
    });
    expect(highlighter).toHaveBeenCalledWith('bun run --filter=@lostgradient/cinder test', 'shell');
    command.unmount();

    const diff = 'diff --git a/src/approval.ts b/src/approval.ts\n+export const approved = true;';
    const patch = render(CodeHighlighterContextFixture, {
      highlighter,
      component: ApprovalCard,
      childProps: approvalCardProps({
        operation: { kind: 'patch', filesTouched: ['src/approval.ts'], diff, argsPreview: {} },
      }),
    });
    await waitFor(() => {
      expect(
        patch.container.querySelector('.cinder-code-block__highlighted [data-language="diff"]'),
      ).not.toBeNull();
    });
    expect(highlighter).toHaveBeenCalledWith(diff, 'diff');
  });

  test('collapses sandbox, environment, and request metadata into one Details disclosure', async () => {
    const { container, getByRole } = render(ApprovalCard, { ...approvalCardProps() });

    const trigger = getByRole('button', { name: 'Details' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('/workspace/project');
    expect(container.textContent).not.toContain('DATABASE_URL');
    expect(container.textContent).not.toContain('policy-2026-06');

    await fireEvent.click(trigger);

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('/workspace/project');
    expect(container.textContent).toContain('workspace-write');
    expect(container.textContent).toContain('DATABASE_URL');
    expect(container.textContent).toContain('policy-2026-06');
    expect(container.textContent).toContain('approval-card-test-key');
    expect(container.textContent).toContain('snapshot-123');
  });

  test('transitions pending approvals to an expired read-only state without firing callbacks', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });

    const onResolve = mock();
    const { getByRole, getByText, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: new Date(now.getTime() + 1_000).toISOString(),
        onResolve,
      }),
    });

    await tick();
    expect(getByText('Expires in 1s')).toBeTruthy();

    jest.advanceTimersByTime(1_000);
    await tick();

    expect(getByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(getByRole('img', { name: 'Expired' })).toBeTruthy();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(onResolve).not.toHaveBeenCalled();
  });

  test('blocks resolutions at the exact expiration deadline', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });
    const onResolve = mock();

    const { getByRole, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: new Date(now.getTime() + 250).toISOString(),
        onResolve,
      }),
    });

    await tick();
    const approveButton = getByRole('button', { name: 'Approve' });

    jest.advanceTimersByTime(250);
    await fireEvent.click(approveButton);

    expect(onResolve).not.toHaveBeenCalled();

    await tick();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('syncs the visible expired state when an overdue action is attempted before the timer fires', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z').getTime();
    const dateNow = jest.spyOn(Date, 'now').mockReturnValue(now);
    const onResolve = mock();

    const { getByRole, getByText, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: new Date(now + 60_000).toISOString(),
        onResolve,
      }),
    });

    await tick();
    const approveButton = getByRole('button', { name: 'Approve' });

    dateNow.mockReturnValue(now + 60_001);
    await fireEvent.click(approveButton);
    await tick();

    expect(onResolve).not.toHaveBeenCalled();
    expect(getByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('renders past expiration as expired after mount without action buttons', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });

    const { getByRole, getByText, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: new Date(now.getTime() - 1_000).toISOString(),
      }),
    });

    await tick();

    expect(getByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(getByRole('img', { name: 'Expired' })).toBeTruthy();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('treats invalid expiration timestamps as no expiration', async () => {
    const onResolve = mock();

    const { getByRole, queryByText } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: 'not-an-iso-date',
        onResolve,
      }),
    });

    await tick();

    expect(
      queryByText('No approval actions are available because this request is expired.'),
    ).toBeNull();
    expect(getByRole('article').getAttribute('data-cinder-state')).toBe('pending');

    await fireEvent.click(getByRole('button', { name: 'Approve' }));

    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
  });

  test('renders already-expired approvals read-only on the initial render', () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });

    const { getByRole, getByText, queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        expiresAt: new Date(now.getTime() - 1_000).toISOString(),
      }),
    });

    expect(getByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(getByRole('img', { name: 'Expired' })).toBeTruthy();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('cleans up countdown timers on destroy', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
    const timers = trackTimers();

    try {
      const { unmount } = render(ApprovalCard, {
        ...approvalCardProps({
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        }),
      });
      await tick();

      expect(timers.active().size).toBeGreaterThan(0);
      unmount();
      expectNoLeakedTimers(timers.active());
    } finally {
      timers.release();
    }
  });

  test('renders read-only summaries without action buttons for terminal states', () => {
    for (const state of [
      'approved',
      'approved_with_edits',
      'denied',
      'expired',
      'cancelled',
    ] as const) {
      const { container, getByText, queryByRole, unmount } = render(ApprovalCard, {
        ...approvalCardProps({ state }),
      });

      expect(
        getByText(
          `No approval actions are available because this request is ${
            state === 'cancelled' ? 'canceled' : state.replaceAll('_', ' ')
          }.`,
        ),
      ).toBeTruthy();
      expect(
        container
          .querySelector('.cinder-approval-card__readonly-summary')
          ?.getAttribute('data-cinder-state'),
      ).toBe(state);
      expect(queryByRole('group', { name: 'Approval actions' })).toBeNull();
      unmount();
    }
  });

  test('renders cancelled terminal copy with American spelling', () => {
    const { getByText } = render(ApprovalCard, {
      ...approvalCardProps({ state: 'cancelled' }),
    });

    expect(getByText('Canceled')).toBeTruthy();
    expect(
      getByText('No approval actions are available because this request is canceled.'),
    ).toBeTruthy();

    const decision = render(ApprovalCard, {
      ...approvalCardProps({ state: 'cancelled', layout: 'decision' }),
    });
    expect(
      decision.getByRole('heading', {
        name: /^Canceled before a decision:/,
      }),
    ).toBeTruthy();
  });
});

type RowOverrides = { [Key in keyof ApprovalCardProps]?: ApprovalCardProps[Key] | undefined };

/** The refund approval of the sample world as a row; an override of `undefined` removes the prop. */
function refundRow(overrides: RowOverrides = {}): ApprovalCardProps {
  const merged: RowOverrides = {
    ...approvalCardProps({
      layout: 'row',
      question: 'Refund order 4471 for $42.00?',
      tool: { name: 'issue-refund', label: 'Issue refund', risk: 'high', irreversible: true },
      operation: {
        kind: 'other',
        argsPreview: { orderId: 4471, amount: '$42.00', reason: 'Arrived damaged' },
      },
      source: 'Tool runner',
      requestedAt: '2026-11-02T10:38:00.000Z',
      now: new Date('2026-11-02T10:42:00.000Z'),
      consequence: 'Sends $42.00 back to the original card',
    }),
    rememberScope: undefined,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as ApprovalCardProps;
}

function squash(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** The closed disclosure remains in the DOM but is intentionally outside the accessibility tree. */
function inputGroup(container: HTMLElement): HTMLElement {
  const input = container.querySelector<HTMLElement>('.cinder-approval-card__input-list');
  if (input === null) throw new Error('Expected an approval Input disclosure.');
  return input;
}

describe('ApprovalCard card layout anatomy', () => {
  test('reads the title, the command, the files, then the decision, with arguments and Details closed', async () => {
    const { container, getByRole } = render(ApprovalCard, { ...approvalCardProps() });

    const body = requiredInstance(
      container.querySelector('.cinder-approval-card__body'),
      HTMLElement,
    );
    const argumentsToggle = getByRole('button', { name: /^Arguments/ });
    const detailsToggle = getByRole('button', { name: 'Details' });
    const order = [
      body.querySelector('.cinder-approval-card__header'),
      body.querySelector('.cinder-code-block'),
      body.querySelector('.cinder-approval-card__file-list'),
      argumentsToggle,
      detailsToggle,
      getByRole('group', { name: 'Approval actions' }),
    ];
    for (const [index, element] of order.entries()) {
      expect(element).not.toBeNull();
      const next = order[index + 1];
      if (next) {
        expect(element!.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }
    }

    // Both disclosures start closed: the summary line shows, the inspector and the details wait.
    expect(argumentsToggle.getAttribute('aria-expanded')).toBe('false');
    // The title already names the tool, so the closed line does not say it again.
    expect(squash(argumentsToggle.textContent)).toBe('Arguments Dry run No Retries 1');
    const argumentsRegion = requiredInstance(
      document.getElementById(argumentsToggle.getAttribute('aria-controls') ?? ''),
      HTMLElement,
    );
    expect(argumentsRegion.hidden).toBe(true);
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('policy-2026-06');
    // Flat lines in the card, not a bordered box inside it.
    expect(container.querySelector('.cinder-collapsible')).toBeNull();

    await fireEvent.click(argumentsToggle);
    expect(argumentsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(argumentsRegion.hidden).toBe(false);
    // The inspector it opens keeps the tool's name for its copy button.
    expect(getByRole('button', { name: 'Copy deploy-cloud arguments' })).not.toBeNull();
  });

  test('gives arguments that only repeat the command no disclosure of their own', () => {
    const { queryByRole } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: { kind: 'command', command: 'bun test', argsPreview: { command: 'bun test' } },
      }),
    });
    expect(queryByRole('button', { name: /arguments/i })).toBeNull();
  });

  test('stacks who asked, the question, and one line with the tool and its risk', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ layout: 'card', onResolve: undefined }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__eyebrow')?.textContent)).toBe(
      'Approval from Tool runner 4 min ago',
    );
    expect(container.querySelector('.cinder-approval-card__title')?.textContent?.trim()).toBe(
      'Refund order 4471 for $42.00?',
    );
    expect(container.querySelector('.cinder-approval-card__tool-line')).toBeNull();
    expect(squash(container.querySelector('.cinder-approval-card__risk-line')?.textContent)).toBe(
      'Issue refund issue-refund Dangerous Can’t be undone',
    );
    expect(container.querySelector('.cinder-approval-card__consequence')?.textContent).toBe(
      'Sends $42.00 back to the original card',
    );
  });

  test('offers Deny as secondary, a closed note behind Add note and no Allow checkbox for an Always tool', () => {
    const { getByRole, queryByLabelText, queryByRole } = render(ApprovalCard, {
      props: refundRow({ layout: 'card', rememberScope: undefined }),
    });

    expect(
      getByRole('button', { name: 'Deny' }).classList.contains('button-variant-secondary'),
    ).toBe(true);
    expect(queryByLabelText('Note')).toBeNull();
    expect(getByRole('group', { name: 'Approval actions' }).textContent).toContain('Add note');
    expect(queryByRole('checkbox')).toBeNull();
  });

  test('keeps the read-only summary flat: no border, radius, padding or fill of its own', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    const rules = [...css.matchAll(/\.cinder-approval-card__readonly-summary[^{]*\{([^}]*)\}/g)];

    expect(rules.length).toBeGreaterThan(0);
    for (const [, body] of rules) {
      expect(body).not.toMatch(/(^|[\s;])(border[a-z-]*|padding[a-z-]*|background[a-z-]*)\s*:/);
    }
  });

  test('never fills the header with a warning or danger colour', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).not.toMatch(/\[data-cinder-risk='high'\] \.cinder-approval-card__header/);
    expect(css).not.toMatch(/readonly-summary\[data-cinder-state='denied'\]/);
    // Only the inline failure message is red-toned; no surface or header ever is.
    // The facts line's "Can’t be undone" is the one other danger text, never a fill.
    expect(
      css
        .replace(/\.cinder-approval-card__failure \{[^}]*\}/, '')
        .replace(
          /\.cinder-approval-card__facts-line-fact\[data-cinder-tone='danger'\] \{[^}]*\}/,
          '',
        ),
    ).not.toContain('--cinder-status-danger');
  });

  test('shows an unavailable card read-only with its reason', () => {
    const { container, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        layout: 'card',
        state: 'unavailable',
        unavailableReason: 'Release helper is unavailable.',
      }),
    });

    expect(container.textContent).toContain('Release helper is unavailable.');
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('ApprovalCard row layout', () => {
  // COR-2438: the owner's approval of a read-only tool with no arguments, from "Smoke tester",
  // reads its human name, identifier, risk, source and age, without punctuation used as a separator
  // or an invented empty Input group.
  for (const argsPreview of [{}, '', undefined]) {
    test(`a call with no arguments (${JSON.stringify(argsPreview) ?? 'undefined'}) draws no Input or dot and retains its identifier`, () => {
      const { container, queryByRole } = render(ApprovalCard, {
        props: approvalCardProps({
          layout: 'row',
          question: 'Run Discover agents?',
          tool: { name: 'bureau__discover-agents', label: 'Discover agents', risk: 'low' },
          source: 'Smoke tester',
          requestedAt: Date.now() - 12 * 60_000,
          operation: { kind: 'other', argsPreview },
        }),
      });

      expect(queryByRole('group', { name: 'Input' })).toBeNull();
      expect(container.querySelector('.cinder-approval-card__input')).toBeNull();
      const text = container.textContent ?? '';
      expect(text).not.toContain(String.fromCodePoint(0xb7));
      expect(text).not.toContain('Empty');
      expect(text).toContain('bureau__discover-agents');
      expect(container.querySelector('code')?.textContent).toBe('bureau__discover-agents');
      expect(squash(container.querySelector('.cinder-approval-card__line')?.textContent)).toBe(
        'Discover agents bureau__discover-agents Reads Approval from Smoke tester 12 min ago',
      );
    });
  }

  test('mounts when two argument keys humanize to the same label', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        operation: { kind: 'other', argsPreview: { orderId: 4471, order_id: 4472 } },
      }),
    });

    const rows = [...container.querySelectorAll('.cinder-description-list__row')];
    expect(rows.map((row) => squash(row.querySelector('dt')?.textContent))).toEqual([
      'Order ID',
      'Order ID',
    ]);
    expect(rows.map((row) => squash(row.querySelector('dd')?.textContent))).toEqual([
      '4471',
      '4472',
    ]);
  });

  test('renders the shared approval row: question, irreversible marker, command, closed Input, note, Deny and Approve', async () => {
    const { container, getByRole, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        operation: {
          kind: 'command',
          command: 'refund-order --id 4471',
          argsPreview: { orderId: 4471, amount: '$42.00', reason: 'Arrived damaged' },
        },
      }),
    });

    const article = getByRole('article', { name: 'Refund order 4471 for $42.00?' });
    expect(article.getAttribute('data-cinder-layout')).toBe('row');
    expect(queryByRole('img', { name: 'High risk' })).toBeNull();
    expect(squash(container.querySelector('.cinder-approval-card__row-risk')?.textContent)).toBe(
      'High risk',
    );
    expect(
      squash(container.querySelector('.cinder-approval-card__irreversible')?.textContent),
    ).toBe('Can’t be undone');
    expect(squash(container.querySelector('.cinder-approval-card__line')?.textContent)).toBe(
      'Issue refund issue-refund Dangerous Approval from Tool runner 4 min ago',
    );
    expect(container.querySelector('.cinder-approval-card__consequence')?.textContent).toBe(
      'Sends $42.00 back to the original card',
    );
    // Input begins closed, then opens to the same short, labelled facts the person signs off on.
    const inputToggle = getByRole('button', { name: 'Input' });
    const inputId = inputToggle.getAttribute('aria-controls');
    if (inputId === null) throw new Error('Input disclosure must name its controlled group.');
    const input = container.querySelector<HTMLElement>(`[id="${inputId}"]`);
    if (input === null) throw new Error('Input disclosure must control its input group.');

    expect(inputToggle.getAttribute('aria-expanded')).toBe('false');
    expect(input.id).toBe(inputId);
    expect(input.hasAttribute('hidden')).toBe(true);
    await fireEvent.click(inputToggle);
    expect(inputToggle.getAttribute('aria-expanded')).toBe('true');
    expect(input.hidden).toBe(false);
    expect(getByRole('group', { name: 'Input' })).toBe(input);
    expect(
      [...input.querySelectorAll('.cinder-description-list__row')].map((row) =>
        squash(row.textContent),
      ),
    ).toEqual(['Order ID 4471', 'Amount $42.00', 'Reason Arrived damaged']);
    expect(queryByRole('button', { name: /^Show all/ })).toBeNull();
    // The row draws its command as the same CodeBlock the decision layout does.
    expect(
      container.querySelector('.cinder-approval-card__command .cinder-code-block--wrap'),
    ).not.toBeNull();
    expect(container.querySelector('pre.cinder-approval-card__command')).toBeNull();
    expect(getByRole('button', { name: 'Add note' })).not.toBeNull();
    expect(container.querySelector('.cinder-approval-card__details')).toBeNull();
  });

  test('renders an expired row as one receipt with its time and Ask again action', async () => {
    const onAskAgain = mock(() => undefined);
    const { container, getByRole, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        state: 'expired',
        expiresAt: '2026-11-02T10:15:00.000Z',
        onResolve: undefined,
        onAskAgain,
      }),
    });

    expect(
      getByRole('heading', {
        name: 'Expired before a decision: Refund order 4471 for $42.00?',
      }),
    ).toBeTruthy();
    expect(container.querySelectorAll('.cinder-approval-card__row-question')).toHaveLength(1);
    expect(container.querySelector('.cinder-approval-card__settled-row')).not.toBeNull();
    // The time is not in the card: the host writes it under the card, as it writes a message's.
    expect(container.textContent).not.toContain('10:15 AM');
    expect(container.querySelector('.cinder-approval-card__settled-note')?.textContent).toBe(
      'Expired before a decision',
    );
    expect(container.querySelector('.cinder-approval-card__line')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__risk-icon')).toBeNull();
    expect(queryByRole('img', { name: 'High risk' })).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Ask again' }));
    expect(onAskAgain).toHaveBeenCalledTimes(1);
  });

  test('does not repeat a command-only preview in the row input', () => {
    const { container, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        operation: {
          kind: 'command',
          command: 'refund-order --id 4471',
          argsPreview: { command: 'refund-order --id 4471' },
        },
      }),
    });

    expect(container.querySelector('.cinder-approval-card__command')).not.toBeNull();
    expect(queryByRole('group', { name: 'Input' })).toBeNull();
  });

  test('keeps the row input when a command preview has additional values', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        operation: {
          kind: 'command',
          command: 'refund-order --id 4471',
          argsPreview: { command: 'refund-order --id 4471', orderId: 4471 },
        },
      }),
    });

    expect(container.querySelector('.cinder-approval-card__command')).not.toBeNull();
    expect(
      [...inputGroup(container).querySelectorAll('.cinder-description-list__row')].map((row) =>
        squash(row.textContent),
      ),
    ).toEqual(['Command refund-order --id 4471', 'Order ID 4471']);
  });

  test('writes the identifier and risk in the row while keeping the irreversible marker in the title', () => {
    const { container } = render(ApprovalCard, { props: refundRow() });

    expect(container.querySelector('.cinder-approval-card__tool-identifier')?.textContent).toBe(
      'issue-refund',
    );
    expect(container.querySelector('.cinder-approval-card__risk-word')?.textContent).toBe(
      'Dangerous',
    );
    expect(container.querySelector('.cinder-approval-card__irreversible')?.textContent).toBe(
      'Can’t be undone',
    );
    expect(container.querySelector('.cinder-approval-card__undone')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__tool-label')?.textContent).toBe(
      'Issue refund',
    );
  });

  test('leaves out the tool label and the irreversible phrase when they are not given', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        tool: { name: 'issue-refund', risk: 'high' },
        source: 'the agent',
        requestedAt: '2026-11-02T10:40:00.000Z',
      }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__line')?.textContent)).toBe(
      'issue-refund Dangerous Approval from the agent 2 min ago',
    );
    expect(container.querySelector('.cinder-approval-card__undone')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__tool-label')).toBeNull();
  });

  test.each([
    ['low', 'Reads'],
    ['medium', 'Changes things'],
    ['high', 'Dangerous'],
  ] as const)('reads %s risk as the muted word %s', (risk, word) => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ tool: { name: 'issue-refund', risk, irreversible: false } }),
    });

    expect(container.querySelector('.cinder-approval-card__risk-word')?.textContent).toBe(word);
    expect(container.querySelector('.cinder-approval-card')?.getAttribute('data-cinder-risk')).toBe(
      risk,
    );
  });

  test('defaults the question to the tool name', () => {
    const { getByRole } = render(ApprovalCard, { props: approvalCardProps({ layout: 'row' }) });

    expect(getByRole('article', { name: 'Run deploy-cloud?' })).not.toBeNull();
  });

  test('Deny is secondary and Approve is the only primary action', () => {
    const { getByRole, container } = render(ApprovalCard, {
      props: refundRow({ tool: { name: 'issue-refund', label: 'Issue refund', risk: 'medium' } }),
    });

    expect(
      getByRole('button', { name: 'Deny' }).classList.contains('button-variant-secondary'),
    ).toBe(true);
    expect(
      getByRole('button', { name: 'Approve' }).classList.contains('button-variant-primary'),
    ).toBe(true);
    expect(container.querySelectorAll('.button-variant-primary')).toHaveLength(1);
  });

  test('Approve on an action that cannot be undone wears the danger face from the start', () => {
    const { getByRole, container } = render(ApprovalCard, { props: refundRow() });

    expect(
      getByRole('button', { name: 'Approve' }).classList.contains('button-variant-danger'),
    ).toBe(true);
    expect(container.querySelectorAll('.button-variant-primary')).toHaveLength(0);
  });

  test('approve and deny forward resolutions without a note', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { container, getByRole } = render(ApprovalCard, { props: refundRow({ onResolve }) });

    await fireEvent.click(getByRole('button', { name: 'Deny' }));
    await fireEvent.click(getByRole('button', { name: 'Approve' }));

    expect(container.querySelector('.cinder-approval-card__arm-hint')?.textContent).toContain(
      'Reverts in 3 seconds.',
    );
    expect(container.querySelector('.cinder-inline-confirm__armed-escape')?.textContent).toContain(
      'Escape cancels.',
    );

    await fireEvent.click(getByRole('button', { name: /Press again to approve/i }));

    expect(onResolve.mock.calls).toEqual([
      [{ decision: 'deny', remember: false }],
      [{ decision: 'approve', remember: false }],
    ]);
  });

  test('keeps Input as a closed disclosure of label and value rows', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        id: 'refund-row',
        operation: {
          kind: 'command',
          command: 'bun run refund',
          argsPreview: { orderId: 4471, amount: '$42.00', note: null },
        },
      }),
    });
    const input = inputGroup(container);

    expect(input.id).toBe('refund-row-input');
    expect(input.closest('button')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__input-chevron')).toBeNull();
    expect(container.querySelector('.cinder-payload-inspector')).toBeNull();
    const rows = [...input.querySelectorAll('.cinder-description-list__row')];
    // DescriptionList's grid: a real dl, each term over its value, in DOM order.
    expect(
      input.querySelector('dl.cinder-description-list')?.getAttribute('data-cinder-variant'),
    ).toBe('grid');
    expect(rows.map((row) => squash(row.querySelector('dt')?.textContent))).toEqual([
      'Order ID',
      'Amount',
      'Note',
    ]);
    expect(rows.map((row) => squash(row.querySelector('dd')?.textContent))).toEqual([
      '4471',
      '$42.00',
      'None',
    ]);
    // An empty field reads as a quiet word, not a value someone typed.
    expect(rows[2]?.querySelector('.cinder-description-list__empty')?.textContent).toBe('None');
    // Short values share the row's columns.
    expect(rows.some((row) => row.hasAttribute('data-cinder-wide'))).toBe(false);
  });

  test('a long, multi-line or structured value takes the whole row of the grid', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        operation: {
          kind: 'other',
          argsPreview: {
            orderId: 4471,
            reason: 'Arrived damaged, the box was crushed and the mug inside it broke',
            note: 'first line\nsecond line',
            items: [{ sku: 'A-1' }],
          },
        },
      }),
    });
    const rows = [...inputGroup(container).querySelectorAll('.cinder-description-list__row')];

    expect(rows.map((row) => row.hasAttribute('data-cinder-wide'))).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  test('writes a nested value whole, in the code font, with a secret inside it masked', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        operation: {
          kind: 'other',
          argsPreview: { items: [{ sku: 'A-1', quantity: 2 }], auth: { apiKey: 'sk-live-123' } },
        },
      }),
    });
    const values = [...inputGroup(container).querySelectorAll<HTMLElement>('dd')];

    const code = values[0]?.querySelector('.cinder-description-list__code');
    expect(code?.tagName).toBe('CODE');
    expect(code?.textContent).toBe('[{"sku":"A-1","quantity":2}]');
    expect(values[1]?.textContent).not.toContain('sk-live-123');
  });

  test('a long input shows its first rows and a Show all toggle that opens the rest in place', async () => {
    const argsPreview = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`field${index + 1}`, `value ${index + 1}`]),
    );
    const { container, getByRole } = render(ApprovalCard, {
      props: refundRow({ id: 'long-row', operation: { kind: 'other', argsPreview } }),
    });
    const input = inputGroup(container);
    await fireEvent.click(getByRole('button', { name: 'Input' }));
    const toggle = getByRole('button', { name: 'Show all 9' });
    const rest = requiredInstance(input.querySelector('#long-row-input-rest'), HTMLElement);

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('long-row-input-rest');
    expect(rest.hidden).toBe(true);
    expect(rest.querySelectorAll('.cinder-description-list__row')).toHaveLength(5);
    expect(
      input.querySelectorAll(
        '.cinder-approval-card__input-rows:not([hidden]) .cinder-description-list__row',
      ),
    ).toHaveLength(4);
    // The toggle is under the rows, inside the group.
    expect(input.lastElementChild).toBe(toggle);

    await fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent?.trim()).toBe('Show less');
    expect(rest.hidden).toBe(false);
  });

  test('shows the touched files and a patch in the open, and no input when there is nothing to show', () => {
    const withFiles = render(ApprovalCard, {
      props: refundRow({ operation: { kind: 'file-write', filesTouched: ['notes/plan.md'] } }),
    });
    expect(withFiles.container.textContent).toContain('notes/plan.md');
    expect(withFiles.queryByRole('group', { name: 'Input' })).toBeNull();
    cleanup();

    const withPatch = render(ApprovalCard, {
      props: refundRow({ operation: { kind: 'patch', diff: '--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b' } }),
    });
    expect(withPatch.container.querySelector('.cinder-code-block')).not.toBeNull();
    cleanup();

    const empty = render(ApprovalCard, { props: refundRow({ operation: { kind: 'other' } }) });
    expect(empty.queryByRole('group', { name: 'Input' })).toBeNull();
    expect(empty.getByRole('button', { name: 'Approve' })).not.toBeNull();
  });

  test('writes a preview that is not an object as one Value row', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ operation: { kind: 'other', argsPreview: 'refund order 4471' } }),
    });

    expect(squash(inputGroup(container).textContent)).toBe('Value refund order 4471');
  });

  test('shows no Allow checkbox unless the tool offers one', () => {
    const { queryByRole } = render(ApprovalCard, { props: refundRow() });

    expect(queryByRole('checkbox')).toBeNull();
  });

  test('offers Allow for the rest of this chat on its own line and sends it with Approve', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { container, getByRole } = render(ApprovalCard, {
      props: refundRow({
        tool: { name: 'triage-refunds', label: 'Triage refunds', risk: 'medium' },
        rememberScope: 'the rest of this chat',
        onResolve,
      }),
    });

    const checkbox = getByRole('checkbox', {
      name: 'Allow Triage refunds for the rest of this chat',
    });
    expect(checkbox.closest('.cinder-approval-card__remember')).not.toBeNull();
    expect(
      container
        .querySelector('.cinder-approval-card__remember')
        ?.contains(getByRole('button', { name: 'Approve' })),
    ).toBe(false);

    await fireEvent.click(checkbox);
    await fireEvent.click(getByRole('button', { name: 'Approve' }));

    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: true });
  });

  for (const layout of ['card', 'row', 'decision', 'detail'] as const) {
    test(`the ${layout} layout keeps its note closed behind Add note, beside Deny, and focuses it on open`, async () => {
      const onResolve = mock((_resolution: unknown) => undefined);
      const view = render(ApprovalCard, { props: refundRow({ layout, onResolve }) });
      const noteLabels = {
        row: 'Note Optional',
        card: 'Note Optional',
        detail: 'Note (optional)',
        decision: 'Note',
      };
      const noteLabel = noteLabels[layout];

      expect(view.queryByRole('textbox', { name: /note/i })).toBeNull();
      expect(view.container.textContent).not.toContain('(optional)');
      const actions = view.getByRole('group', { name: 'Approval actions' });
      const toggle = view.getByRole('button', { name: 'Add note' });
      // The toggle sits in the actions row, before Deny.
      expect(actions.contains(toggle)).toBe(true);
      const deny = view.getByRole('button', { name: 'Deny' });
      expect(toggle.compareDocumentPosition(deny) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      await fireEvent.click(toggle);
      await tick();
      const field = requiredInstance(view.getByLabelText(noteLabel), HTMLTextAreaElement);
      expect(document.activeElement).toBe(field);
      expect(view.queryByRole('button', { name: 'Add note' })).toBeNull();

      // A typed note keeps the field open through an unrelated re-render.
      await fireEvent.input(field, { target: { value: 'Check the carrier first.' } });
      await view.rerender({ ...refundRow({ layout, onResolve }), consequence: 'Sends it back' });
      expect(requiredInstance(view.getByLabelText(noteLabel), HTMLTextAreaElement).value).toBe(
        'Check the carrier first.',
      );
    });
  }

  test('Add note opens the Note field, and the note travels with Approve and Deny', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByLabelText, getByRole, getByText, queryByLabelText } = render(ApprovalCard, {
      props: refundRow({ onResolve }),
    });
    expect(queryByLabelText('Note Optional')).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Add note' }));

    const field = requiredInstance(getByLabelText('Note Optional'), HTMLTextAreaElement);
    expect(field.placeholder).toBe('Add a note');
    expect(
      getByText('Saved with your decision. If you deny, the agent reads it as the reason.'),
    ).not.toBeNull();

    await fireEvent.input(field, { target: { value: '  Check the carrier first.  ' } });
    await fireEvent.click(getByRole('button', { name: 'Deny' }));
    await fireEvent.click(getByRole('button', { name: 'Approve' }));
    await fireEvent.click(getByRole('button', { name: /Press again to approve/i }));

    expect(onResolve.mock.calls).toEqual([
      [{ decision: 'deny', reason: 'Check the carrier first.', remember: false }],
      [{ decision: 'approve', reason: 'Check the carrier first.', remember: false }],
    ]);
  });

  test('resets the note and the checkbox when the request changes, and keeps them across a re-render', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const props = refundRow({
      rememberScope: 'the rest of this chat',
      tool: { name: 'triage-refunds', label: 'Triage refunds', risk: 'medium' },
      onResolve,
      idempotencyKey: 'one',
    });
    const view = render(ApprovalCard, { props });
    await fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    await fireEvent.input(view.getByLabelText('Note Optional'), {
      target: { value: 'Draft for the first.' },
    });
    await fireEvent.click(view.getByRole('checkbox'));

    await view.rerender({ ...props, consequence: 'Sends it back' });
    expect(requiredInstance(view.getByLabelText('Note Optional'), HTMLTextAreaElement).value).toBe(
      'Draft for the first.',
    );

    await view.rerender({ ...props, idempotencyKey: 'two' });
    expect(view.queryByLabelText('Note Optional')).toBeNull();
    expect(requiredInstance(view.getByRole('checkbox'), HTMLInputElement).checked).toBe(false);
  });

  test('resets an armed irreversible row when the request changes', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const props = refundRow({ onResolve, idempotencyKey: 'one' });
    const view = render(ApprovalCard, { props });
    await fireEvent.click(view.getByRole('button', { name: 'Approve' }));
    expect(view.getByRole('button', { name: /Press again to approve/i })).not.toBeNull();

    await view.rerender({ ...props, idempotencyKey: 'two' });
    await fireEvent.click(view.getByRole('button', { name: 'Approve' }));
    expect(onResolve).not.toHaveBeenCalled();
    await fireEvent.click(view.getByRole('button', { name: /Press again to approve/i }));
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
  });

  test('keeps irreversible guards independent for two compact rows', async () => {
    const firstResolve = mock((_resolution: unknown) => undefined);
    const secondResolve = mock((_resolution: unknown) => undefined);
    const first = render(ApprovalCard, {
      props: refundRow({ idempotencyKey: 'first', onResolve: firstResolve }),
    });
    const second = render(ApprovalCard, {
      props: refundRow({ idempotencyKey: 'second', onResolve: secondResolve }),
    });

    const primary = (view: typeof first, name: RegExp | string): HTMLButtonElement =>
      requiredInstance(
        Array.from(view.container.querySelectorAll('button')).find((button) => {
          // The armed button's words are "Press again"; its accessible name is the whole sentence.
          const named = button.getAttribute('aria-label') ?? button.textContent ?? '';
          return name instanceof RegExp ? name.test(named) : named.trim() === name;
        }),
        HTMLButtonElement,
      );

    await fireEvent.click(primary(first, 'Approve'));
    await fireEvent.click(primary(second, 'Approve'));
    expect(primary(first, /Press again to approve/i)).not.toBeNull();
    expect(primary(second, /Press again to approve/i)).not.toBeNull();
    expect(firstResolve).not.toHaveBeenCalled();
    expect(secondResolve).not.toHaveBeenCalled();

    await fireEvent.click(primary(first, /Press again to approve/i));
    expect(firstResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
    expect(secondResolve).not.toHaveBeenCalled();
    await fireEvent.click(primary(second, /Press again to approve/i));
    expect(secondResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
  });

  test('holds Deny and Approve while the reason is given, with aria-disabled, and names it on both', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { container, getByRole, getByText } = render(ApprovalCard, {
      props: refundRow({
        onResolve,
        disabledReason: 'Approving is off until Interborough is reachable',
      }),
    });

    const reason = getByText('Approving is off until Interborough is reachable');
    for (const name of ['Deny', 'Approve']) {
      const button = requiredInstance(getByRole('button', { name }), HTMLButtonElement);
      // Off with aria-disabled, never the disabled property, so the control stays focusable and
      // the reason is read when it is focused.
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.getAttribute('aria-describedby')).toBe(reason.id);
      button.focus();
      expect(document.activeElement).toBe(button);
      await fireEvent.click(button);
    }
    expect(onResolve).not.toHaveBeenCalled();
    expect(getByRole('button', { name: 'Add note' })).not.toBeNull();
    expect(inputGroup(container)).not.toBeNull();
  });

  test('an unavailable approval shows the neutral word, its input and the reason, with no decision buttons', () => {
    const { container, queryByRole, getByText } = render(ApprovalCard, {
      props: refundRow({
        question: 'Publish notes for 2.4?',
        tool: { name: 'publish-notes', label: 'Publish notes', risk: 'medium' },
        operation: { kind: 'other', argsPreview: { version: '2.4', changes: 12 } },
        source: 'Release helper',
        requestedAt: '2026-11-02T10:30:00.000Z',
        consequence: undefined,
        state: 'unavailable',
        unavailableReason:
          'Release helper is unavailable, so this can’t be answered now. It returns when the Demo plugin is enabled.',
      }),
    });

    expect(container.querySelector('.cinder-approval-card__state-word')?.textContent?.trim()).toBe(
      'Unavailable',
    );
    expect(squash(container.querySelector('.cinder-approval-card__line')?.textContent)).toBe(
      'Publish notes publish-notes Changes things Approval from Release helper 12 min ago',
    );
    // The input is the waiting card's grid, at the content edge, with no "Input" word.
    expect(
      [...container.querySelectorAll('.cinder-description-list__row')].map((row) =>
        squash(row.textContent),
      ),
    ).toEqual(['Version 2.4', 'Changes 12']);
    expect(
      getByText(
        'Release helper is unavailable, so this can’t be answered now. It returns when the Demo plugin is enabled.',
      ),
    ).not.toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(
      container.querySelector('.cinder-approval-card')?.getAttribute('data-cinder-state'),
    ).toBe('unavailable');
  });

  test('the decision layout keeps unavailable requester context distinct and puts its input before the reason', () => {
    const reason =
      'Release helper is unavailable, so this can’t be answered now. It returns when the Demo plugin is enabled.';
    const { container, getByText, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        layout: 'decision',
        question: 'Publish notes for 2.4?',
        tool: { name: 'publish-notes', label: 'Publish notes', risk: 'medium' },
        operation: { kind: 'other', argsPreview: { version: '2.4', changes: 12 } },
        source: 'Release helper',
        requestedAt: '2026-11-02T10:30:00.000Z',
        consequence: undefined,
        state: 'unavailable',
        unavailableReason: reason,
      }),
    });

    const card = requiredInstance(container.querySelector('.cinder-approval-card'), HTMLElement);
    const asker = requiredInstance(
      container.querySelector('.cinder-approval-card__asker'),
      HTMLElement,
    );
    const source = requiredInstance(
      asker.querySelector('.cinder-approval-card__asker-source'),
      HTMLElement,
    );
    const time = requiredInstance(
      asker.querySelector('.cinder-approval-card__asker-time'),
      HTMLTimeElement,
    );
    const input = requiredInstance(
      container.querySelector('.cinder-description-list'),
      HTMLElement,
    );
    const unavailableReason = getByText(reason);

    expect(card.getAttribute('data-cinder-layout')).toBe('decision');
    expect(card.getAttribute('data-cinder-risk')).toBe('medium');
    expect(source.textContent).toBe('Approval from Release helper');
    expect(time.textContent).toBe('12 min ago');
    expect(source.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      input.compareDocumentPosition(unavailableReason) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('the decision layout spaces the asker from a context line only when one sits above it', () => {
    const props = {
      layout: 'decision' as const,
      source: 'Tool runner',
      requestedAt: '2026-11-02T10:30:00.000Z',
    };
    const alone = render(ApprovalCard, { props: refundRow(props) });
    expect(
      alone.container
        .querySelector('.cinder-approval-card__asker')
        ?.hasAttribute('data-cinder-after-context'),
    ).toBe(false);
    alone.unmount();

    const context = createRawSnippet(() => ({ render: () => '<span>Test chat</span>' }));
    const after = render(ApprovalCard, { props: refundRow({ ...props, context }) });
    expect(
      after.container
        .querySelector('.cinder-approval-card__asker')
        ?.hasAttribute('data-cinder-after-context'),
    ).toBe(true);
  });

  test('the decision layout omits a review control when its host supplies no delegate', () => {
    const { queryByRole } = render(ApprovalCard, {
      props: refundRow({ layout: 'decision' }),
    });

    expect(queryByRole('button', { name: 'Review in deck' })).toBeNull();
  });

  test('a denied approval stays as a neutral decision with who and when', () => {
    const { container, queryByRole } = render(ApprovalCard, {
      props: refundRow({
        question: 'Refund order 4398 for $27.25?',
        state: 'denied',
        requestedAt: undefined,
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:40:00.000Z',
      }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__outcome')?.textContent)).toBe(
      'Denied by you 10:40 AM',
    );
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Input' })).not.toBeNull();
    expect(container.querySelector('.cinder-status-dot')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__consequence')).toBeNull();
  });

  test('a decided approval without a time reads only what was decided', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ state: 'approved', decidedAt: undefined }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__outcome')?.textContent)).toBe(
      'Approved',
    );
  });

  test('a pending row nobody can answer shows its state word instead of buttons', () => {
    const { container, queryByRole } = render(ApprovalCard, {
      props: refundRow({ onResolve: undefined }),
    });

    expect(container.querySelector('.cinder-approval-card__state-word')?.textContent?.trim()).toBe(
      'Pending',
    );
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Add note' })).toBeNull();
  });

  test('writes the time the approval was asked as a time element and drops it once decided', () => {
    const pending = render(ApprovalCard, { props: refundRow() });
    expect(pending.container.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-11-02T10:38:00.000Z',
    );
    cleanup();

    const decided = render(ApprovalCard, { props: refundRow({ state: 'denied' }) });
    expect(
      decided.container.querySelector('.cinder-approval-card__line')?.textContent,
    ).not.toContain('min ago');
  });
});

describe('ApprovalCard decision risk', () => {
  test('shows a reversible pending action’s muted risk once, without adding it to the settled receipt', () => {
    const pending = render(ApprovalCard, {
      props: refundRow({
        layout: 'decision',
        tool: { name: 'issue-refund', label: 'Issue refund', risk: 'medium', irreversible: false },
      }),
    });

    expect(
      squash(pending.container.querySelector('.cinder-approval-card__decision-risk')?.textContent),
    ).toBe('Changes things');
    expect(pending.container.querySelectorAll('.cinder-approval-card__risk-word')).toHaveLength(1);

    const settled = render(ApprovalCard, {
      props: refundRow({
        layout: 'decision',
        state: 'approved',
        tool: { name: 'issue-refund', label: 'Issue refund', risk: 'medium', irreversible: false },
      }),
    });

    expect(settled.container.querySelector('.cinder-approval-card__decision-risk')).toBeNull();
  });

  test.each([true, false])(
    'says a high-risk action is dangerous while it waits, with irreversible %p',
    (irreversible) => {
      const tool = {
        name: 'issue-refund',
        label: 'Issue refund',
        risk: 'high' as const,
        irreversible,
      };
      const pending = render(ApprovalCard, { props: refundRow({ layout: 'decision', tool }) });

      const risk = pending.container.querySelector('.cinder-approval-card__decision-risk');
      expect(squash(risk?.textContent)).toBe('Dangerous');
      expect(pending.container.querySelectorAll('.cinder-approval-card__risk-word')).toHaveLength(
        1,
      );
      cleanup();

      const settled = render(ApprovalCard, {
        props: refundRow({ layout: 'decision', state: 'approved', tool }),
      });
      const settledRisk = settled.container.querySelector('.cinder-approval-card__decision-risk');
      expect(settledRisk === null).toBe(true);
    },
  );
});

describe('ApprovalCard detail consequence and Done record', () => {
  test('sets Can’t be undone. in semibold in the consequence line', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(
      /\.cinder-approval-card__detail-risk \.cinder-approval-card__undone \{[^}]*font-weight: var\(--cinder-font-semibold\)/s,
    );
  });

  test('the Done detail is the eyebrow, the question, the outcome, the input and the result', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'detail',
        source: 'Tool runner',
        sourceIn: 'Please refund order 4471, it arrived damaged.',
        rememberScope: undefined,
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:33:00.000Z',
        now: new Date('2026-11-02T12:00:00.000Z'),
        result: 'Refunded $18.50 to the original card.',
      }),
    });

    expect(container.querySelector('.cinder-approval-card__detail-tool')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__detail-risk')).toBeNull();
    expect(container.textContent).not.toContain('Can’t be undone');
    expect(container.querySelector('.cinder-approval-card__detail-eyebrow')).not.toBeNull();
    expect(container.querySelector('.cinder-payload-inspector')).not.toBeNull();
    expect(squash(container.querySelector('.cinder-approval-card__result')?.textContent)).toBe(
      'Result: Refunded $18.50 to the original card.',
    );
  });

  test('an open or failed detail still carries the tool line and the consequence', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'detail',
        onResolve: mock(),
        failure: { summary: 'Couldn’t deny.', detail: 'Interborough couldn’t reach the agent.' },
      }),
    });

    expect(container.querySelector('.cinder-approval-card__detail-tool')).not.toBeNull();
    expect(container.querySelector('.cinder-approval-card__detail-risk')).not.toBeNull();
  });
});

describe('ApprovalCard answers in flight, failed and read-only', () => {
  const approveFailure = {
    summary: 'Couldn’t approve.',
    detail: 'Interborough couldn’t reach the agent. Nothing was refunded.',
  };

  describe('a row decided on another page while it was shown waiting (Chat frame r)', () => {
    test('collapses to a check, the question and the decision, with no tool line, no Input and no dot', () => {
      const { container } = render(ApprovalCard, {
        props: refundRow({
          state: 'approved',
          decidedBy: 'you',
          decidedIn: 'Reviews',
          decidedAt: '2026-11-02T10:46:00.000Z',
        }),
      });
      const article = container.querySelector('.cinder-approval-card--row');
      expect(
        squash(
          `${article?.querySelector('.cinder-approval-card__row-main')?.textContent ?? ''}${article?.querySelector('.cinder-approval-card__outcome')?.textContent ?? ''}`,
        ),
      ).toBe('Refund order 4471 for $42.00? Approved by you in Reviews 10:46 AM');
      expect(container.querySelector('.cinder-approval-card__line')).toBeNull();
      expect(container.querySelector('.cinder-approval-card__input-list')).toBeNull();
      expect(container.querySelector('.cinder-approval-card__outcome-dot')).toBeNull();
      expect(container.querySelector('.cinder-approval-card__risk-icon')).toBeNull();
      const glyph = container.querySelector('.cinder-approval-card__decided-glyph');
      expect(glyph?.getAttribute('data-cinder-tone')).toBe('success');
      expect(glyph?.querySelector('svg')?.classList.contains('lucide-check')).toBe(true);
    });

    test('a denial collapses the same way, with the prohibition glyph in neutral', () => {
      const { container } = render(ApprovalCard, {
        props: refundRow({
          state: 'denied',
          decidedBy: 'you',
          decidedIn: 'Reviews',
          decidedAt: '2026-11-02T10:46:00.000Z',
        }),
      });
      const row = container.querySelector('.cinder-approval-card--row');
      expect(
        squash(
          `${row?.querySelector('.cinder-approval-card__row-main')?.textContent ?? ''}${row?.querySelector('.cinder-approval-card__outcome')?.textContent ?? ''}`,
        ),
      ).toBe('Refund order 4471 for $42.00? Denied by you in Reviews 10:46 AM');
      const glyph = container.querySelector('.cinder-approval-card__decided-glyph');
      expect(glyph?.getAttribute('data-cinder-tone')).toBe('neutral');
      expect(glyph?.querySelector('svg')?.classList.contains('lucide-ban')).toBe(true);
    });

    test('a row decided here keeps its tool line, its closed Input disclosure and the dot', () => {
      const { container } = render(ApprovalCard, {
        props: refundRow({
          state: 'approved',
          decidedBy: 'you',
          decidedAt: '2026-11-02T10:33:00.000Z',
        }),
      });
      expect(container.querySelector('.cinder-approval-card__line')).not.toBeNull();
      // The settled row retains the same closed disclosure as a waiting card.
      const input = inputGroup(container);
      expect(input.querySelector('dl')?.getAttribute('data-cinder-variant')).toBe('grid');
      expect(container.querySelector('.cinder-approval-card__input-word')?.textContent).toBe(
        'Input',
      );
      expect(container.querySelector('.cinder-approval-card__decided-input')).toBeNull();
      expect(container.querySelector('.cinder-approval-card__outcome-dot')).not.toBeNull();
      expect(container.querySelector('.cinder-approval-card__decided-glyph')).toBeNull();
    });
  });

  for (const layout of ['row', 'card', 'detail'] as const) {
    describe(`${layout} layout`, () => {
      test('Approve in flight writes Approving… with a spinner and turns both buttons off', async () => {
        const onResolve = mock();
        const { getByRole, queryByRole, container } = render(ApprovalCard, {
          props: refundRow({ layout, resolving: 'approve', onResolve }),
        });

        const approve = getByRole('button', { name: 'Approving…' });
        expect(approve.getAttribute('data-cinder-loading')).not.toBeNull();
        expect(approve.getAttribute('aria-busy')).toBe('true');
        expect(approve.getAttribute('aria-disabled')).toBe('true');
        expect(queryByRole('button', { name: 'Approve' })).toBeNull();
        expect((getByRole('button', { name: 'Deny' }) as HTMLButtonElement).disabled).toBe(true);
        expect(
          [...container.querySelectorAll('[data-cinder-button-status]')]
            .map((node) => node.textContent)
            .join(''),
        ).toBe('Approving…');

        await fireEvent.click(approve);
        await fireEvent.click(getByRole('button', { name: 'Deny' }));
        expect(onResolve).not.toHaveBeenCalled();
        // The approval is still waiting on the answer.
        expect(getByRole('article').getAttribute('data-cinder-state')).toBe('pending');
      });

      test('Deny in flight writes Denying… and turns Approve off', async () => {
        const onResolve = mock();
        const { getByRole } = render(ApprovalCard, {
          props: refundRow({ layout, resolving: 'deny', onResolve }),
        });

        expect(getByRole('button', { name: 'Denying…' }).getAttribute('aria-busy')).toBe('true');
        expect((getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
        await fireEvent.click(getByRole('button', { name: 'Approve' }));
        expect(onResolve).not.toHaveBeenCalled();
      });

      test('the note and the checkbox stop taking changes while an answer is in flight', () => {
        const { container, getByRole } = render(ApprovalCard, {
          props: refundRow({
            layout,
            resolving: 'approve',
            rememberScope: 'the rest of this chat',
          }),
        });

        expect(getByRole('checkbox') as HTMLInputElement).toHaveProperty('disabled', true);
        const note = container.querySelector('textarea');
        if (note !== null) expect(note.disabled).toBe(true);
        else
          expect((getByRole('button', { name: 'Add note' }) as HTMLButtonElement).disabled).toBe(
            true,
          );
      });

      test('a failed answer shows a red-toned alert below the input and leaves Approve live as the retry', async () => {
        const onResolve = mock();
        const { getByRole, queryByRole } = render(ApprovalCard, {
          props: refundRow({ layout, failure: approveFailure, onResolve }),
        });

        const alert = getByRole('alert');
        expect(squash(alert.textContent)).toBe(
          'Couldn’t approve. Interborough couldn’t reach the agent. Nothing was refunded.',
        );
        expect(alert.querySelector('strong')?.textContent).toBe('Couldn’t approve.');
        expect(queryByRole('button', { name: /try again/i })).toBeNull();
        expect(getByRole('article').getAttribute('data-cinder-state')).toBe('pending');

        await fireEvent.click(getByRole('button', { name: 'Approve' }));
        expect(onResolve).not.toHaveBeenCalled();
        await fireEvent.click(getByRole('button', { name: /Press again to approve/i }));
        expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
      });

      test('a failure with only a summary writes just the summary', () => {
        const { getByRole } = render(ApprovalCard, {
          props: refundRow({ layout, failure: { summary: 'Couldn’t deny.' } }),
        });
        expect(squash(getByRole('alert').textContent)).toBe('Couldn’t deny.');
      });

      test('an expired approval is read-only and says when it expired', () => {
        const { getByText, queryByText, queryByRole, getByRole } = render(ApprovalCard, {
          props: refundRow({
            layout,
            expiresAt: '2026-11-02T10:15:00.000Z',
            now: new Date('2026-11-02T10:42:00.000Z'),
          }),
        });

        expect(getByRole('article').getAttribute('data-cinder-state')).toBe('expired');
        expect(queryByRole('button', { name: 'Approve' })).toBeNull();
        expect(queryByRole('button', { name: 'Deny' })).toBeNull();
        // The row and the decision layouts say it in one small line and leave the time to the host,
        // under the card; the card and the detail keep the sentence that carries the time.
        if (layout === 'row') {
          expect(getByText('Expired before a decision')).toBeTruthy();
          expect(queryByText(/the time its request set/)).toBeNull();
        } else {
          expect(
            getByText('This approval expired at 10:15 AM UTC, the time its request set.'),
          ).toBeTruthy();
        }
      });

      test('a notice from the host replaces the default expiry sentence', () => {
        const { getByText, queryByText } = render(ApprovalCard, {
          props: refundRow({
            layout,
            expiresAt: '2026-11-02T10:15:00.000Z',
            notice: 'This approval expired at 10:15 AM CST. Nothing was refunded.',
          }),
        });

        expect(
          getByText('This approval expired at 10:15 AM CST. Nothing was refunded.'),
        ).toBeTruthy();
        expect(queryByText(/the time its request set/)).toBeNull();
      });

      test('a decided approval shows who decided, when, and the result', () => {
        const { container, getByText } = render(ApprovalCard, {
          props: refundRow({
            layout,
            state: 'approved',
            decidedBy: 'you',
            decidedAt: '2026-11-02T10:33:00.000Z',
            result: 'Refunded $18.50 to the original card.',
          }),
        });

        expect(squash(container.querySelector('.cinder-approval-card__outcome')?.textContent)).toBe(
          layout === 'detail'
            ? 'Approved by you 10:33 AM today Tool runner'
            : 'Approved by you 10:33 AM',
        );
        expect(squash(container.querySelector('.cinder-approval-card__result')?.textContent)).toBe(
          'Result: Refunded $18.50 to the original card.',
        );
        expect(getByText('Refunded $18.50 to the original card.', { exact: false })).toBeTruthy();
      });

      test('an approval answered elsewhere says where and when in one sentence', () => {
        const { container, queryByRole } = render(ApprovalCard, {
          props: refundRow({
            layout,
            state: 'approved',
            decidedBy: 'you',
            decidedIn: 'Reviews',
            decidedAt: '2026-11-02T10:44:00.000Z',
            notice:
              "The run is continuing, so this page changed. You don't need to do anything here.",
          }),
        });

        expect(
          squash(
            container.querySelector('.cinder-approval-card__outcome, [class*="elsewhere-title"]')
              ?.textContent,
          ),
        ).toBe(
          layout === 'detail'
            ? 'Approved by you in Reviews at 10:44 AM Tool runner'
            : layout === 'row'
              ? // The row writes the time after a space, as it does for a decision made here.
                'Approved by you in Reviews 10:44 AM'
              : 'Approved by you in Reviews at 10:44 AM',
        );
        expect(container.textContent).toContain("You don't need to do anything here.");
        expect(queryByRole('button', { name: 'Approve' })).toBeNull();
        expect(queryByRole('button', { name: 'Deny' })).toBeNull();
      });

      test('the footnote shows while the approval waits and goes with the buttons', () => {
        const waiting = render(ApprovalCard, {
          props: refundRow({
            layout,
            footnote: 'Once you decide, Tool runner continues when a provider is connected.',
          }),
        });
        expect(
          waiting.getByText('Once you decide, Tool runner continues when a provider is connected.'),
        ).toBeTruthy();
        cleanup();

        const decided = render(ApprovalCard, {
          props: refundRow({ layout, state: 'denied', footnote: 'Once you decide.' }),
        });
        expect(decided.queryByText('Once you decide.')).toBeNull();
      });

      test('inputLabel renames the Input block', () => {
        const { container, getByRole } = render(ApprovalCard, {
          props: refundRow({ layout, inputLabel: 'Runs with' }),
        });
        // The row's Input disclosure is closed but retains the label on its controlled group; the
        // card and the detail page write the label on their arguments block.
        if (layout === 'row') {
          expect(getByRole('button', { name: 'Runs with' })).not.toBeNull();
          expect(inputGroup(container).getAttribute('aria-label')).toBe('Runs with');
        } else expect(container.textContent).toContain('Runs with');
      });

      test('a context slot writes its line above the question', () => {
        const context = createRawSnippet(() => ({
          render: () => '<span>Test chat, this runs for real: order 4471 is refunded</span>',
        }));
        const { container } = render(ApprovalCard, { props: refundRow({ layout, context }) });

        const line = container.querySelector('.cinder-approval-card__context');
        const title = container.querySelector('h3');
        expect(line?.textContent).toBe('Test chat, this runs for real: order 4471 is refunded');
        // Above the question, except on the detail page, which writes the context under who asked.
        const following =
          line !== null &&
          title !== null &&
          line.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING;
        expect(layout === 'detail' ? !following : Boolean(following)).toBe(true);
      });
    });
  }

  test('an unavailable row writes the host notice beside the reason', () => {
    const { getByText } = render(ApprovalCard, {
      props: refundRow({
        state: 'unavailable',
        unavailableReason: 'Tool runner is unavailable.',
        notice: 'It returns when the plugin is enabled.',
      }),
    });
    expect(getByText('Tool runner is unavailable.')).toBeTruthy();
    expect(getByText('It returns when the plugin is enabled.')).toBeTruthy();
  });

  test('a failure is not shown once the approval is decided', () => {
    const { queryByRole } = render(ApprovalCard, {
      props: refundRow({ state: 'approved', failure: approveFailure }),
    });
    expect(queryByRole('alert')).toBeNull();
  });
});

describe('ApprovalCard detail layout', () => {
  const detailProps = (overrides: RowOverrides = {}): ApprovalCardProps =>
    refundRow({
      layout: 'detail',
      source: 'Tool runner',
      sourceIn: 'Please refund order 4471, it arrived damaged.',
      rememberScope: undefined,
      ...overrides,
    });

  test('orders the eyebrow, the question, who asked, the tool, the input and the risk line', () => {
    const { container, getByRole } = render(ApprovalCard, { props: detailProps() });

    const article = getByRole('article', { name: 'Refund order 4471 for $42.00?' });
    expect(article.getAttribute('data-cinder-layout')).toBe('detail');
    expect(
      squash(container.querySelector('.cinder-approval-card__detail-eyebrow')?.textContent),
    ).toBe('Tool approval');
    expect(squash(container.querySelector('.cinder-approval-card__detail-ask')?.textContent)).toBe(
      'Asked by Tool runner in Please refund order 4471, it arrived damaged. waiting 4 min',
    );
    expect(squash(container.querySelector('.cinder-approval-card__detail-tool')?.textContent)).toBe(
      'It wants to run Issue refund issue-refund Dangerous',
    );
    expect(squash(container.querySelector('.cinder-approval-card__detail-risk')?.textContent)).toBe(
      'Can’t be undone. Sends $42.00 back to the original card',
    );

    const order = [
      '.cinder-approval-card__detail-eyebrow',
      '.cinder-approval-card__title',
      '.cinder-approval-card__detail-ask',
      '.cinder-approval-card__detail-tool',
      '.cinder-payload-inspector',
      '.cinder-approval-card__detail-risk',
      '.cinder-approval-card__action-row',
    ].map((selector) => container.querySelector(selector));
    for (const [index, element] of order.entries()) {
      expect(element, `missing ${index}`).not.toBeNull();
      const next = order[index + 1];
      if (element !== null && next !== undefined && next !== null) {
        expect(
          element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    }
  });

  test('has no Details disclosure and renames the eyebrow, the prefixes and the Input block', () => {
    const { container, getByText, queryByRole } = render(ApprovalCard, {
      props: detailProps({
        eyebrow: 'Approval',
        sourcePrefix: 'From',
        toolPrefix: 'Wants',
        inputLabel: 'Runs with',
      }),
    });

    expect(queryByRole('button', { name: 'Details' })).toBeNull();
    expect(getByText('Approval')).toBeTruthy();
    expect(
      squash(container.querySelector('.cinder-approval-card__detail-ask')?.textContent),
    ).toMatch(/^From Tool runner/);
    expect(
      squash(container.querySelector('.cinder-approval-card__detail-tool')?.textContent),
    ).toMatch(/^Wants Issue refund/);
    expect(container.textContent).toContain('Runs with');
  });

  test('keeps the failure below the risk line while Deny and Approve stay live', () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: detailProps({
        failure: {
          summary: 'Couldn’t approve.',
          detail: 'Interborough couldn’t reach the agent. Nothing was refunded.',
        },
        onResolve: mock(),
      }),
    });

    const risk = container.querySelector('.cinder-approval-card__detail-risk');
    const failure = getByRole('alert');
    expect(risk?.compareDocumentPosition(failure)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(false);
  });

  test('leads a decided approval with its green outcome and writes the result and no state sentence', () => {
    const { container } = render(ApprovalCard, {
      props: detailProps({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:33:00.000Z',
        result: 'Refunded $18.50 to the original card.',
        onResolve: undefined,
      }),
    });

    const outcome = container.querySelector('.cinder-approval-card__outcome');
    expect(outcome?.getAttribute('data-cinder-tone')).toBe('success');
    expect(squash(outcome?.textContent)).toBe(
      'Approved by you 10:33 AM today Tool runner in Please refund order 4471, it arrived damaged.',
    );
    expect(container.querySelector('.cinder-approval-card__readonly-summary')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__detail-ask')).toBeNull();
    expect(squash(container.querySelector('.cinder-approval-card__result')?.textContent)).toBe(
      'Result: Refunded $18.50 to the original card.',
    );
  });

  test('names an expired approval beside who asked, with the expiry notice', () => {
    const { container } = render(ApprovalCard, {
      props: detailProps({
        expiresAt: '2026-11-02T10:15:00.000Z',
        requestedAt: undefined,
        onResolve: undefined,
      }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__detail-ask')?.textContent)).toBe(
      'Asked by Tool runner in Please refund order 4471, it arrived damaged. Expired',
    );
    expect(
      squash(container.querySelector('.cinder-approval-card__readonly-summary')?.textContent),
    ).toMatch(EXPIRED_NOTICE);
  });
});

describe('ApprovalCard outcome', () => {
  test('draws an approval in green and a denial in neutral text', () => {
    const approved = render(ApprovalCard, {
      props: refundRow({ state: 'approved', decidedBy: 'you' }),
    });
    expect(
      approved.container
        .querySelector('.cinder-approval-card__outcome')
        ?.getAttribute('data-cinder-tone'),
    ).toBe('success');
    cleanup();

    const denied = render(ApprovalCard, {
      props: refundRow({ state: 'denied', decidedBy: 'you' }),
    });
    expect(
      denied.container
        .querySelector('.cinder-approval-card__outcome')
        ?.getAttribute('data-cinder-tone'),
    ).toBe('neutral');
  });

  test('writes the approver note under a denial and says it went to the agent as the reason', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        state: 'denied',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:40:00.000Z',
        decisionNote: 'Check the carrier’s claim first.',
      }),
    });

    expect(
      squash(container.querySelector('.cinder-approval-card__decision-note')?.textContent),
    ).toBe('Your note: Check the carrier’s claim first. Sent to the agent as the reason.');
  });

  test('keeps the input on a decided row, in the waiting card’s grid', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ state: 'approved', decidedBy: 'you', inputLabel: 'Input' }),
    });

    expect(
      [...inputGroup(container).querySelectorAll('.cinder-description-list__row')].map((row) =>
        squash(row.textContent),
      ),
    ).toEqual(['Order ID 4471', 'Amount $42.00', 'Reason Arrived damaged']);
  });

  test('says nothing more than the outcome when no notice or reason was given', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'card',
        state: 'approved',
        decidedBy: 'you',
        onResolve: undefined,
      }),
    });

    expect(container.querySelector('.cinder-approval-card__readonly-summary')).toBeNull();
  });

  test('colours only an approval green in the stylesheet', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /outcome\[data-cinder-tone='success'\] \.cinder-approval-card__outcome-dot \{[^}]*status-success/,
    );
    expect(css).not.toMatch(/outcome\[data-cinder-tone='neutral'\]/);
  });
});

describe('ApprovalCard line wrapping', () => {
  test('keeps the time and the tool facts from breaking in the stylesheet', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    // The facts line may wrap between its pieces, so a phone never clips "Can’t be undone" at the
    // card's edge; each piece stays whole and keeps the comma that follows it.
    expect(css).not.toMatch(/\.cinder-approval-card__line-facts \{[^}]*white-space: nowrap/);
    expect(css).toMatch(/\.cinder-approval-card__keep \{\s*white-space: nowrap;/);
    expect(css).toMatch(/\.cinder-approval-card__keep \{\s*white-space: nowrap;/);
    expect(css).toMatch(/\.cinder-approval-card__line time[^{]*\{\s*white-space: nowrap;/);
  });

  test('puts the time on a line of its own, without the comma, where who asked and when cannot share one', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /@container \(inline-size < 14rem\) \{[^@]*__line time \{\s*display: block;\s*margin-inline-start: 0;/,
    );
    expect(css).toMatch(
      /@container \(inline-size < 19rem\) \{[^@]*__eyebrow time,[^@]*__detail-ask time \{\s*display: block;\s*margin-inline-start: 0;/,
    );
    expect(css).not.toContain('time-separator');
  });

  test('keeps each fact on the row whole without punctuation separators', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({ tool: { name: 'issue-refund', risk: 'high', irreversible: false } }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__line-facts')?.textContent)).toBe(
      'issue-refund Dangerous',
    );
    expect(
      [
        ...container.querySelectorAll('.cinder-approval-card__line .cinder-approval-card__keep'),
      ].map((piece) => squash(piece.textContent)),
    ).toEqual(['issue-refund', 'Dangerous']);
    expect(container.querySelector('.cinder-approval-card__line time')?.textContent).toBe(
      '4 min ago',
    );
  });
});

describe('ApprovalCard view', () => {
  test('shows the JSON view of its input when view is json', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: refundRow({ layout: 'card', view: 'json' }),
    });

    await fireEvent.click(getByRole('button', { name: /^Arguments/ }));

    expect(container.querySelector('.cinder-payload-inspector')?.textContent).toContain('orderId');
  });

  test('the row and decision layouts show their input as rows, so view does not apply there', () => {
    for (const layout of ['row', 'decision'] as const) {
      const { container } = render(ApprovalCard, {
        props: refundRow({ layout, view: 'json' }),
      });
      expect(container.querySelector('.cinder-payload-inspector')).toBeNull();
      expect(inputGroup(container)).not.toBeNull();
      cleanup();
    }
  });
});

describe('ApprovalCard source line', () => {
  for (const layout of ['row', 'card', 'detail'] as const) {
    test(`${layout}: sourcePrefix replaces the words before the source`, () => {
      const { container } = render(ApprovalCard, {
        props: refundRow({ layout, sourcePrefix: 'Asked by' }),
      });

      expect(container.textContent).toContain('Asked by Tool runner');
      expect(container.textContent).not.toContain('Approval from Tool runner');
    });
  }

  test('row: the default prefix is Approval from, and the source stays on its own line with its time', () => {
    const { container } = render(ApprovalCard, { props: refundRow() });

    expect(squash(container.querySelector('.cinder-approval-card__line-source')?.textContent)).toBe(
      'Approval from Tool runner 4 min ago',
    );
    // No comma ends the tool line: the source that follows is told apart by a space.
    expect(squash(container.querySelector('.cinder-approval-card__line-tool')?.textContent)).toBe(
      'Issue refund issue-refund Dangerous',
    );
  });

  test('the card writes the source and the time with a gap and no comma', () => {
    const { container } = render(ApprovalCard, { props: refundRow({ layout: 'card' }) });

    expect(squash(container.querySelector('.cinder-approval-card__eyebrow')?.textContent)).toBe(
      'Approval from Tool runner 4 min ago',
    );
    expect(container.querySelector('.cinder-approval-card__eyebrow')?.textContent).not.toContain(
      ',',
    );
  });
});

describe('ApprovalCard detail links and what the source said', () => {
  const detail = (overrides: RowOverrides = {}): ApprovalCardProps =>
    refundRow({
      layout: 'detail',
      sourceIn: 'Please refund order 4471, it arrived damaged.',
      rememberScope: undefined,
      ...overrides,
    });

  test('writes the source and the chat as links when they have a place to lead', () => {
    const { container } = render(ApprovalCard, {
      props: detail({ sourceHref: '/agents/tool-runner', sourceInHref: '/chat/415b1fd8' }),
    });

    const links = [...container.querySelectorAll('.cinder-approval-card__detail-ask a')];
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Tool runner', '/agents/tool-runner'],
      ['Please refund order 4471, it arrived damaged.', '/chat/415b1fd8'],
    ]);
    expect(squash(container.querySelector('.cinder-approval-card__detail-ask')?.textContent)).toBe(
      'Asked by Tool runner in Please refund order 4471, it arrived damaged. waiting 4 min',
    );
  });

  test('a decided approval writes the chat as a link after the outcome', () => {
    const { container } = render(ApprovalCard, {
      props: detail({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:33:00.000Z',
        sourceInHref: '/chat/415b1fd8',
        onResolve: undefined,
      }),
    });

    const outcome = container.querySelector('.cinder-approval-card__outcome');
    expect(squash(outcome?.textContent)).toBe(
      'Approved by you 10:33 AM today Tool runner in Please refund order 4471, it arrived damaged.',
    );
    const link = outcome?.querySelector('a');
    expect(link?.textContent).toBe('Please refund order 4471, it arrived damaged.');
    expect(link?.getAttribute('href')).toBe('/chat/415b1fd8');
    // The source's name is plain text until the page gives it a place to lead.
    expect(outcome?.querySelectorAll('a')).toHaveLength(1);
  });

  test('names the day when the decision was not made today', () => {
    const { container } = render(ApprovalCard, {
      props: detail({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-01T16:12:00.000Z',
        onResolve: undefined,
      }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__outcome')?.textContent)).toMatch(
      /^Approved by you 4:12 PM yesterday Tool runner/,
    );
  });

  test('the other layouts keep the clock alone after a space', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'row',
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:33:00.000Z',
        onResolve: undefined,
      }),
    });

    expect(squash(container.querySelector('.cinder-approval-card__outcome')?.textContent)).toBe(
      'Approved by you 10:33 AM',
    );
  });

  test('what the source said is a collapsed line that opens in place to the whole text', async () => {
    const said = 'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged.';
    const { container, getByRole } = render(ApprovalCard, { props: detail({ said }) });

    const toggle = getByRole('button', { name: /^Tool runner said/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const text = container.querySelector('.cinder-approval-card__said-text') as HTMLElement;
    expect(text.textContent).toBe(said);
    expect(text.hasAttribute('data-cinder-open')).toBe(false);

    await fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(text.hasAttribute('data-cinder-open')).toBe(true);
    expect(toggle.getAttribute('aria-controls')).toBe(text.id);
    const ask = container.querySelector('.cinder-approval-card__detail-ask') as HTMLElement;
    const tool = container.querySelector('.cinder-approval-card__detail-tool') as HTMLElement;
    const line = container.querySelector('.cinder-approval-card__said') as HTMLElement;
    expect(ask.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('says nothing about what was said when the source said nothing', () => {
    const { container } = render(ApprovalCard, { props: detail() });

    expect(container.querySelector('.cinder-approval-card__said')).toBeNull();
  });
});

describe('ApprovalCard failure message', () => {
  for (const layout of ['row', 'card', 'detail'] as const) {
    test(`${layout}: is a tinted, bordered danger Alert with the summary in bold`, () => {
      const { getByRole } = render(ApprovalCard, {
        props: refundRow({
          layout,
          failure: { summary: 'Couldn’t deny.', detail: 'Interborough couldn’t reach the agent.' },
        }),
      });

      const alert = getByRole('alert');
      expect(alert.classList.contains('cinder-alert')).toBe(true);
      expect(alert.classList.contains('cinder-approval-card__failure')).toBe(true);
      expect(alert.getAttribute('data-cinder-variant')).toBe('danger');
      expect(alert.querySelector('strong')?.textContent).toBe('Couldn’t deny.');
      expect(squash(alert.textContent)).toBe(
        'Couldn’t deny. Interborough couldn’t reach the agent.',
      );
    });
  }
});

describe('ApprovalCard Details disclosure', () => {
  test('appears only when there is a sandbox, environment names or a snapshot to disclose', () => {
    const bare = render(ApprovalCard, {
      props: refundRow({ layout: 'card', sandbox: undefined, env: [], snapshotId: undefined }),
    });
    expect(bare.queryByRole('button', { name: 'Details' })).toBeNull();
    cleanup();

    const withSnapshot = render(ApprovalCard, {
      props: refundRow({ layout: 'card', sandbox: undefined, env: [], snapshotId: 'snapshot-1' }),
    });
    expect(withSnapshot.getByRole('button', { name: 'Details' })).toBeTruthy();
  });
});

describe('ApprovalCard answered elsewhere', () => {
  test('replaces the card with a glyph, who decided where and when, and one sentence', () => {
    const { container, queryByRole, getByRole } = render(ApprovalCard, {
      props: refundRow({
        layout: 'card',
        state: 'approved',
        decidedBy: 'you',
        decidedIn: 'Reviews',
        decidedAt: '2026-11-02T10:44:00.000Z',
        notice: "The run is continuing, so this page changed. You don't need to do anything here.",
      }),
    });

    const article = getByRole('article', { name: 'Approved by you in Reviews at 10:44\u00a0AM' });
    expect(article.classList.contains('cinder-approval-card--elsewhere')).toBe(true);
    expect(article.querySelector('svg')).not.toBeNull();
    expect(
      squash(container.querySelector('.cinder-approval-card__elsewhere-body')?.textContent),
    ).toBe(
      "Refund order 4471 for $42.00, Issue refund. The run is continuing, so this page changed. You don't need to do anything here.",
    );
    // Nothing of the card is left to answer or read: no input, no details, no buttons.
    expect(container.querySelector('.cinder-payload-inspector')).toBeNull();
    expect(queryByRole('button')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__readonly-summary')).toBeNull();
  });

  test('a question answered elsewhere reads Answered by you in Reviews and names no tool', () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: refundRow({
        layout: 'card',
        question: 'Which environment should the release go to?',
        tool: { name: 'ask-user', label: 'Ask a question', risk: 'low' },
        state: 'approved',
        outcomeLabel: 'Answered',
        decidedBy: 'you',
        decidedIn: 'Reviews',
        decidedAt: '2026-11-02T10:44:00.000Z',
        notice: "The run is continuing, so this page changed. You don't need to do anything here.",
      }),
    });

    const article = getByRole('article', { name: 'Answered by you in Reviews at 10:44\u00a0AM' });
    expect(article.classList.contains('cinder-approval-card--elsewhere')).toBe(true);
    expect(
      squash(container.querySelector('.cinder-approval-card__elsewhere-body')?.textContent),
    ).toBe(
      "Which environment should the release go to? The run is continuing, so this page changed. You don't need to do anything here.",
    );
  });

  test('a decision made here still draws the whole card', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'card',
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:44:00.000Z',
      }),
    });

    expect(container.querySelector('.cinder-approval-card--elsewhere')).toBeNull();
    expect(container.querySelector('.cinder-payload-inspector')).not.toBeNull();
  });
});

describe('ApprovalCard decided row order', () => {
  test('reads the question, the tool line, the input and then the decision', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'row',
        tool: { name: 'create-workflow', risk: 'medium' },
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:42:00.000Z',
        onResolve: undefined,
      }),
    });

    const order = [
      '.cinder-approval-card__row-question',
      '.cinder-approval-card__line',
      '.cinder-approval-card__input-list',
      '.cinder-approval-card__outcome',
    ].map((selector) => container.querySelector(selector));
    for (const [index, element] of order.entries()) {
      expect(element, `missing ${index}`).not.toBeNull();
      const next = order[index + 1];
      if (element !== null && next !== undefined && next !== null) {
        expect(
          element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    }
    expect(container.querySelector('.cinder-approval-card__tool-label')).toBeNull();
  });
});

describe('ApprovalCard on a phone', () => {
  test('wraps a command so none of it hides behind a sideways scroll', () => {
    const { container } = render(ApprovalCard, {
      ...approvalCardProps({
        operation: { kind: 'command', command: 'bun run components:check --filter=cinder' },
      }),
    });

    expect(container.querySelector('.cinder-code-block--wrap')).not.toBeNull();
  });

  test('puts the status badges above the question in a narrow card', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /@container \(inline-size < 32rem\) \{[^@]*__header \{\s*display: grid;[^}]*'icon badges'\s*'icon title';[^}]*row-gap: 0;/,
    );
    expect(css).toMatch(/__badges \{\s*grid-area: badges;/);
    expect(css).toMatch(/__badges:not\(:has\(\*\)\) \{\s*display: none;/);
    expect(css).toMatch(/__title-group \{\s*grid-area: title;/);
  });

  test('names the risk glyph wrapper so the narrow layout can place it', () => {
    const { container } = render(ApprovalCard, { ...approvalCardProps() });

    expect(
      container.querySelector('.cinder-approval-card__header > .cinder-approval-card__risk-tip'),
    ).not.toBeNull();
  });

  test('keeps Deny and the primary decision compact 44px targets at the trailing edge in a narrow card', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    // Intrinsic width, never equal or full width.
    expect(css).toMatch(
      /@container \(inline-size < 32rem\) \{[^@]*__action-buttons\s+\.cinder-button:is\(\s*\.button-size-extra-small,\s*\.button-size-small,\s*\.button-size-medium,\s*\.button-size-large\s*\)\s*\{\s*flex: 0 1 auto;/,
    );
    // 44px tall with a mouse. On a touch screen the Button's own hit area is the 44px target.
    expect(css).toMatch(
      /@media not \(any-pointer: coarse\) \{\s*\.cinder-approval-card__action-buttons\s+\.cinder-button:is\([^)]*\)\s*\{\s*min-height: var\(--cinder-touch-target-min\);/,
    );
    expect(css).toMatch(
      /@container \(inline-size < 32rem\) \{(?:[^@]|@media not \(any-pointer: coarse\))*__action-buttons \{\s*flex: 1 1 100%;\s*justify-content: flex-end;/,
    );
  });

  test('every approval action row ends at the trailing edge with the primary last and the note toggle leading', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \{[\s\S]*?justify-content: flex-end;[\s\S]*?\}/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__note-toggle-tip \{[\s\S]*?margin-inline-end: auto;/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__settled-actions \{[\s\S]*?justify-content: flex-end;[\s\S]*?margin-inline-start: auto;/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__editor-actions \{[\s\S]*?justify-content: flex-end;/,
    );
  });

  test('lets row actions wrap intrinsically while preserving the shared touch target minimum', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \{[\s\S]*?flex-wrap: wrap;[\s\S]*?inline-size: 100%;[\s\S]*?min-inline-size: 0;/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions\s+\.cinder-button:is\(\s*\.button-size-extra-small,\s*\.button-size-small,\s*\.button-size-medium,\s*\.button-size-large\s*\)\s*\{[\s\S]*?min-inline-size: var\(--cinder-touch-target-min\);/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \.cinder-inline-confirm__two-press-hint \{[\s\S]*?flex: 1 0 100%;/,
    );
  });

  test('a receipt card has the padding and gap an expired card has, with room for the 44px Details area', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    // No rule gives a receipt its own padding: the three settled states share the decision card's.
    expect(css).not.toMatch(/\.cinder-approval-card--decision:has\(/);
    // The card's own block padding (12px) holds the 10px the Details control's hit area overhangs.
    expect(css).toMatch(
      /\.cinder-approval-card--decision \{[\s\S]*?padding: var\(--cinder-space-3\);/,
    );
  });

  test('keeps grouped row cards compact without weakening action targets', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );

    expect(css).toMatch(
      /\.cinder-approval-card--row \{[\s\S]*?gap: var\(--cinder-space-1\);[\s\S]*?padding: var\(--cinder-space-2\);/,
    );
    expect(css).toMatch(/\.cinder-approval-card__row-body,[\s\S]*?gap: var\(--cinder-space-1\);/);
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \{[\s\S]*?gap: var\(--cinder-space-1\);/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions\s+\.cinder-button:is\(\s*\.button-size-extra-small,\s*\.button-size-small,\s*\.button-size-medium,\s*\.button-size-large\s*\)\s*\{[\s\S]*?min-inline-size: var\(--cinder-touch-target-min\);/,
    );
  });
});

describe('ApprovalCard receipt details', () => {
  const css = readFileSync(
    new URL(
      '../../../../approval-card/src/components/approval-card/approval-card.css',
      import.meta.url,
    ),
    'utf8',
  ).replace(/\s+/gu, ' ');

  test('the note and the result share one label style and one gap after it', () => {
    // One rule for both labels: the same ink and weight, and no margin of its own, so the single
    // space the markup leaves after each is the whole gap.
    expect(css).toMatch(
      /\.cinder-approval-card__decision-note-label, \.cinder-approval-card__result-label \{ color: var\(--cinder-text-default\); font-weight: var\(--cinder-font-semibold\); \}/u,
    );
    const label = /\.cinder-approval-card__decision-note-label \{([^}]*)\}/u.exec(css);
    expect(label).toBeNull();
  });

  test('both values are in the default ink in the details, whatever the note is elsewhere', () => {
    expect(css).toMatch(
      /\.cinder-approval-card__receipt-details \.cinder-approval-card__decision-note \{ color: var\(--cinder-text-default\); \}/u,
    );
    // Outside the details the note stays muted.
    expect(css).toMatch(
      /\.cinder-approval-card__decision-note \{[^}]*color: var\(--cinder-text-muted\);/u,
    );
  });
});

describe('ApprovalCard sizing', () => {
  test('the action buttons share one height floor, and the file copy glyph is a full icon', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(
      /\.cinder-approval-card__action-buttons \.cinder-button \{\s*min-block-size: var\(--cinder-control-height-md\);/,
    );
    const copy = css.slice(
      css.indexOf('.cinder-approval-card__file .cinder-approval-card__file-copy {'),
    );
    const body = copy.slice(0, copy.indexOf('}'));
    expect(body).toContain('font-size: 1rem');
    expect(body).not.toMatch(/\n\s*padding:/);
  });
});

describe('ApprovalCard round three', () => {
  test('an expired detail does not warn that approving cannot be undone', () => {
    const { container } = render(ApprovalCard, {
      props: refundRow({
        layout: 'detail',
        state: 'expired',
        notice: 'This approval expired, so nothing was refunded.',
      }),
    });

    expect(container.querySelector('.cinder-approval-card__detail-risk')).toBeNull();
    expect(container.textContent).not.toContain('Can’t be undone');
  });

  test('a pending detail still warns that approving cannot be undone', () => {
    const { container } = render(ApprovalCard, { props: refundRow({ layout: 'detail' }) });

    expect(container.textContent).toContain('Can’t be undone');
  });

  test('the edit panel draws no box of its own around the JSON editor', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    const rule = css.match(/\n {2}\.cinder-approval-card__editor \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('display: flex');
    expect(rule).not.toMatch(/border:|background:|padding:/);
  });

  test('the note toggle draws its focus ring inside the button, clear of the clipping surface', () => {
    const css = readFileSync(
      new URL(
        '../../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle:focus-visible \{[^}]*outline-offset: calc\(-1 \* var\(--cinder-ring-width\)\);[^}]*box-shadow: inset 0 0 0 var\(--cinder-ring-width\)/s,
    );
  });
});
