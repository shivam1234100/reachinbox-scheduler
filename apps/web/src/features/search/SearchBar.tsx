import { RefreshCw, Search, X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
}

/** The search pill and the refresh button above the list. */
export function SearchBar({ value, onChange, onRefresh, refreshing }: SearchBarProps) {
  return (
    <div className="flex items-center gap-4 pt-5 pb-[15px]">
      <div className="relative w-full max-w-[672px]">
        <Search
          className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-icon"
          aria-hidden
        />
        <input
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search"
          aria-label="Search emails"
          maxLength={200}
          className="h-[38px] w-full rounded-full bg-field pr-10 pl-10 text-sm text-ink outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-search-cancel-button]:hidden"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-1 text-icon hover:text-ink"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onRefresh}
        aria-label="Refresh"
        title="Refresh"
        className="rounded-full p-2 text-icon-light hover:bg-field hover:text-muted"
      >
        <RefreshCw className={cn('size-[18px]', refreshing && 'animate-spin')} aria-hidden />
      </button>
    </div>
  );
}
