import { ChevronDown } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/cn';

const CloseContext = createContext<() => void>(() => {});

interface DropdownProps {
  /** What the trigger button shows (an icon and some text). */
  label: ReactNode;
  /** Accessible name for the trigger, when the label alone is not enough. */
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}

/** A small menu button. Closes on outside click, on Escape, and after an item is chosen. */
export function Dropdown({ label, ariaLabel, className, children }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={ariaLabel}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3',
          'text-sm font-medium text-slate-800 hover:bg-slate-50',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600',
          className,
        )}
      >
        {label}
        <ChevronDown className="size-4 text-slate-400" aria-hidden />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          className="absolute right-0 z-20 mt-2 min-w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
        >
          <CloseContext.Provider value={() => setOpen(false)}>{children}</CloseContext.Provider>
        </div>
      )}
    </div>
  );
}

export function DropdownItem({
  className,
  onClick,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  const close = useContext(CloseContext);
  return (
    <button
      type="button"
      role="menuitem"
      onClick={(event) => {
        close();
        onClick?.(event);
      }}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700',
        'hover:bg-slate-100 disabled:opacity-60',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
