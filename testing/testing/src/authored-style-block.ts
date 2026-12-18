import { parse } from 'svelte/compiler';

/** Returns whether Svelte source contains an authored style block. */
export function hasAuthoredStyleBlock(source: string): boolean {
  const ast = parse(source, { modern: true });
  return Boolean(ast.css);
}
