/** Every balanced `color-mix(...)` call in a source, whitespace-collapsed, with its line. */
export function colorMixCalls(source: string): Array<{ call: string; line: number }> {
  const calls: Array<{ call: string; line: number }> = [];
  for (let start = source.indexOf('color-mix('); start !== -1;) {
    let depth = 0;
    let end = start + 'color-mix'.length;
    for (; end < source.length; end += 1) {
      if (source[end] === '(') depth += 1;
      else if (source[end] === ')' && --depth === 0) break;
    }
    calls.push({
      call: source.slice(start, end + 1).replace(/\s+/g, ' '),
      line: source.slice(0, start).split('\n').length,
    });
    start = source.indexOf('color-mix(', end);
  }
  return calls;
}
