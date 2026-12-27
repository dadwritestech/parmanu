/**
 * The notes the harness leaves where it shortened old history ("[... 395 characters elided by the harness ...]").
 * A model sometimes copies one into a new call as if it were code. A real number is required, so source that builds
 * such a note stays editable.
 */
const NOTE = /\[\.\.\. \d+ characters (?:elided|cut|of [^\n\]]*\bcut)\b/;

export const copiedNote = (s: string): boolean => NOTE.test(s);

export const COPIED_NOTE =
  'nothing was changed or run: your text contains "[... N characters elided ...]", a note the harness puts in your history where it shortened old text. It is not part of any file. Read the file again if you need the original, then send your text in full.';
