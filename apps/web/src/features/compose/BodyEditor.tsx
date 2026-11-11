import {
  AlignCenter,
  AlignLeft,
  Bold,
  ChevronsUpDown,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Strikethrough,
  Type,
  Underline,
  Undo2,
} from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { indent, outdent, togglePrefix, type TextEdit } from '../../lib/textFormat';

const PLAIN_TEXT_NOTE = 'Not available: emails are sent as plain text';

interface ToolButtonProps {
  label: string;
  icon: ReactNode;
  onClick?: () => void;
  /** Formatting that plain text cannot hold: shown greyed out with an explanation. */
  unavailable?: boolean;
}

function ToolButton({ label, icon, onClick, unavailable }: ToolButtonProps) {
  return (
    // A disabled button shows no tooltip in some browsers, so the explanation sits on a wrapper.
    <span title={unavailable ? `${label}. ${PLAIN_TEXT_NOTE}` : label} className="inline-flex">
      <button
        type="button"
        aria-label={label}
        disabled={unavailable}
        // Keep the text selection: the click must not take focus away from the textarea.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        className={cn(
          'flex size-7 items-center justify-center rounded-md text-icon [&_svg]:size-[18px]',
          unavailable ? 'cursor-not-allowed opacity-45' : 'hover:bg-field hover:text-ink',
        )}
      >
        {icon}
      </button>
    </span>
  );
}

const Divider = () => <span aria-hidden className="mx-1.5 h-5 w-px bg-line" />;

interface BodyEditorProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/**
 * The body, as the design shows it: a grey editor with a toolbar. The email goes out as plain
 * text, so the toolbar only offers what plain text can hold (undo and redo, lists, quote and
 * indent). Bold, italic, alignment and the rest are shown, greyed out, with the reason.
 */
export function BodyEditor({ value, onChange, disabled }: BodyEditorProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  /** Replaces a range through the browser's own editing, so Undo still works afterwards. */
  function apply(edit: TextEdit) {
    const element = textarea.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(edit.start, edit.end);
    const done =
      typeof document.execCommand === 'function' &&
      document.execCommand('insertText', false, edit.replacement);
    if (!done) {
      onChange(value.slice(0, edit.start) + edit.replacement + value.slice(edit.end));
      requestAnimationFrame(() =>
        element.setSelectionRange(edit.start, edit.start + edit.replacement.length),
      );
    }
  }

  const selection = () => {
    const element = textarea.current;
    return { start: element?.selectionStart ?? 0, end: element?.selectionEnd ?? 0 };
  };

  const history = (command: 'undo' | 'redo') => {
    textarea.current?.focus();
    if (typeof document.execCommand === 'function') document.execCommand(command);
  };

  return (
    <div
      className="flex min-h-[475px] flex-col rounded-xl bg-editor px-4 pt-4 pb-4"
      onClick={(event) => {
        // Clicking anywhere on the grey area starts typing.
        if (event.target === event.currentTarget) textarea.current?.focus();
      }}
    >
      {/* The design puts the hint above the toolbar. It goes away once there is text. */}
      <label
        htmlFor={id}
        className={cn('mb-3.5 block cursor-text text-base text-placeholder', value && 'invisible')}
      >
        Type Your Reply…
      </label>

      <div
        role="toolbar"
        aria-label="Formatting"
        className="mb-3 flex h-10 items-center self-stretch rounded-full bg-white px-3"
      >
        <ToolButton label="Undo" icon={<Undo2 />} onClick={() => history('undo')} />
        <ToolButton label="Redo" icon={<Redo2 />} onClick={() => history('redo')} />
        <Divider />
        <ToolButton
          label="Text size"
          icon={
            <>
              <Type />
              <ChevronsUpDown className="!size-3" />
            </>
          }
          unavailable
        />
        <Divider />
        <ToolButton label="Bold" icon={<Bold />} unavailable />
        <ToolButton label="Italic" icon={<Italic />} unavailable />
        <ToolButton label="Underline" icon={<Underline />} unavailable />
        <Divider />
        <ToolButton label="Align" icon={<AlignCenter />} unavailable />
        <ToolButton label="Line spacing" icon={<ChevronsUpDown />} unavailable />
        <Divider />
        <ToolButton
          label="Numbered list"
          icon={<ListOrdered />}
          onClick={() => apply(togglePrefix(value, selection().start, selection().end, 'numbered'))}
        />
        <ToolButton
          label="Bulleted list"
          icon={<List />}
          onClick={() => apply(togglePrefix(value, selection().start, selection().end, 'bullet'))}
        />
        <ToolButton
          label="Indent"
          icon={<IndentIncrease />}
          onClick={() => apply(indent(value, selection().start, selection().end))}
        />
        <ToolButton
          label="Outdent"
          icon={<IndentDecrease />}
          onClick={() => apply(outdent(value, selection().start, selection().end))}
        />
        <ToolButton
          label="Quote"
          icon={<Quote />}
          onClick={() => apply(togglePrefix(value, selection().start, selection().end, 'quote'))}
        />
        <ToolButton label="Align left" icon={<AlignLeft />} unavailable />
        <Divider />
        <ToolButton label="Strikethrough" icon={<Strikethrough />} unavailable />
      </div>

      <textarea
        ref={textarea}
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-label="Body"
        maxLength={50_000}
        className="min-h-[340px] w-full flex-1 resize-none bg-transparent text-base text-ink-body outline-none"
      />
    </div>
  );
}
