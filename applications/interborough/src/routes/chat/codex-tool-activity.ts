import type { ToolResult } from '@lostgradient/chat';
import { z } from 'zod';

const toolArguments = z.object({
  command: z.string().optional(),
  paths: z.array(z.string()).optional(),
});

export function codexToolArguments(input: unknown) {
  return toolArguments.safeParse(input).data;
}

const commandResult = z.object({
  output: z.string(),
  exitCode: z.number().nullable(),
  durationMs: z.number().nullable(),
});

const fileResult = z.object({
  changes: z.array(z.object({ path: z.string(), diff: z.string() })),
});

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
