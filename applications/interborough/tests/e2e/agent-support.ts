/**
 * What the agent specs share: calls to the Bureau's management plane through Playwright's request
 * context, the agent directory the host reports, and cleanup. An agent is a Markdown file in the
 * host's temporary home, so a spec that creates one removes it, and a later spec's list or count
 * never sees it.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
import { AGENT_EDITOR_TOOL_PICKER_COPY } from '~/src/routes/agent-editor/agent-editor-tool-picker-copy.ts';

/** What a spec writes through the management plane to create an agent, unless it says otherwise. */
export const BASE_DEFINITION = {
  name: 'End-to-end agent',
  description: 'Made by a specification',
  model: 'anthropic/sonnet',
  tools: ['demo:lookup-order'],
  card: [{ id: 'cite', name: 'Cite', description: 'Cites the sources', tags: ['research'] }],
  instructions: 'You are an end-to-end agent.',
} as const;

type JsonRpcAnswer = {
  result?: unknown;
  error?: { message: string; data?: { weftCode?: string } };
};

/** One call to the Bureau's management plane. A fault answers as `{ fault }`, a result as `{ result }`. */
export async function bureau(
  request: APIRequestContext,
  method: string,
  params: Record<string, unknown>,
): Promise<{ result?: unknown; fault?: { code: string; message: string } }> {
  const response = await request.post('/bureau/jsonrpc', {
    data: { jsonrpc: '2.0', id: method, method, params },
  });
  const body = (await response.json()) as JsonRpcAnswer;
  if (body.error !== undefined) {
    return { fault: { code: body.error.data?.weftCode ?? 'unknown', message: body.error.message } };
  }
  return { result: body.result };
}

export type AgentDetailResult = {
  id: string;
  source: 'code' | 'file';
  state: 'ready' | 'invalid';
  a2a: boolean;
  hash: string | null;
  problem: { code: string; message: string } | null;
  definition: {
    name: string;
    description?: string | null;
    references?: string[] | null;
    model: string;
    effort: string | null;
    tools: string[];
    card: unknown[];
    skills: string[] | null;
    children: string[] | null;
    a2a: boolean;
    instructions: string;
  } | null;
};

export async function readAgent(
  request: APIRequestContext,
  id: string,
): Promise<AgentDetailResult> {
  const answer = await bureau(request, 'bureau.agents.definitions.get', { id });
  expect(answer.fault, `reading ${id}`).toBeUndefined();
  return answer.result as AgentDetailResult;
}

/** Creates an agent file through the management plane, and answers its identifier and hash. */
export async function createAgentFile(
  request: APIRequestContext,
  id: string,
  definition: Record<string, unknown> = {},
): Promise<{ id: string; hash: string }> {
  const answer = await bureau(request, 'bureau.agents.definitions.create', {
    id,
    definition: { ...BASE_DEFINITION, ...definition },
  });
  expect(answer.fault, `creating ${id}`).toBeUndefined();
  return answer.result as { id: string; hash: string };
}

export type CatalogTool = {
  name: string;
  description: string;
  shortDescription: string | null;
  source: 'host' | 'bureau';
  defaultApproval: 'allow' | 'ask';
};

/**
 * The new-agent form's model field. While the catalog is read, `/agents/new` draws a loading
 * control with the same name outside the form (row 42u). It takes a press and ignores it, so a
 * locator by name alone can press that one and then wait for a list that never opens. Scoped to the
 * form, an action waits for the real field.
 */
export function newAgentModelField(page: Page): Locator {
  return page
    .getByRole('form', { name: AGENT_EDITOR_COPY.formLabel })
    .getByRole('combobox', { name: AGENT_EDITOR_COPY.modelLabel, exact: true });
}

/** Opens the editor's Add tools picker, which every tool the catalog lists is chosen from. */
export async function openToolPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: AGENT_EDITOR_COPY.addToolsAction }).click();
  await expect(
    page.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title }),
  ).toBeVisible();
}

/** Closes the picker with Done. */
export async function closeToolPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: AGENT_EDITOR_COPY.toolPicker.done }).click();
  await expect(
    page.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title }),
  ).toBeHidden();
}

/**
 * The checkbox of the named tool in the open picker. A person searches for the tool, which opens
 * every group that matches, and the checkbox is named by the tool's heading, not its identifier.
 */
export async function pickerToolCheckbox(page: Page, name: string): Promise<Locator> {
  const picker = page.getByRole('dialog', { name: AGENT_EDITOR_TOOL_PICKER_COPY.title });
  await picker
    .getByRole('searchbox', { name: AGENT_EDITOR_TOOL_PICKER_COPY.searchLabel })
    .fill(name);
  // The row is found by its identifier; a browser spec never imports the page's own naming code,
  // which would pull the app's components into the test process.
  return picker.locator(`[data-tool="${name}"]`).getByRole('checkbox');
}

/** Opens every collapsed group in the picker, as a person does to see all the tools at once. */
export async function openEveryPickerGroup(picker: Locator): Promise<void> {
  const closed = picker.locator('details:not([open]) > .weft-tool-picker__group-trigger');
  await expect(async () => {
    while ((await closed.count()) > 0) await closed.first().click();
  }).toPass();
}

/** Gives the agent in the editor the named tools, through the picker, and closes it. */
export async function addTools(page: Page, names: readonly string[]): Promise<void> {
  await openToolPicker(page);
  for (const name of names) {
    const checkbox = await pickerToolCheckbox(page, name);
    await checkbox.check();
  }
  await closeToolPicker(page);
}

/** A catalog row as the Bureau lists it: a provider with no key saved keeps its rows, `unavailable` (COR-2143). */
export type CatalogRow = {
  provider: string;
  model: string;
  availability: 'available' | 'unavailable' | 'unknown';
};

/**
 * The models and tools `bureau.agents.catalog` lists, which is all the editor may offer. A row in it
 * is not a model that can be called: the rows of a provider with no key saved are listed
 * `unavailable`, so a spec that means the callable models filters on `availability`.
 */
export async function readCatalog(
  request: APIRequestContext,
): Promise<{ models: CatalogRow[]; tools: CatalogTool[] }> {
  const answer = await bureau(request, 'bureau.agents.catalog', {});
  expect(answer.fault, 'reading the catalog').toBeUndefined();
  return answer.result as { models: CatalogRow[]; tools: CatalogTool[] };
}

/** What `/host/paths` says about where the host keeps its configuration and its providers' keys. */
export type ProviderPaths = {
  configurationFile: string;
  providers: { name: string; secretFile: string }[];
};

export async function readProviderPaths(request: APIRequestContext): Promise<ProviderPaths> {
  const response = await request.get('/host/paths');
  expect(response.ok()).toBe(true);
  return (await response.json()) as ProviderPaths;
}

/** The directory the host keeps agent files in, which is inside the temporary home. */
export async function agentDirectory(request: APIRequestContext): Promise<string> {
  const response = await request.get('/host/paths');
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { agentDirectory: string }).agentDirectory;
}

export async function agentFilePath(request: APIRequestContext, id: string): Promise<string> {
  return join(await agentDirectory(request), `${id}.md`);
}

/** The wire fault code reading an agent answers with, or `undefined` when it reads. */
export async function faultCodeOf(
  request: APIRequestContext,
  id: string,
): Promise<string | undefined> {
  const answer = await bureau(request, 'bureau.agents.definitions.get', { id });
  return answer.fault?.code;
}

/**
 * Writes an agent file the way a person editing by hand should (`packages/bureau/documentation/agent-files.md`,
 * "Watching"): to a dotfile beside it, renamed into place, so no scan of the directory reads the
 * file empty or half written and lists it as gone or broken.
 */
export async function writeAgentFileAtomically(path: string, text: string): Promise<void> {
  const temporary = join(dirname(path), `.${crypto.randomUUID()}.tmp`);
  await writeFile(temporary, text);
  await rename(temporary, path);
}

/** The state the Bureau's list of agents gives `id` (`ready` or `invalid`), or `undefined` when it lists none. */
export async function listedStateOf(
  request: APIRequestContext,
  id: string,
): Promise<'ready' | 'invalid' | undefined> {
  const answer = await bureau(request, 'bureau.agents.definitions.list', {});
  const agents = (answer.result as { agents: { id: string; state: 'ready' | 'invalid' }[] }).agents;
  return agents.find((agent) => agent.id === id)?.state;
}

/** Deletes an agent if it still exists. A spec that already removed or broke the file is fine. */
export async function removeAgent(request: APIRequestContext, id: string): Promise<void> {
  const read = await bureau(request, 'bureau.agents.definitions.get', { id });
  const detail = read.result as AgentDetailResult | undefined;
  if (detail?.source !== 'file' || detail.hash === null) return;
  await bureau(request, 'bureau.agents.definitions.delete', { id, expectedHash: detail.hash });
}
