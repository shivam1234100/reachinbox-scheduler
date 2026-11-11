import { Calendar } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { formatSendLater } from '../../lib/format';
import { fromLocalInputValue, sendLaterPresets, toLocalInputValue } from '../../lib/sendLater';

interface SendLaterPopoverProps {
  /** The time already chosen, if any. */
  value: Date | null;
  onDone: (date: Date | null) => void;
  onClose: () => void;
}

/** The "Send Later" popover from the design: a date-time field and quick presets. */
export function SendLaterPopover({ value, onDone, onClose }: SendLaterPopoverProps) {
  const root = useRef<HTMLDivElement>(null);
  const [now] = useState(() => new Date());
  const [draft, setDraft] = useState<Date | null>(value);
  const presets = sendLaterPresets(now);
  // Compared with the moment the popover opened, so this stays a pure calculation.
  const inPast = draft !== null && draft.getTime() <= now.getTime();

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Send Later"
      className="absolute top-full right-0 z-30 mt-2 w-[321px] rounded-xl border border-line-popover bg-white p-4 shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
    >
      <h2 className="text-base font-medium text-ink">Send Later</h2>

      <label className="relative mt-5 flex items-center justify-between gap-2 border-b border-line pb-1.5 text-sm text-faint">
        <span className="sr-only">Pick date and time</span>
        <input
          type="datetime-local"
          aria-label="Pick date and time"
          value={draft ? toLocalInputValue(draft) : ''}
          min={toLocalInputValue(now)}
          onChange={(event) => setDraft(fromLocalInputValue(event.target.value))}
          className="w-full bg-transparent text-sm text-ink outline-none [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-0 [&::-webkit-calendar-picker-indicator]:size-5 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0"
        />
        <Calendar className="pointer-events-none size-4 shrink-0 text-icon" aria-hidden />
      </label>
      {inPast && <p className="mt-1.5 text-xs text-fail-text">Pick a time in the future.</p>}

      <ul className="mt-3 flex flex-col">
        {presets.map((preset) => {
          const selected = draft?.getTime() === preset.date.getTime();
          return (
            <li key={preset.label}>
              <button
                type="button"
                onClick={() => setDraft(preset.date)}
                title={formatSendLater(preset.date, now)}
                className={cn(
                  '-mx-2 flex w-[calc(100%+16px)] rounded-md px-2 py-[9px] text-left text-sm text-ink hover:bg-field',
                  selected && 'bg-primary-tint font-medium',
                )}
              >
                {preset.label}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-8 flex items-center justify-end gap-3">
        {value && (
          <button
            type="button"
            onClick={() => onDone(null)}
            className="mr-auto text-xs text-muted underline-offset-2 hover:underline"
          >
            Send now instead
          </button>
        )}
        <button type="button" onClick={onClose} className="px-3 py-2 text-sm font-medium text-ink">
          Cancel
        </button>
        <Button
          variant="outline"
          disabled={!draft || inPast}
          onClick={() => draft && onDone(draft)}
        >
          Done
        </Button>
      </div>
    </div>
  );
}
