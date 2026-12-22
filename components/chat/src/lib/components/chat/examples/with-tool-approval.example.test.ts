/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/svelte');
const { default: WithToolApprovalExample } = await import('./with-tool-approval.example.svelte');

afterEach(cleanup);

test('the approval shows the deployment target and version in the command being approved', async () => {
  const { container } = render(WithToolApprovalExample);
  const command = container.querySelector('[data-cinder-tool-approval] pre');
  expect(command?.textContent).toContain('--environment production');
  expect(command?.textContent).toContain('--version 2.4.1');
});

for (const [decision, response] of [
  ['Approve', 'Approved. Deploying version 2.4.1 to production now.'],
  ['Deny', 'Deployment cancelled. The production environment was not modified.'],
  ['Dismiss', 'Approval dismissed. The production environment was not modified.'],
] as const) {
  test(`resolves the tool approval once when ${decision} is selected`, async () => {
    render(WithToolApprovalExample);

    if (decision === 'Dismiss') {
      // The one-row approval (COR-1832) has no Dismiss button; Escape dismisses it.
      const approval = await waitFor(() => {
        const element = document.querySelector('[data-cinder-tool-approval]');
        expect(element).not.toBeNull();
        return element as Element;
      });
      await fireEvent.keyDown(approval, { key: 'Escape' });
    } else {
      await fireEvent.click(screen.getByRole('button', { name: decision }));
    }

    await waitFor(() => {
      const messages = screen.getAllByText((content) => content.includes(response));
      expect(messages).toHaveLength(1);
      expect(messages[0]?.textContent).toContain('Tool call ID: call-deploy-prod');
    });
  });
}
