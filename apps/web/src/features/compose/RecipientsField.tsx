import { normaliseRecipients } from '@reachinbox/shared';
import { Upload, X } from 'lucide-react';
import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { cn } from '../../lib/cn';
import { formatCount } from '../../lib/format';
import { leadsKindOf, parseLeads, type ParsedLeads } from '../../lib/parseLeads';

/** Spec section 16.4: .csv and .txt up to 5 MB. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const COLLAPSED_CHIPS = 3;
/** A list can hold thousands of addresses. Never draw more than this many chips. */
const MAX_DRAWN_CHIPS = 200;

export interface RecipientStats {
  duplicates: number;
  invalid: number;
}

interface RecipientsFieldProps {
  recipients: string[];
  stats: RecipientStats;
  maxRecipients: number;
  disabled?: boolean;
  onChange: (recipients: string[], stats: RecipientStats) => void;
}

/**
 * The "To" row: type or paste addresses, or upload a CSV/TXT list. Addresses become chips (the
 * first few, then "+N"). A line underneath says how many were found, and how many repeats and
 * invalid entries were left out.
 */
export function RecipientsField({
  recipients,
  stats,
  maxRecipients,
  disabled,
  onChange,
}: RecipientsFieldProps) {
  const [draft, setDraft] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  /** Merges newly found addresses into the list, counting repeats against what is already there. */
  function add(found: ParsedLeads) {
    const merged = normaliseRecipients([...recipients, ...found.valid]);
    onChange(merged.valid, {
      duplicates: stats.duplicates + found.duplicates + merged.duplicates,
      invalid: stats.invalid + found.invalid,
    });
  }

  /** Turns the text typed so far into chips. Returns whether anything was recognised. */
  function commitDraft(text: string): boolean {
    const found = parseLeads(text, 'txt');
    if (found.valid.length === 0 && found.invalid === 0) return false;
    add(found);
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const separator = ['Enter', ',', ';', ' '].includes(event.key);
    if (separator && draft.trim() && commitDraft(draft)) {
      event.preventDefault();
      setDraft('');
      return;
    }
    // Text that is not an address ("John", a half-typed word) stays in the box and the key types normally.
    if (event.key === 'Tab' && draft.trim() && commitDraft(draft)) setDraft('');
    if (event.key === 'Enter') {
      event.preventDefault(); // Enter never submits the form from this field
    } else if (event.key === 'Backspace' && !draft && recipients.length > 0) {
      onChange(recipients.slice(0, -1), stats);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData('text');
    // A pasted list (several lines or several addresses) becomes chips straight away.
    if (/[\s,;]/.test(text.trim())) {
      event.preventDefault();
      commitDraft(`${draft} ${text}`);
      setDraft('');
    }
  }

  async function readFile(file: File) {
    const name = file.name.toLowerCase();
    if (!name.endsWith('.csv') && !name.endsWith('.txt')) {
      toast.error('Upload a .csv or .txt file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error('That file is larger than 5 MB.');
      return;
    }
    const found = parseLeads(await file.text(), leadsKindOf(file.name));
    if (found.valid.length === 0) {
      toast.error(`No email addresses found in ${file.name}.`);
      return;
    }
    add(found);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !disabled) void readFile(file);
  }

  const shown = expanded
    ? recipients.slice(0, MAX_DRAWN_CHIPS)
    : recipients.slice(0, COLLAPSED_CHIPS);
  const hidden = recipients.length - shown.length;
  const tooMany = recipients.length > maxRecipients;
  const detected = recipients.length;

  return (
    <div>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          'flex min-h-[46px] items-center gap-3 border-b border-line',
          dragging && 'bg-primary-tint/50',
        )}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 py-2">
          {shown.map((email) => (
            <span
              key={email}
              className="group inline-flex h-6 items-center gap-1 rounded-full border border-primary bg-primary-tint pr-1.5 pl-2.5 text-[13px] text-ink"
            >
              {email}
              <button
                type="button"
                aria-label={`Remove ${email}`}
                disabled={disabled}
                onClick={() =>
                  onChange(
                    recipients.filter((r) => r !== email),
                    stats,
                  )
                }
                className="rounded-full p-0.5 text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-ink"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
          {hidden > 0 && !expanded && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label={`Show ${formatCount(hidden)} more recipients`}
              className="inline-flex h-6 items-center rounded-full border border-primary bg-primary-tint px-2.5 text-[13px] text-ink"
            >
              +{formatCount(hidden)}
            </button>
          )}
          {expanded && recipients.length > COLLAPSED_CHIPS && (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="text-xs text-muted underline-offset-2 hover:underline"
            >
              Show fewer
            </button>
          )}
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => {
              if (draft.trim() && commitDraft(draft)) setDraft('');
            }}
            disabled={disabled}
            aria-label="To"
            placeholder={recipients.length === 0 ? 'recipient@example.com' : ''}
            className="h-6 min-w-[60px] flex-1 bg-transparent text-base text-ink outline-none placeholder:text-placeholder"
          />
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => fileInput.current?.click()}
          className="inline-flex shrink-0 items-center gap-1.5 text-base text-primary hover:text-primary-dark disabled:opacity-50"
        >
          <Upload className="size-4" aria-hidden />
          Upload List
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          aria-label="Upload a list of email addresses"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = ''; // so the same file can be chosen again
            if (file) void readFile(file);
          }}
        />
      </div>

      {(detected > 0 || stats.duplicates > 0 || stats.invalid > 0) && (
        <p
          role="status"
          className={cn('mt-1.5 text-xs', tooMany ? 'text-fail-text' : 'text-muted')}
        >
          {formatCount(detected)} email {detected === 1 ? 'address' : 'addresses'} detected
          {stats.duplicates > 0 &&
            ` · ${formatCount(stats.duplicates)} duplicate${stats.duplicates === 1 ? '' : 's'} removed`}
          {stats.invalid > 0 && ` · ${formatCount(stats.invalid)} invalid ignored`}
          {tooMany && ` · at most ${formatCount(maxRecipients)} are allowed`}
          {detected > 0 && (
            <>
              {' · '}
              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  onChange([], { duplicates: 0, invalid: 0 });
                }}
                className="text-primary underline-offset-2 hover:underline"
              >
                Clear
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
