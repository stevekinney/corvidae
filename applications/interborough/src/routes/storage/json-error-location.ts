/**
 * The offending token and its line from a JSON parser's complaint, in whichever form the engine
 * words it: V8 gives "Unexpected token } in JSON at position 42" (or quotes the token and omits the
 * position in newer versions), Firefox "at line 4 column 3", and others name neither.
 */
export function jsonErrorLocation(
  message: string,
  text: string,
): { token: string | undefined; line: number | undefined } {
  const token = /Unexpected token '?([^\s'"]+)'?/.exec(message)?.[1];
  const named = /line (\d+)/.exec(message)?.[1];
  const position = /position (\d+)/.exec(message)?.[1];
  let line: number | undefined;
  if (named !== undefined) line = Number(named);
  else if (position !== undefined) {
    line = text.slice(0, Number(position)).split('\n').length;
  }
  return { token, line };
}
