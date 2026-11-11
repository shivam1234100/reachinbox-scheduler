import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';
import { Spinner } from './Spinner';

type Variant = 'primary' | 'outline' | 'secondary' | 'ghost';
type Size = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 font-medium transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ' +
  'disabled:pointer-events-none disabled:opacity-50';

const variants: Record<Variant, string> = {
  // The Login button: solid green.
  primary: 'rounded-xl bg-primary text-white hover:bg-primary-dark',
  // Compose, Send, Done: a green outline pill.
  outline: 'rounded-full border border-primary bg-white text-primary hover:bg-primary-tint',
  secondary: 'rounded-lg border border-line bg-white text-ink hover:bg-field',
  ghost: 'rounded-lg text-muted hover:bg-field hover:text-ink',
};

const sizes: Record<Size, string> = {
  sm: 'h-8 px-3 text-sm',
  md: 'h-[34px] px-4 text-sm',
  lg: 'h-12 px-5 text-base',
};

interface StyleOptions {
  variant?: Variant;
  size?: Size;
  className?: string;
}

/** Class names for anything that should look like a button, such as a link that navigates. */
export function buttonStyles({ variant = 'primary', size = 'md', className }: StyleOptions = {}) {
  return cn(base, variants[variant], sizes[size], className);
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, StyleOptions {
  loading?: boolean;
}

export function Button({
  variant,
  size,
  loading = false,
  disabled,
  className,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={buttonStyles({ variant, size, className })}
      {...props}
    >
      {loading && <Spinner className="size-4" label="Working" />}
      {children}
    </button>
  );
}
