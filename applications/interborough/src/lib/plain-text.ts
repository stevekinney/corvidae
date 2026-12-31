/**
 * Words another program sent. A control, a mark of text direction, half a character or a line
 * separator changes how the words around it read, so the host refuses them from a paired Worker and
 * the page marks them in what a refused program sent.
 */
const UNPRINTED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** `words` with a mark in place of each character that isn't plain text. */
export const markUnprinted = (words: string): string => words.replaceAll(UNPRINTED, '\uFFFD');

/** Every character a name can hold unseen: those above, any blank but a space, and any that is ignored. */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu;

/**
 * A file's `name` with each character that hides, or changes how the words around it read, written
 * out as its code point: `⟨U+202E⟩`. For a name in a question a person decides by.
 */
export const spellUnseen = (name: string): string =>
  name.replaceAll(
    UNSEEN,
    (character) => `⟨U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );

/** Whether every character of `words` is plain text. */
export const isPlainText = (words: string): boolean => words.search(UNPRINTED) === -1;
