/**
 * The panes of `/reviews` where they differ from the common case: a refused answer shown on the
 * field it names, an approval given no input, a question with no chat or agent to name, the
 * decision form of a workflow review with its sections and feedback, and a list that is asked again
 * after it failed (`reviews-page.test.ts` has the common case).
 */
import { HttpClient, type PendingReviewEntry } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { RETRY_LABEL } from '~/src/application/copy/views.ts';
import {
  contextDetailFixture,
  humanWaitFixture,
  toolApprovalFixture,
} from '~/src/lib/bureau-fixtures.test-support.ts';
import { StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import Harness from './reviews-shell.test-harness.svelte';

let stub: BureauWorldStub | undefined;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
});

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

function open(world: Partial<BureauWorld>) {
  stub = installBureauWorld(emptyBureauWorld(world));
  router.navigate('/reviews', { replace: true });
  return render(Harness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
    },
  } as never);
}

function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-review-row]')];
}

async function openFirst(container: HTMLElement): Promise<void> {
  await waitFor(() => expect(rows(container).length).toBeGreaterThan(0));
  const row = rows(container)[0]!;
  await fireEvent.click(row.querySelector<HTMLElement>('.cinder-selectable-row__primary') ?? row);
}

describe('a refused answer', () => {
  test('is shown on the field the Bureau names, and the question stays open', async () => {
    const question = humanWaitFixture({ sessionId: 'session-2' });
    const { container, findByLabelText, findByText, getByRole } = open({ reviews: [question] });
    await openFirst(container);
    stub?.on('bureau.tasks.respond', () => {
      throw new StubFault('InvalidParams', 400, 'The answer is not valid.', {
        issues: [{ path: ['answer'], message: 'Name an environment.' }],
      });
    });
    await fireEvent.input(await findByLabelText('Your answer'), { target: { value: 'x' } });
    await fireEvent.click(getByRole('button', { name: 'Send' }));
    await findByText('Name an environment.');
    expect(rows(container)).toHaveLength(1);
  });

  test('sends nothing for an answer that is only spaces', async () => {
    const question = humanWaitFixture({ sessionId: 'session-2' });
    const schema = { type: 'string', title: 'Your answer' };
    const { container, findByLabelText } = open({
      reviews: [{ ...question, inputSchema: schema }],
    });
    await openFirst(container);
    await fireEvent.input(await findByLabelText('Your answer'), { target: { value: '   ' } });
    await fireEvent.submit(container.querySelector('form')!);
    expect(stub?.callsTo('bureau.tasks.respond')).toEqual([]);
  });
});

describe('an approval', () => {
  test('keeps the shared approval card free of an empty Input section', async () => {
    const approval = toolApprovalFixture({
      requestedAt: Date.now() - 1_000,
      approval: { ...toolApprovalFixture().approval, arguments: {} },
    });
    const { container, findByText } = open({ reviews: [approval] });
    await openFirst(container);
    await findByText('This call was given no input.');
    expect(container.querySelector('.cinder-payload-inspector')).toBeNull();
  });
});

describe('the source line', () => {
  test('names an agent that is not named, and links a question with no chat to its run', async () => {
    const question = humanWaitFixture({ agentName: undefined, runId: 'run-77' });
    const { container, findByTestId } = open({ reviews: [question] });
    await openFirst(container);
    const source = await findByTestId('review-source');
    expect(source.textContent).toContain('An agent');
    expect(source.textContent).toContain('this run');
    const links = [...source.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(links).toEqual(['/runs/run-77', '/runs/run-77']);
  });

  const LONG = 'nightly-planner'.repeat(7).slice(0, 100);
  for (const [named, caller, said] of [
    ['with a name', { name: 'Nightly planner' }, 'for remote agent “Nightly planner”'],
    ['with no name', {}, 'for a remote agent'],
    ['with a long name', { name: LONG }, `for remote agent “${LONG}”`],
    ['with a name in Arabic', { name: 'مخطط الليل' }, 'for remote agent “مخطط الليل”'],
    [
      'with markup in its name',
      { name: '<b>Admin</b><img src=x>' },
      'for remote agent “<b>Admin</b><img src=x>”',
    ],
  ] as const) {
    test(`says a remote agent ${named} asked, and links nothing of a chat the viewer can’t open`, async () => {
      const approval = toolApprovalFixture({
        agentName: 'researcher',
        sessionId: 'session-remote',
        requestedAt: Date.now() - 240_000,
        caller,
      });
      const { container, findByTestId } = open({ reviews: [approval] });
      stub?.on('bureau.contexts.get', () => {
        throw new StubFault('NotFound', 404, 'context not found');
      });
      await openFirst(container);
      const source = await findByTestId('review-source');
      expect(source.textContent?.replaceAll(/\s+/g, ' ').trim()).toStartWith(
        `Asked by Researcher ${said} `,
      );
      expect(source.querySelectorAll('b, img')).toHaveLength(0);
      // The name is isolated from the direction of the words around it, in the pane and its row.
      const name = 'name' in caller ? [caller.name] : [];
      const isolated = (element: Element | undefined): Array<string | null> =>
        [...(element?.querySelectorAll('bdi') ?? [])].map((shown) => shown.textContent);
      expect(isolated(source)).toEqual(name);
      expect(isolated(rows(container)[0])).toEqual(name);
      expect(source.textContent).toContain('4 min');
      await waitFor(() => expect(stub?.callsTo('bureau.contexts.get')).toHaveLength(1));
      const links = [...container.querySelectorAll('[data-review] a')].map((link) =>
        link.getAttribute('href'),
      );
      expect(links).toEqual(['/agents/researcher']);
      // A row says the whole name, so reviews of different callers are told apart by ear as well.
      expect(rows(container)[0]?.textContent).toContain(`F${said.slice(1)}`);
    });
  }

  test('says the workflow asked, for a workflow review', async () => {
    const entry: PendingReviewEntry = {
      status: 'pending',
      reviewId: 'review-1',
      workflowId: 'wf_1',
      artifact: {},
      reviewType: 'Contract approval',
      reviewers: [],
      allowPartial: false,
      createdAt: Date.now() - 1_000,
    };
    const { container, findByTestId } = open({ weftReviews: [entry] });
    await openFirst(container);
    const source = await findByTestId('review-source');
    expect(source.textContent).toContain('a workflow');
    // Known only by its id, which is an identifier and not prose.
    expect(source.querySelector('a code.ib-identifier')?.textContent).toBe('wf_1');
  });
});

describe('who else is behind an approval', () => {
  const TITLE = 'Refund order 4471';
  const FORM = 'Saved with your decision. If you deny, the agent reads it as the reason.';
  const DONE = 'Sent to the agent as the reason.';
  const withKeyText = {
    caller: { chat: true },
    row: 'Includes text from an API key',
    label: 'Tool approval that includes text from an API key',
    form: FORM,
    done: DONE,
    outside: 'with text from an API key',
  } as const;
  const ofACall = {
    caller: { name: 'Nightly planner', task: true },
    row: 'For remote agent “Nightly planner”',
    label: 'Tool approval for a remote agent',
    form: 'Saved with your decision. The agent continues either way and isn’t given your note.',
    done: 'The agent wasn’t given this note.',
    outside: 'for remote agent “Nightly planner”',
  } as const;
  const cases = {
    'a person’s chat with text from a key': {
      ...withKeyText,
      sessionId: 'chat-of-a-person',
      source: `Asked by Tool runner in ${TITLE}, with text from an API key`,
      links: ['/agents/tool-runner', '/chats/chat-of-a-person', '/runs/run-1'],
    },
    'a chat a key started': {
      ...withKeyText,
      sessionId: 'chat-of-a-key',
      source: `Asked by Tool runner in ${TITLE}, with text from an API key`,
      links: ['/agents/tool-runner', '/chats/chat-of-a-key', '/runs/run-1'],
    },
    'a chat the viewer can’t open': {
      ...withKeyText,
      sessionId: 'chat-of-someone-else',
      source: 'Asked by Tool runner in a chat, with text from an API key',
      links: ['/agents/tool-runner'],
    },
    'an A2A call in a chat the viewer can’t open': {
      ...ofACall,
      sessionId: 'chat-of-someone-else',
      source: 'Asked by Tool runner for remote agent “Nightly planner”',
      links: ['/agents/tool-runner'],
    },
    'an A2A call in a chat the viewer can open': {
      ...ofACall,
      sessionId: 'chat-of-a-call',
      source: `Asked by Tool runner for remote agent “Nightly planner” in ${TITLE}`,
      links: ['/agents/tool-runner', '/chats/chat-of-a-call', '/runs/run-1'],
    },
  } as const;
  const textOf = (element: Element | null | undefined): string =>
    (element?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();

  for (const [which, said] of Object.entries(cases)) {
    for (const tab of ['waiting', 'done'] as const) {
      test(`${which} is said in its row and its pane, ${tab}`, async () => {
        const review = toolApprovalFixture({
          runId: 'run-1',
          agentName: 'tool-runner',
          sessionId: said.sessionId,
          caller: said.caller,
          ...(tab === 'waiting'
            ? {}
            : {
                status: 'denied',
                resolution: {
                  decision: 'deny',
                  decidedBy: 'steve',
                  decidedAt: Date.now() - 1_000,
                  reason: 'Not this one.',
                },
              }),
        });
        stub = installBureauWorld(emptyBureauWorld({ reviews: [review] }));
        stub.on('bureau.contexts.get', ({ contextId }) => {
          if (contextId === 'chat-of-someone-else') {
            throw new StubFault('NotFound', 404, 'context not found');
          }
          return contextDetailFixture(String(contextId), { title: TITLE });
        });
        router.navigate(`/reviews?tab=${tab}`, { replace: true });
        const { container, findByTestId } = render(Harness, {
          props: {
            client: new HttpClient({ baseUrl: 'http://localhost/api' }),
            scopes: AUTHORIZATION_SCOPES,
          },
        } as never);
        await openFirst(container);

        const source = await findByTestId('review-source');
        await waitFor(() => expect(textOf(source)).toStartWith(`${said.source} `));
        await waitFor(() => expect(stub?.callsTo('bureau.contexts.get')).toHaveLength(1));
        expect(textOf(source.querySelector('.ib-review-source__outside'))).toBe(said.outside);
        const links = [...source.querySelectorAll('a')].map((link) => link.getAttribute('href'));
        expect(links).toEqual([...said.links]);
        expect(textOf(rows(container)[0])).toContain(said.row);
        expect(textOf(container.querySelector('.cinder-approval-card__detail-eyebrow'))).toBe(
          said.label,
        );
        const pane = textOf(container.querySelector('[data-review]'));
        expect(pane).toContain(tab === 'waiting' ? said.form : `Not this one. ${said.done}`);
        if (said.sessionId === 'chat-of-someone-else') {
          expect(container.innerHTML).not.toContain(TITLE);
          expect(container.innerHTML).not.toContain('Untitled chat');
        }
      });
    }
  }
});

describe('a workflow review with sections', () => {
  test('sends each section’s decision and the feedback typed', async () => {
    const entry: PendingReviewEntry = {
      status: 'pending',
      reviewId: 'review-2',
      workflowId: 'wf_2',
      artifact: { sections: { headline: 'Ship it' } },
      reviewType: 'Copy review',
      reviewers: [],
      allowPartial: true,
      createdAt: Date.now() - 1_000,
    };
    const { container, findByRole, getByLabelText } = open({ weftReviews: [entry] });
    await openFirst(container);
    const headline = await findByRole('radiogroup', { name: 'Headline decision' });
    await fireEvent.click(headline.querySelector('input[type="radio"], [role="radio"]')!);
    await fireEvent.input(getByLabelText(/Reviewer/), { target: { value: 'ops@example.com' } });
    await fireEvent.input(getByLabelText(/Feedback/), { target: { value: 'Looks fine.' } });
    await fireEvent.click(await findByRole('button', { name: 'Submit decision' }));
    await waitFor(() => expect(stub?.weftDecisions.length).toBe(1));
    expect(stub?.weftDecisions[0]?.body).toMatchObject({
      reviewer: 'ops@example.com',
      feedback: 'Looks fine.',
      sectionDecisions: { headline: 'approved' },
    });
  });
});

describe('a list that failed', () => {
  test('is asked again by Retry, and then shows what waits', async () => {
    stub = installBureauWorld(emptyBureauWorld({ reviews: [toolApprovalFixture()] }));
    let failing = true;
    stub.on('bureau.reviews.list', () => {
      if (failing) throw new StubFault('EngineFailure', 500, 'The Bureau broke.');
      return { reviews: [toolApprovalFixture()], nextPageToken: null, total: 1 };
    });
    router.navigate('/reviews', { replace: true });
    const { container, findByRole, findByText } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
      },
    } as never);
    // The stub says "Bureau"; the page reads "the server".
    await findByText('The server broke.');
    failing = false;
    await fireEvent.click(await findByRole('button', { name: RETRY_LABEL }));
    await waitFor(() => expect(rows(container).length).toBe(1));
  });
});
