import { z } from 'zod';

const schema = z.object({
  available: z.boolean(),
  release: z.string(),
  installedVersion: z.string().optional(),
  billing: z.enum(['plan-token', 'api-key']).optional(),
  installing: z.boolean().optional(),
  email: z.string().optional(),
  hasApiKey: z.boolean().optional(),
  planNeedsAttention: z.boolean().optional(),
});

export type CodexSetup = z.infer<typeof schema>;

export function codexSetupBadge(setup: CodexSetup | undefined): string | undefined {
  if (setup?.available === false) return 'Unavailable';
  if (
    setup !== undefined &&
    (setup.installedVersion !== setup.release || setup.billing === undefined)
  ) {
    return 'Needs setup';
  }
  return undefined;
}

async function read(path: string, init?: RequestInit): Promise<CodexSetup> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('The host could not complete Codex setup.');
  return schema.parse(await response.json());
}

export async function getCodexSetup(signal?: AbortSignal): Promise<CodexSetup> {
  return read('/host/codex', signal === undefined ? undefined : { signal });
}

export async function installCodex(): Promise<CodexSetup> {
  return read('/host/codex/install', { method: 'POST' });
}
