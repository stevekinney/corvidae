/** The release in `codex --version`'s output (`codex-cli <version>`), or `undefined` for anything else. */
export function parseCodexVersionOutput(output: string): string | undefined {
  return /^codex-cli\s+(\d+\.\d+\.\d+[\w.+-]*)\s*$/u.exec(output)?.[1];
}
