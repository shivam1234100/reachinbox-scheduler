import { describe, expect, it } from 'vitest';
import { indent, outdent, togglePrefix, type TextEdit } from './textFormat';

/** Applies an edit the way the editor does, so tests can read the resulting text. */
const apply = (text: string, edit: TextEdit) =>
  text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);

describe('togglePrefix', () => {
  it('bullets the line the cursor is on', () => {
    const text = 'one\ntwo\nthree';
    expect(apply(text, togglePrefix(text, 5, 5, 'bullet'))).toBe('one\n- two\nthree');
  });

  it('numbers every selected line in order', () => {
    const text = 'a\nb\nc\nd';
    expect(apply(text, togglePrefix(text, 2, 5, 'numbered'))).toBe('a\n1. b\n2. c\nd');
  });

  it('quotes a selection', () => {
    const text = 'hello\nworld';
    expect(apply(text, togglePrefix(text, 0, text.length, 'quote'))).toBe('> hello\n> world');
  });

  it('removes the marker when every line already has it (a toggle)', () => {
    const text = '- a\n- b';
    expect(apply(text, togglePrefix(text, 0, text.length, 'bullet'))).toBe('a\nb');
  });

  it('turns a bullet list into a numbered one instead of stacking markers', () => {
    const text = '- a\n- b';
    expect(apply(text, togglePrefix(text, 0, text.length, 'numbered'))).toBe('1. a\n2. b');
  });

  it('leaves blank lines alone and does not number them', () => {
    const text = 'a\n\nb';
    expect(apply(text, togglePrefix(text, 0, text.length, 'numbered'))).toBe('1. a\n\n2. b');
  });

  it('does not pull in the next line when the selection ends right after a line break', () => {
    const text = 'a\nb\nc';
    expect(apply(text, togglePrefix(text, 0, 2, 'bullet'))).toBe('- a\nb\nc');
  });

  it('works on an empty text and returns whole-line ranges', () => {
    const edit = togglePrefix('', 0, 0, 'bullet');
    expect(edit).toEqual({ start: 0, end: 0, replacement: '' });
    const text = 'abc\ndef';
    const second = togglePrefix(text, 6, 6, 'bullet');
    expect([second.start, second.end]).toEqual([4, 7]);
  });
});

describe('indent and outdent', () => {
  it('indents each selected line by two spaces, skipping empty ones', () => {
    const text = 'a\n\nb';
    expect(apply(text, indent(text, 0, text.length))).toBe('  a\n\n  b');
  });

  it('outdents by up to two spaces, or a tab, and leaves unindented lines alone', () => {
    const text = '    a\n  b\n c\n\td\ne';
    expect(apply(text, outdent(text, 0, text.length))).toBe('  a\nb\nc\nd\ne');
  });
});
