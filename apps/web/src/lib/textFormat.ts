/**
 * Plain-text formatting for the compose editor's toolbar. Emails are sent as plain text, so a
 * "list" or a "quote" is a prefix on each line, the way it would be typed by hand.
 *
 * Each function takes the whole text and the selection, and returns the range to replace with the
 * new text, so the editor can apply it in a way that keeps the browser's undo history.
 */

export interface TextEdit {
  /** Start and end (exclusive) of the text to replace: always whole lines. */
  start: number;
  end: number;
  replacement: string;
}

/** The whole lines that the selection touches. */
function lineRange(text: string, selStart: number, selEnd: number): { start: number; end: number } {
  const start = text.lastIndexOf('\n', Math.max(0, selStart) - 1) + 1;
  // A selection that ends right after a line break should not drag in the next line.
  const probe = selEnd > selStart && text[selEnd - 1] === '\n' ? selEnd - 1 : selEnd;
  const next = text.indexOf('\n', probe);
  return { start, end: next === -1 ? text.length : next };
}

export type LinePrefix = 'bullet' | 'numbered' | 'quote';

const BULLET = /^- /;
const NUMBERED = /^\d+\. /;
const QUOTE = /^> /;

const MATCHERS: Record<LinePrefix, RegExp> = { bullet: BULLET, numbered: NUMBERED, quote: QUOTE };

/**
 * Adds a bullet, number or quote marker to each selected line, or removes it when every
 * non-empty selected line already has it. Empty lines are left alone.
 */
export function togglePrefix(
  text: string,
  selStart: number,
  selEnd: number,
  kind: LinePrefix,
): TextEdit {
  const { start, end } = lineRange(text, selStart, selEnd);
  const lines = text.slice(start, end).split('\n');
  const marked = lines.filter((line) => line.trim().length > 0);
  const allMarked = marked.length > 0 && marked.every((line) => MATCHERS[kind].test(line));

  let number = 0;
  const replacement = lines
    .map((line) => {
      if (line.trim().length === 0) return line;
      // Swap one marker for another instead of stacking them ("- 1. item").
      const bare = line.replace(BULLET, '').replace(NUMBERED, '').replace(QUOTE, '');
      if (allMarked) return bare;
      number += 1;
      if (kind === 'bullet') return `- ${bare}`;
      if (kind === 'numbered') return `${number}. ${bare}`;
      return `> ${bare}`;
    })
    .join('\n');
  return { start, end, replacement };
}

const INDENT = '  ';

/** Indents each selected line by two spaces. */
export function indent(text: string, selStart: number, selEnd: number): TextEdit {
  const { start, end } = lineRange(text, selStart, selEnd);
  const replacement = text
    .slice(start, end)
    .split('\n')
    .map((line) => (line.length > 0 ? INDENT + line : line))
    .join('\n');
  return { start, end, replacement };
}

/** Removes up to two spaces (or one tab) from the start of each selected line. */
export function outdent(text: string, selStart: number, selEnd: number): TextEdit {
  const { start, end } = lineRange(text, selStart, selEnd);
  const replacement = text
    .slice(start, end)
    .split('\n')
    .map((line) => line.replace(/^(?: {1,2}|\t)/, ''))
    .join('\n');
  return { start, end, replacement };
}
