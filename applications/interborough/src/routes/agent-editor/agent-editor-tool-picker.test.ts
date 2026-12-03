/**
 * A new agent's tools: the Add tools picker that searches and groups by source and marks a tool that
 * asks first, the table of the chosen tools, and a create that carries exactly what was picked. A
 * saved agent's form has no picker: it reads its tools as a line that points to the Access tab
 * (`agent-editor-edit-form.test.ts`). An approval a new agent sets is covered with the form
 * (`agent-editor-new-form.test.ts`).
 */
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import {
  catalogFixture,
  installBureauStub,
  type BureauStub,
  type CatalogToolFixture,
} from '~/src/lib/bureau-stub.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { toolHeading } from '~/src/routes/capabilities/capability-presentation.ts';
import { chooseModel } from './agent-editor-model-support.test-support.ts';
import Harness from './agent-editor-test-harness.test-harness.svelte';
import { AGENT_EDITOR_TOOL_PICKER_COPY } from './agent-editor-tool-picker-copy.ts';

const copy = AGENT_EDITOR_COPY;
/** What names a tool's checkbox in the picker: its heading, with the identifier shown beside it. */
const boxName = (name: string): string => toolHeading({ name, title: null });
let stub: BureauStub | undefined;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  router.navigate('/', { replace: true });
});

afterEach(() => {
  stub?.restore();
  stub = undefined;
});

const TOOLS: readonly CatalogToolFixture[] = [
  {
    name: 'bureau:workflows-create',
    description: 'Create a workflow.',
    shortDescription: null,
    source: 'bureau',
    tier: 'mutating',
    defaultApproval: 'ask',
  },
  { name: 'lookup-order', description: 'Look an order up.', shortDescription: null },
  {
    name: 'issue-refund',
    description: 'Refund an order.',
    shortDescription: null,
    tier: 'mutating',
    defaultApproval: 'ask',
  },
  {
    name: 'github__create_issue',
    description: 'Open an issue on GitHub.',
    shortDescription: null,
    tier: 'mutating',
    defaultApproval: 'ask',
  },
  { name: 'github__list_repos', description: 'List repositories.', shortDescription: null },
  {
    name: 'petstore__get_pet',
    description: 'Fetch a pet by its identifier.',
    shortDescription: null,
  },
];

const SKILLS = [
  {
    name: 'release-notes',
    description: 'Drafts release notes from a change.',
    source: { id: 'personal', kind: 'user', location: '/skills/personal', plugin: null },
    trust: 'trusted',
    trustReason: 'Listed in the configuration.',
    available: true,
    unavailableReason: null,
    allowedTools: [],
    tools: [],
  },
  {
    name: 'writing-style',
    description: 'Applies the team writing style.',
    source: { id: 'workspace', kind: 'project', location: '/skills/workspace', plugin: null },
    trust: 'trusted',
    trustReason: 'Listed in the configuration.',
    available: true,
    unavailableReason: null,
    allowedTools: [],
    tools: [],
  },
];

/** The New agent form, against a catalog of `tools`. */
function mountEditor(tools: readonly CatalogToolFixture[] = TOOLS, skills: unknown = SKILLS) {
  const installed = installBureauStub({
    'bureau.agents.catalog': () => catalogFixture({ tools }),
    'bureau.skills.list': () => ({ revision: 1, skills, sources: [], trustLocked: null }),
    'bureau.agents.definitions.create': (params) => ({ id: String(params['id']), hash: 'created' }),
  });
  stub = installed;
  const view = render(Harness, { props: {} } as never);
  return { view, stub: installed };
}

/** The definition the first call to `method` wrote. */
function writtenDefinition(installed: BureauStub, method: string): Record<string, unknown> {
  const [call] = installed.callsTo(method);
  if (call === undefined) throw new Error(`${method} was not called`);
  return (call.params as { definition: Record<string, unknown> }).definition;
}

/** The names in the table of chosen tools, in order. */
function chosenNames(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="agent-tools-table"] [data-tool]'),
  ).map((row) => row.getAttribute('data-tool') ?? '');
}

/** Opens the picker, ticks each of `names`, and closes it with Done. */
async function pick(view: ReturnType<typeof mountEditor>['view'], names: readonly string[]) {
  await fireEvent.click(await view.findByRole('button', { name: copy.addToolsAction }));
  for (const name of names) {
    await fireEvent.click(await view.findByRole('checkbox', { name: boxName(name) }));
  }
  await fireEvent.click(view.getByRole('button', { name: copy.toolPicker.done }));
}

/** The marker on a tool of the chosen list, or `null`. */
function standingIn(list: HTMLElement, tool: string): string | null {
  const row = list.querySelector(`[data-tool="${tool}"]`);
  if (row === null) throw new Error(`${tool} is not in the list`);
  return (
    row.querySelector('[data-testid="agent-tool-standing"]')?.getAttribute('data-standing') ?? null
  );
}

describe('the chosen tools', () => {
  test('says so when none is chosen, and lists the chosen ones in the catalog’s order, which is the order a create writes', async () => {
    const { view } = mountEditor();
    await view.findByRole('textbox', { name: /^Name/ });
    expect(view.getByTestId('agent-tools-none').textContent).toBe(copy.noToolsChosen);
    expect(view.getByRole('group', { name: /^Tools/ }).textContent).toContain(
      copy.newAgent.toolCount(0, 6),
    );

    await pick(view, ['github__list_repos', 'lookup-order']);
    expect(chosenNames()).toEqual(['lookup-order', 'github__list_repos']);
    expect(view.getByRole('group', { name: /^Tools/ }).textContent).toContain(
      copy.newAgent.toolCount(2, 6),
    );
  });

  test('has no Remove: a tool is cleared in the picker, and the table follows', async () => {
    const { view } = mountEditor();
    await pick(view, ['lookup-order', 'issue-refund']);
    expect(view.queryByRole('button', { name: /^Remove / })).toBeNull();

    await fireEvent.click(await view.findByRole('button', { name: copy.addToolsAction }));
    await fireEvent.click(await view.findByRole('checkbox', { name: boxName('lookup-order') }));
    await fireEvent.click(view.getByRole('button', { name: copy.toolPicker.done }));
    expect(chosenNames()).toEqual(['issue-refund']);
  });
});

describe('the Add tools picker', () => {
  async function openPicker(view: ReturnType<typeof mountEditor>['view']) {
    await fireEvent.click(await view.findByRole('button', { name: copy.addToolsAction }));
    return view.findByRole('searchbox', { name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel });
  }

  test('lists built-in tools together and each saved source separately', async () => {
    const { view } = mountEditor();
    await openPicker(view);
    const groups = Array.from(document.querySelectorAll<HTMLElement>('fieldset[data-group]'));
    expect(groups.map((group) => group.dataset['group'])).toEqual([
      'built-in',
      'saved:github',
      'saved:petstore',
    ]);
    expect(
      groups.map((group) => group.querySelector('.weft-tool-picker__legend span')?.textContent),
    ).toEqual([
      'Built in',
      'github',
      'petstore',
    ]);
    expect(
      groups.map((group) =>
        Array.from(group.querySelectorAll('[data-tool]')).map((row) =>
          row.getAttribute('data-tool'),
        ),
      ),
    ).toEqual([
      ['bureau:workflows-create', 'lookup-order', 'issue-refund'],
      ['github__create_issue', 'github__list_repos'],
      ['petstore__get_pet'],
    ]);
    expect(view.getByTestId('agent-tool-matches').textContent?.trim()).toBe('0 of 6 tools chosen');
  });

  test('searches by name, by description and by source, and says when nothing matches', async () => {
    const { view } = mountEditor();
    const search = await openPicker(view);
    const shown = () =>
      Array.from(document.querySelectorAll('fieldset [data-tool]')).map((row) =>
        row.getAttribute('data-tool'),
      );

    await fireEvent.input(search, { target: { value: 'REFUND' } });
    expect(shown()).toEqual(['issue-refund']);

    // A description: "pet" is in the description of petstore's tool, and in nothing's name but its own.
    await fireEvent.input(search, { target: { value: 'identifier' } });
    expect(shown()).toEqual(['petstore__get_pet']);

    // A source: every tool its server loaded, and no other.
    await fireEvent.input(search, { target: { value: 'github' } });
    expect(shown()).toEqual(['github__create_issue', 'github__list_repos']);
    expect(view.getByTestId('agent-tool-matches').textContent?.trim()).toBe('0 of 6 tools chosen');

    // The empty state names the term, suggests a shorter one, and clears the search (row 43p).
    await fireEvent.input(search, { target: { value: 'zzz' } });
    expect(shown()).toEqual([]);
    expect(
      view.getByRole('heading', { level: 3, name: copy.toolPicker.noMatchesTitle('zzz') }),
    ).not.toBeNull();
    expect(view.getByText(copy.toolPicker.noMatchesDescription)).not.toBeNull();
    // The search field has its own clear button of the same name; the state's sits after it.
    const clears = view.getAllByRole('button', { name: copy.toolPicker.clearSearch });
    expect(clears.length).toBe(2);
    await fireEvent.click(clears[1]!);
    expect((search as HTMLInputElement).value).toBe('');
    expect(shown()).toHaveLength(6);
  });

  test('says what each tool is, its identifier once, how risky it is and where it starts asking (rows 42h to 42j)', async () => {
    const { view } = mountEditor();
    await openPicker(view);
    const row = (name: string) =>
      document.querySelector<HTMLElement>(`fieldset [data-tool="${name}"]`);

    expect(row('issue-refund')?.querySelector('[data-testid="agent-picker-name"]')?.textContent).toBe(
      'issue-refund',
    );
    expect(row('issue-refund')?.querySelector('[data-testid="agent-picker-risk"]')?.textContent).toBe(
      'Changes things',
    );
    expect(row('issue-refund')?.querySelector('[data-testid="agent-picker-asks"]')?.textContent).toBe(
      'Asks: On changes',
    );
    // A tool that only reads asks Never, and the picker has no select for it: Access owns that.
    expect(row('lookup-order')?.querySelector('[data-testid="agent-picker-asks"]')?.textContent).toBe(
      'Asks: Never',
    );
    expect(document.querySelector('fieldset [role="combobox"]')).toBeNull();
    // The title counts the tools on offer.
    expect(view.getByTestId('agent-tool-total').textContent).toBe(copy.toolPicker.resultCount(6));
  });

  test('opens every group of a short catalog, and only the first of a long one', async () => {
    const many: CatalogToolFixture[] = [
      ...TOOLS,
      ...Array.from({ length: 36 }, (_, index) => ({
        name: `petstore__tool_${String(index)}`,
        description: 'One more.',
        shortDescription: null,
      })),
    ];
    const { view } = mountEditor(many);
    const search = await openPicker(view);
    const shown = (group: string) =>
      document.querySelectorAll(`fieldset[data-group="${group}"] [data-tool]`).length;
    expect(shown('built-in')).toBe(3);
    expect(shown('saved:github')).toBe(0);
    expect(shown('saved:petstore')).toBe(0);

    await fireEvent.click(
      document.querySelector<HTMLElement>(
        'fieldset[data-group="saved:github"] .cinder-collapsible__trigger',
      )!,
    );
    expect(shown('saved:github')).toBe(2);
    // A search opens the groups it matches.
    await fireEvent.input(search, { target: { value: 'petstore' } });
    expect(shown('saved:petstore')).toBe(37);
  });

  test('marks a tool that asks first, and shows how many of a source’s tools are chosen', async () => {
    const { view } = mountEditor();
    await openPicker(view);
    await fireEvent.click(view.getByRole('checkbox', { name: boxName('github__list_repos') }));
    const github = document.querySelector<HTMLElement>('fieldset[data-group="saved:github"]');
    if (github === null) throw new Error('expected the github group');
    expect(
      github.querySelector('.weft-tool-picker__legend')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'github 1 of 2',
    );
    expect(standingIn(github, 'github__create_issue')).toBe('asks-first');
    expect(standingIn(github, 'github__list_repos')).toBeNull();
  });

  test('keeps selection in the picker draft until Done, and Cancel leaves the editor unchanged', async () => {
    const { view } = mountEditor();
    await openPicker(view);
    await fireEvent.click(view.getByRole('checkbox', { name: boxName('lookup-order') }));
    expect(
      (view.getByRole('checkbox', { name: boxName('lookup-order') }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(chosenNames()).toEqual([]);
    const picker = view.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title });
    const cancel = Array.from(picker.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === copy.cancelAction,
    );
    if (cancel === undefined) throw new Error('expected the picker Cancel button');
    await fireEvent.click(cancel);
    expect(chosenNames()).toEqual([]);

    await openPicker(view);
    await fireEvent.click(view.getByRole('checkbox', { name: boxName('lookup-order') }));
    const reopenedPicker = view.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title });
    await fireEvent.pointerDown(reopenedPicker);
    await fireEvent.click(reopenedPicker);
    expect(chosenNames()).toEqual([]);

    await openPicker(view);
    await fireEvent.click(view.getByRole('checkbox', { name: boxName('petstore__get_pet') }));
    await fireEvent.click(view.getByRole('button', { name: copy.toolPicker.done }));
    expect(chosenNames()).toEqual(['petstore__get_pet']);
    expect(view.getByRole('group', { name: /^Tools/ }).textContent).toContain(
      copy.newAgent.toolCount(1, 6),
    );
  });

  test('lists real skills as read-only rows, searchable with tools', async () => {
    const { view } = mountEditor();
    const search = await openPicker(view);
    expect(search.getAttribute('placeholder')).toBe(AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel);
    await waitFor(() => expect(document.querySelectorAll('[data-skill]').length).toBe(2));
    const skills = document.querySelector<HTMLElement>('[data-group="skills"]');
    for (const skill of SKILLS) {
      const row = skills?.querySelector<HTMLElement>(
        `[data-skill="${skill.source.id}/${skill.name}"]`,
      );
      expect(row?.textContent).toContain(
        skill.name === 'release-notes' ? 'Release notes' : 'Writing style',
      );
      expect(row?.querySelector('code')?.textContent).toBe(skill.name);
      expect(row?.textContent).toContain('Skill');
      expect(row?.textContent).toContain(skill.description);
      expect(row?.textContent).toContain(`— ${AGENT_PAGE_COPY.access.skillAsks}`);
    }
    expect(skills?.querySelector('input')).toBeNull();

    await fireEvent.input(search, { target: { value: 'writing style' } });
    expect(document.querySelectorAll('[data-skill]').length).toBe(1);
    expect(document.querySelector('[data-skill="workspace/writing-style"]')).not.toBeNull();
  });

  test('keeps the picker searchable and its tools visible while the skill request is pending', async () => {
    const { view } = mountEditor(TOOLS, new Promise<never>(() => {}));
    await openPicker(view);
    expect(view.getAllByRole('checkbox')).toHaveLength(TOOLS.length);
    expect(
      view.getByRole('searchbox', { name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel }),
    ).not.toBeNull();
  });
});

describe('saving the tools', () => {
  test('creates a new agent with the tools picked, and no approvals of its own', async () => {
    const { view, stub } = mountEditor();
    await fireEvent.input(await view.findByRole('textbox', { name: /^Name/ }), {
      target: { value: 'Helper' },
    });
    await fireEvent.click(view.getByRole('button', { name: copy.addToolsAction }));
    await fireEvent.click(
      await view.findByRole('checkbox', { name: boxName('github__list_repos') }),
    );
    await fireEvent.click(view.getByRole('button', { name: copy.toolPicker.done }));
    await chooseModel(view.getByRole('combobox', { name: 'Model' }), 'Claude Sonnet 5');
    await fireEvent.click(view.getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));

    const definition = writtenDefinition(stub, 'bureau.agents.definitions.create');
    expect(definition['tools']).toEqual(['github__list_repos']);
    expect('approvals' in definition).toBe(false);
  });
});
