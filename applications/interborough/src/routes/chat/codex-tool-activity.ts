import type { ToolResult } from '@lostgradient/chat';
import { z } from 'zod';

const commandResult = z.object({
  output: z.string(),
  exitCode: z.number().nullable(),
  durationMs: z.number().nullable(),
});

const fileResult = z.object({
  changes: z.array(z.object({ path: z.string(), diff: z.string() })),
});

export function codexActivity(name: string, result: ToolResult | undefined) {
  if (name !== 'codex:command' && name !== 'codex:file-change') return undefined;
  if (result === undefined) return undefined;
  let content: unknown = result.content;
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
