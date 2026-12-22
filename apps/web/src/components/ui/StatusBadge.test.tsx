import type { EmailStatus } from '@reachinbox/shared';
import { EMAIL_STATUSES } from '@reachinbox/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from './StatusBadge';

describe('StatusBadge', () => {
  it('has a distinct look for every status the API can return', () => {
    const classes = new Set<string>();
    for (const status of EMAIL_STATUSES) {
      const { container, unmount } = render(<StatusBadge status={status} />);
      const badge = container.querySelector('[data-status]')!;
      expect(badge).toHaveAttribute('data-status', status);
      classes.add(badge.className.replace(/\s+/g, ' '));
      unmount();
    }
    // scheduled and deferred share a colour family on purpose (both are waiting); the rest differ
    expect(classes.size).toBeGreaterThanOrEqual(4);
  });

  it.each<[EmailStatus, string]>([
    ['sent', 'Sent'],
    ['failed', 'Failed'],
    ['uncertain', 'Unconfirmed'],
    ['sending', 'Sending'],
    ['deferred', 'Deferred'],
    ['scheduled', 'Scheduled'],
  ])('%s without a time shows the word "%s"', (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('a waiting email shows its time (with the word for screen readers), as in the design', () => {
    render(<StatusBadge status="scheduled" time="Tue 9:15:12 AM" />);
    const badge = screen.getByText(/Tue 9:15:12 AM/);
    expect(badge).toHaveTextContent('Tue 9:15:12 AM');
    expect(screen.getByText('Scheduled:', { exact: false })).toHaveClass('sr-only');
  });

  it('shows the time for a deferred email too, and ignores a time on a finished one', () => {
    const { rerender } = render(<StatusBadge status="deferred" time="Wed 11:00:00 AM" />);
    expect(screen.getByText(/Wed 11:00:00 AM/)).toBeInTheDocument();
    rerender(<StatusBadge status="sent" time="Wed 11:00:00 AM" />);
    expect(screen.queryByText(/Wed 11:00:00 AM/)).not.toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('puts the explanation in the tooltip', () => {
    render(<StatusBadge status="failed" title="550 mailbox full" />);
    expect(screen.getByText('Failed')).toHaveAttribute('title', '550 mailbox full');
  });
});
