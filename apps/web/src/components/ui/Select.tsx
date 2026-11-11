import { forwardRef, type SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** The grey drop-down used for "From". */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <select
        ref={ref}
        className={cn(
          'h-[39px] max-w-full rounded-lg bg-field-neutral px-3 text-base text-ink outline-none',
          'focus-visible:ring-2 focus-visible:ring-primary/40',
          className,
        )}
        {...props}
      >
        {children}
      </select>
    );
  },
);
