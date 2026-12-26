import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';
import { logLine } from '../../runs/run-log-cases.test-support.ts';
import StepDetail from './step-detail.svelte';

type EntryOverrides = { [K in keyof WorkflowTimelineEntry]?: WorkflowTimelineEntry[K] | undefined };

function entry(overrides: EntryOverrides = {}): WorkflowTimelineEntry {
  // A key set to `undefined` stands for an entry the engine reported without it.
  return {
    step: 1,
    operationType: 'activity',
    operationLabel: 'chargeCard',
    inputSummary: '{"orderId":"ord_1"}',
    outputSummary: '{"chargeId":"ch_1"}',
    timestamp: 1_000,
    duration: 18,
    status: 'completed',
    ...overrides,
  } as WorkflowTimelineEntry;
}

const bar: WaterfallBar = { offset: 0, width: 10, open: false, instant: false, startedAfter: 5 };

describe('StepDetail', () => {
  test('opens with the name and one status line: the word, when it started, how long it took, and the raw name', () => {
    const { getByRole, container } = render(StepDetail, {
      props: { entry: entry(), bar, open: true },
    });
    expect(getByRole('heading', { level: 3, name: 'Charge card' })).not.toBeNull();
    const status = container.querySelector('.ib-step-detail__status')?.textContent ?? '';
    expect(status).toContain('Succeeded');
    expect(status).toContain('started with the run');
    expect(status).toContain('took 18ms');
    expect(status).toContain('chargeCard');
  });

  test('says when a later step began, counted from the run’s start', () => {
    const { container } = render(StepDetail, {
      props: { entry: entry(), bar: { ...bar, startedAfter: 1_000 }, open: true },
    });
    expect(container.querySelector('.ib-step-detail__status')?.textContent).toContain(
      'started 1s into the run',
    );
  });

  test('keeps when it started and how long it took together, so neither wraps to a line alone', () => {
    const { container } = render(StepDetail, { props: { entry: entry(), bar, open: true } });
    const times = container.querySelector('.ib-step-detail__times');
    expect([...(times?.children ?? [])].map((time) => time.textContent?.trim())).toEqual([
      'started with the run',
      'took 18ms',
    ]);
  });

  test('shows an ordinary step’s output and then its input, one under the other', () => {
    const { getByRole, queryByText } = render(StepDetail, {
      props: { entry: entry(), bar, open: true },
    });
    const output = getByRole('group', { name: 'Output' });
    const input = getByRole('group', { name: 'Input' });
    expect(within(output).getByText('ch_1')).not.toBeNull();
    expect(within(input).getByText('ord_1')).not.toBeNull();
    expect(output.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    // Both have a JSON view, so there is nothing more to fold away.
    expect(queryByText('Raw payloads')).toBeNull();
  });

  test('has one switch for the output and the input, and keeps the only payload’s own', async () => {
    const both = render(StepDetail, { props: { entry: entry(), bar, open: false } });
    const choice = both.getAllByRole('radiogroup');
    expect(choice).toHaveLength(1);
    await fireEvent.click(both.getByRole('radio', { name: 'JSON' }));
    for (const name of ['Output', 'Input']) {
      expect(within(both.getByRole('group', { name })).getByRole('tree')).not.toBeNull();
    }
    both.unmount();

    const going = render(StepDetail, {
      props: { entry: entry({ status: 'running', outputSummary: undefined }), bar, open: true },
    });
    const input = within(going.getByRole('group', { name: 'Input' }));
    expect(going.getAllByRole('radiogroup')).toHaveLength(1);
    await fireEvent.click(input.getByRole('radio', { name: 'JSON' }));
    expect(input.getByRole('tree')).not.toBeNull();
  });

  const asked = {
    operationLabel: 'agent',
    inputSummary: JSON.stringify({
      input: { agent: 'assistant', message: 'Find the release.' },
      trigger: { kind: 'schedule' },
      previous: null,
      workflowId: 'run-id',
      step: 0,
      stepAddress: '0',
    }),
  };

  test('shows what an agent answered and what it was asked, as text, with the payloads folded', async () => {
    const { getByRole, getByText, container } = render(StepDetail, {
      props: {
        entry: entry({
          ...asked,
          outputSummary: '{"content":"It was **1.2**.","output":null,"finishReason":"stop"}',
        }),
        documentWorkflowId: 'run-id',
        bar,
        open: false,
      },
    });
    const result = getByRole('region', { name: 'Result' });
    expect(result.querySelector('strong')?.textContent).toBe('1.2');
    const prompt = getByRole('region', { name: 'Prompt' });
    expect(prompt.textContent).toContain('To Assistant');
    expect(prompt.textContent).toContain('Find the release.');
    expect(container.textContent).not.toContain('stepAddress');
    await fireEvent.click(getByText('Raw payloads'));
    await waitFor(() => expect(container.textContent).toContain('stepAddress'));
    // One switch for the two raw payloads.
    expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
    expect(container.textContent).toContain('finishReason');
    expect(container.textContent).not.toContain('run-id');
  });

  test('leads a failed agent step with why it failed, in words, and keeps the whole error folded', async () => {
    const { getByRole, getByText, container } = render(StepDetail, {
      props: {
        entry: entry({
          ...asked,
          status: 'failed',
          outputSummary:
            'Agent "assistant" failed (finish reason "error"): {"message":"GitHub didn’t answer"}',
        }),
        documentWorkflowId: 'run-id',
        bar,
        open: false,
      },
    });
    const error = getByRole('region', { name: 'Error' });
    expect(error.querySelector('p')?.textContent).toBe('GitHub didn’t answer');
    const prompt = getByRole('region', { name: 'Prompt' });
    expect(error.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(container.textContent).not.toContain('finish reason');
    await fireEvent.click(getByText('Raw payloads'));
    await waitFor(() => expect(container.textContent).toContain('finish reason'));
  });

  test('says when an agent finished without writing anything', () => {
    const { getByRole } = render(StepDetail, {
      props: {
        entry: entry({ ...asked, outputSummary: '{"content":"","output":null}' }),
        documentWorkflowId: 'run-id',
        bar,
        open: false,
      },
    });
    expect(getByRole('region', { name: 'Result' }).textContent).toContain(
      'The agent finished without a written answer.',
    );
  });

  test('hides only the confirmed document execution ID and preserves nested user input', async () => {
    const input = {
      input: { workflowId: 'user-id', value: 'hello' },
      trigger: null,
      previous: null,
      workflowId: 'run-id',
      step: 1,
      stepAddress: '1',
    };
    const value = entry({ inputSummary: JSON.stringify(input) });
    const confirmed = render(StepDetail, {
      props: { entry: value, documentWorkflowId: 'run-id', bar, open: false },
    });
    const shown = confirmed.getByRole('group', { name: 'Input' });
    expect(shown.textContent).toContain('user-id');
    await fireEvent.click(confirmed.getByRole('radio', { name: 'JSON' }));
    expect(shown.textContent).not.toContain('run-id');
    confirmed.unmount();
    const ordinary = render(StepDetail, { props: { entry: value, bar, open: false } });
    expect(ordinary.container.textContent).toContain('run-id');
  });

  test('masks the confirmed execution ID in both failed-step payload views', async () => {
    const value = entry({
      status: 'failed',
      inputSummary: JSON.stringify({
        input: { workflowId: 'user-id', value: 'hello' },
        trigger: null,
        previous: null,
        workflowId: 'run-id',
        step: 1,
        stepAddress: '1',
      }),
    });
    const view = render(StepDetail, {
      props: { entry: value, documentWorkflowId: 'run-id', bar, open: false },
    });
    const input = within(view.getByRole('group', { name: 'Input' }));
    expect(view.container.textContent).not.toContain('run-id');
    expect(view.container.textContent).toContain('user-id');
    await fireEvent.click(input.getByRole('radio', { name: 'JSON' }));
    expect(view.container.textContent).not.toContain('run-id');
    view.unmount();
    const ordinary = render(StepDetail, { props: { entry: value, bar, open: false } });
    expect(ordinary.container.textContent).toContain('run-id');
  });

  test('says a failed step’s error as text beside its input, with its logs open', async () => {
    const { getByRole, container } = render(StepDetail, {
      props: {
        entry: entry({
          status: 'failed',
          inputSummary: '{"orderId":"ord_1","token":"[REDACTED]"}',
          outputSummary: '"card declined"',
        }),
        bar,
        open: true,
        logs: [logLine(0, 1, 'declined')],
      },
    });
    const input = within(getByRole('group', { name: /^Input$/ }));
    const error = getByRole('region', { name: 'Error' });
    expect(input.getByText('ord_1')).not.toBeNull();
    expect(input.getByText('[REDACTED]')).not.toBeNull();
    expect(error.querySelector('p')?.textContent).toBe('card declined');
    await fireEvent.click(input.getByRole('radio', { name: 'JSON' }));
    expect(input.getByRole('radio', { name: 'JSON' }).getAttribute('aria-checked')).toBe('true');
    expect(input.getByText(/\[REDACTED\]/)).not.toBeNull();
    const logs = container.querySelector('[data-section="step-logs"] summary');
    expect(logs?.textContent?.trim()).toBe('Logs');
    expect(logs?.closest('details')?.open).toBe(true);
    // The sentence is the whole error, so it is not kept a second time.
    expect(container.textContent).not.toContain('Raw payloads');
  });

  test('says the output of a step still going is to come, and of one that ended was not kept', () => {
    const { getByText } = render(StepDetail, {
      props: {
        entry: entry({ status: 'running', outputSummary: undefined, duration: undefined }),
        bar: { ...bar, open: true },
        open: true,
        elapsed: 190_000,
      },
    });
    expect(getByText('Appears when the step finishes.')).not.toBeNull();
    expect(getByText('3m 10s so far')).not.toBeNull();
    const ended = render(StepDetail, {
      props: { entry: entry({ outputSummary: undefined }), bar, open: false },
    });
    expect(ended.getByText('Nothing was kept.')).not.toBeNull();
  });

  test('lists the branches of a step that ran several things, and how many were left out', () => {
    const { container } = render(StepDetail, {
      props: {
        entry: entry({
          operationType: 'race',
          operationLabel: 'race',
          branches: [
            {
              index: 0,
              key: 'fast',
              operationId: 'a',
              operationType: 'activity',
              operationLabel: 'fastPath',
              outcome: 'won',
            },
            {
              index: 1,
              operationId: 'b',
              operationType: 'activity',
              operationLabel: 'slowPath',
              outcome: 'rejected',
              errorSummary: 'timed out',
            },
          ],
          branchesOmitted: 3,
        }),
        bar,
        open: true,
      },
    });
    const branches = container.querySelectorAll('.ib-step-detail__branch');
    expect(branches).toHaveLength(2);
    expect(branches[0]?.textContent).toContain('fast');
    expect(branches[0]?.textContent).toContain('won');
    expect(branches[1]?.textContent).toContain('slowPath');
    expect(branches[1]?.textContent).toContain('failed');
    expect(branches[1]?.textContent).toContain('timed out');
    expect(container.textContent).toContain('3 more not listed');
  });

  test('lists a workflow file’s timed wait in words, with none of the engine’s names', () => {
    const { container } = render(StepDetail, {
      props: {
        entry: entry({
          operationType: 'race',
          operationLabel: 'race',
          branches: [
            {
              index: 0,
              key: 'signal',
              documentStep: 0,
              operationId: 'a',
              operationType: 'wait-signal',
              operationLabel: 'approve',
              outcome: 'won',
            },
            {
              index: 1,
              key: 'timeout',
              operationId: 'b',
              operationType: 'sleep',
              operationLabel: 'sleep',
              outcome: 'lost',
            },
          ],
        }),
        title: 'Wait for approval',
        documentSteps: [{ title: 'Wait for approval', kind: 'await-signal', signal: 'approve' }],
        bar,
        open: true,
      },
    });
    const names = [...container.querySelectorAll('.ib-step-detail__branch-name')];
    expect(names.map((name) => name.textContent)).toEqual(['Wait for approval', 'Time limit']);
    expect(container.querySelector('.ib-step-detail__raw')).toBeNull();
  });

  test('says when the engine did not report the branches of a group', () => {
    const { getByText } = render(StepDetail, {
      props: {
        entry: entry({ operationType: 'parallel', operationLabel: 'parallel' }),
        bar,
        open: true,
      },
    });
    expect(getByText('This step’s branches were not reported.')).not.toBeNull();
  });

  test('says a running entry the run has left has ended, not that it is running', () => {
    const { container } = render(StepDetail, {
      props: {
        entry: entry({ status: 'running', duration: undefined }),
        bar: { ...bar, open: false },
        open: false,
      },
    });
    const status = container.querySelector('.ib-step-detail__status')?.textContent ?? '';
    expect(status).toContain('Ended');
    expect(status).not.toContain('Running');
    expect(status).not.toContain('still going');
  });

  test('has no start to show for a step with no bar', () => {
    const { container } = render(StepDetail, {
      props: { entry: entry({ duration: undefined }), bar: undefined, open: true },
    });
    expect(container.querySelector('.ib-step-detail__status')?.textContent).toContain(
      'no start time kept',
    );
  });

  test('renders what the step offers to do', () => {
    const actions = createRawSnippet(() => ({ render: () => '<button>Complete…</button>' }));
    const { getByRole } = render(StepDetail, {
      props: { entry: entry(), bar, open: true, actions },
    });
    expect(getByRole('button', { name: 'Complete…' })).not.toBeNull();
  });

  test('lists the lines logged under the step, in the order logged', () => {
    const { container } = render(StepDetail, {
      props: {
        entry: entry(),
        bar,
        open: true,
        logs: [logLine(0, 1, 'charging'), logLine(1, 1, 'charged')],
      },
    });
    const section = container.querySelector('[data-section="step-logs"]');
    expect(section?.querySelector('h4')?.textContent).toBe('Logs');
    expect(section?.querySelector('button')).toBeNull();
    expect([...(section?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
      expect.stringContaining('charging'),
      expect.stringContaining('charged'),
    ]);
  });

  test('has no Logs section for a step with no lines, or when none could be placed', () => {
    for (const logs of [undefined, []] as const) {
      const { container, unmount } = render(StepDetail, {
        props: { entry: entry(), bar, open: true, logs },
      });
      expect(container.querySelector('[data-section="step-logs"]')).toBeNull();
      unmount();
    }
  });
});
