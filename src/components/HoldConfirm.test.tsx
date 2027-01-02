import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HoldConfirm } from './HoldConfirm';

afterEach(() => vi.useRealTimers());

it('requires a completed hold and lets interrupted gestures cancel', () => {
  vi.useFakeTimers();
  const confirm = vi.fn();
  render(<HoldConfirm onConfirm={confirm} onCancel={vi.fn()} />);
  const button = screen.getByRole('button', { name: 'Hold to delete' });
  Object.defineProperty(button, 'setPointerCapture', { configurable: true, value: vi.fn() });
  fireEvent.pointerDown(button, { button: 0, isPrimary: true, pointerId: 1 });
  act(() => { vi.advanceTimersByTime(400); });
  fireEvent.pointerCancel(button, { pointerId: 1 });
  act(() => { vi.advanceTimersByTime(500); });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.pointerDown(button, { button: 0, isPrimary: true, pointerId: 2 });
  act(() => { vi.advanceTimersByTime(720); });
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('provides a direct alternative after deletion has been requested', () => {
  const confirm = vi.fn();
  render(<HoldConfirm onConfirm={confirm} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  expect(confirm).toHaveBeenCalledTimes(1);
});
