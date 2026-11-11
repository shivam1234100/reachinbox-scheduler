import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar } from './Avatar';

describe('Avatar', () => {
  it('shows the picture without sending a referrer', () => {
    render(<Avatar name="Ada Lovelace" src="https://example.test/ada.png" />);
    const img = screen.getByRole('img', { name: 'Ada Lovelace' });
    expect(img).toHaveAttribute('src', 'https://example.test/ada.png');
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('falls back to first and last initials when there is no picture', () => {
    render(<Avatar name="Ada Byron Lovelace" src={null} />);
    expect(screen.getByRole('img', { name: 'Ada Byron Lovelace' })).toHaveTextContent('AL');
  });

  it('uses one initial for a single name', () => {
    render(<Avatar name="cher" />);
    expect(screen.getByRole('img', { name: 'cher' })).toHaveTextContent('C');
  });

  it('falls back to initials when the picture fails to load', () => {
    render(<Avatar name="Ada Lovelace" src="https://example.test/broken.png" />);
    fireEvent.error(screen.getByRole('img', { name: 'Ada Lovelace' }));
    const fallback = screen.getByRole('img', { name: 'Ada Lovelace' });
    expect(fallback.tagName).toBe('SPAN');
    expect(fallback).toHaveTextContent('AL');
  });

  it('tries a new picture after the previous one failed', () => {
    const { rerender } = render(<Avatar name="Ada Lovelace" src="https://example.test/a.png" />);
    fireEvent.error(screen.getByRole('img'));
    rerender(<Avatar name="Ada Lovelace" src="https://example.test/b.png" />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'https://example.test/b.png');
  });
});
