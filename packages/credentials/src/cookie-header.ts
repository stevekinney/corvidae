/** Text without the spaces and tabs around it. */
function withoutSpaces(text: string): string {
  const isSpace = (index: number) => text[index] === ' ' || text[index] === '\t';
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(start)) start += 1;
  while (end > start && isSpace(end - 1)) end -= 1;
  return text.slice(start, end);
}

/**
 * The value a `Cookie` header holds under a name, or `null` if none or several. Only a space or a
 * tab around a cookie is ignored; every other character belongs to its name or its value.
 */
export function readCookie(header: string | null, name: string): string | null {
  const matches = (header ?? '')
    .split(';')
    .map(withoutSpaces)
    .filter((cookie) => cookie.startsWith(`${name}=`));
  return matches.length === 1 ? matches[0]!.slice(name.length + 1) : null;
}
