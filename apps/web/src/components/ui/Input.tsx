import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

type Variant = 'line' | 'box';

const variants: Record<Variant, string> = {
  // An underlined single-line field: Subject.
  line: 'h-10 w-full border-b border-line bg-transparent text-base text-ink focus:border-primary',
  // A small outlined number box: "Delay between 2 emails" and "Hourly Limit".
  box: 'h-[39px] w-[70px] rounded-lg border border-line bg-white px-3 text-base text-ink focus:border-primary',
};

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  variant?: Variant;
  /** Marks the field as wrong (red outline) and tells screen readers. */
  invalid?: boolean;
}

/** The text field used on the compose form. Styling lives here, so the form has no class soup. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { variant = 'line', invalid = false, className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        'outline-none placeholder:text-placeholder',
        variants[variant],
        invalid && variant === 'box' && 'border-fail-text',
        className,
      )}
      {...props}
    />
  );
});
