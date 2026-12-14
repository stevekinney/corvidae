/** Everything an error shows: its message, stack, own fields, and the same for each cause. */
export function everythingShown(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 10 && current !== undefined; depth += 1) {
    if (current instanceof Error) {
      // Own fields at every depth: an array replacer in `JSON.stringify` would drop nested keys.
      const fields: Record<string, unknown> = {};
      for (const name of Object.getOwnPropertyNames(current)) {
        fields[name] = (current as unknown as Record<string, unknown>)[name];
      }
      parts.push(current.message, current.stack ?? '', JSON.stringify(fields));
      current = current.cause;
    } else {
      parts.push(JSON.stringify(current) ?? '');
      current = undefined;
    }
  }
  return parts.join('\n');
}

/** True when any run of `length` characters of `secret` appears in `text`: a cut-off token still leaks. */
export function leaksPartOf(text: string, secret: string, length = 8): boolean {
  for (let start = 0; start + length <= secret.length; start += 1) {
    if (text.includes(secret.slice(start, start + length))) return true;
  }
  return false;
}
