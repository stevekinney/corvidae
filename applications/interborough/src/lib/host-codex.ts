import { z } from 'zod';

const schema = z.object({
  available: z.boolean(),
  /** Why this kind of host never runs Codex. Absent when Codex is unavailable for another cause. */
  reason: z.string().optional(),
  release: z.string(),
  installedVersion: z.string().optional(),
  billing: z.enum(['plan-token', 'api-key']).optional(),
  installing: z.boolean().optional(),
  email: z.string().optional(),
  hasApiKey: z.boolean().optional(),
  planNeedsAttention: z.boolean().optional(),
});

/** Validated Codex installation and credential status. */
export type CodexSetup = z.infer<typeof schema>;

/** Select the badge for an unavailable or incomplete installation. */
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

/** Read Codex setup status from the host. */
export async function getCodexSetup(signal?: AbortSignal): Promise<CodexSetup> {
  return read('/host/codex', signal === undefined ? undefined : { signal });
}

/** Ask the host to install its pinned Codex release. */
export async function installCodex(): Promise<CodexSetup> {
  return read('/host/codex/install', { method: 'POST' });
}

const modelsSchema = z.object({
  enabled: z.boolean(),
  billing: z.enum(['plan-token', 'api-key']).optional(),
  models: z.array(z.object({ id: z.string(), displayName: z.string() })),
});

/** Validated model choices and billing mode reported by the host. */
export type CodexModelChoices = z.infer<typeof modelsSchema>;

/** Read available Codex model choices from the host. */
export async function getCodexModelChoices(signal?: AbortSignal): Promise<CodexModelChoices> {
  const response = await fetch('/host/codex/models', signal === undefined ? undefined : { signal });
  if (!response.ok) throw new Error('Codex models could not be read.');
  return modelsSchema.parse(await response.json());
}
