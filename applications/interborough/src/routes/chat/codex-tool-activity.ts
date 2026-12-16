import type { ToolResult } from '@lostgradient/chat';
import { z } from 'zod';

import { keepMeridiemAttached } from '~/src/lib/format/clock.ts';

const toolArguments = z.object({
  command: z.string().optional(),
  paths: z.array(z.string()).optional(),
});

export function codexToolArguments(input: unknown) {
  return toolArguments.safeParse(input).data;
}

const approvalDecision = z
  .object({
    outcome: z.enum(['approve', 'deny']),
    surface: z.enum(['chat', 'reviews']),
    at: z.number(),
  })
  .optional();

const commandResult = z.object({
  approvalDecision,
  output: z.string(),
  exitCode: z.number().nullable(),
  durationMs: z.number().nullable(),
  status: z.enum(['inProgress', 'completed', 'failed', 'declined']).optional(),
});

const fileResult = z.object({
  approvalDecision,
  changes: z.array(z.object({ path: z.string(), diff: z.string() })),
});

export function codexCommandFailedToStart(
  command: z.infer<typeof commandResult> | undefined,
): boolean {
  return command?.status === 'failed' && command.exitCode === null;
}

/** Keep media in Chat's standard step renderer. Codex command and patch output is text. */
export function codexToolResult(name: string, result: ToolResult | undefined) {
  if (result === undefined || (result.parts?.length ?? 0) > 0) return undefined;
  return codexActivity(name, result.content);
}

export function codexActivity(name: string, content: unknown) {
  if (name !== 'codex:command' && name !== 'codex:file-change') return undefined;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch {
      return undefined;
    }
  }
  if (name === 'codex:command') {
    const parsed = commandResult.safeParse(content);
    return parsed.success ? { kind: 'command' as const, ...parsed.data } : undefined;
  }
  const parsed = fileResult.safeParse(content);
  return parsed.success ? { kind: 'files' as const, ...parsed.data } : undefined;
}

export function codexDecisionLine(
  decision: z.infer<typeof approvalDecision>,
  locale?: string,
): string | undefined {
  if (decision === undefined) return undefined;
  const outcome = decision.outcome === 'approve' ? 'Approved' : 'Denied';
  const place = decision.surface === 'reviews' ? ' in Reviews' : '';
  const time = keepMeridiemAttached(
    new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(decision.at),
  );
  return `${outcome} by you${place} ${time}`;
}
