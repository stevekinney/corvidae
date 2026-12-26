/**
 * Text a person approves, with nothing that hides or reorders it: control, format and other
 * unprintable characters are written out as their code points. Line breaks and tabs stay.
 *
 * @module visible-text
 */

const hidden = /(?![\n\t])[\p{C}\p{Zl}\p{Zp}]/gu;

export function visible(text: string): string {
  return text.replace(
    hidden,
    (character) => `⟨U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );
}
