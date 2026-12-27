/**
 * One line of a numbered view of a file. The bar touches the code on purpose: with spaces between the number and the
 * line, models took the gap for indentation and sent every copied line back two spaces too deep.
 */
export const numbered = (n: number, line: string, width = 5): string => `${String(n).padStart(width)}|${line}`;
