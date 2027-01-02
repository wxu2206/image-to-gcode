import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ThemeToggle } from './ThemeToggle';

afterEach(() => {
  localStorage.removeItem('image-to-gcode.theme');
  delete document.documentElement.dataset.theme;
});

it('switches and remembers both themes using the keyboard-compatible fallback', () => {
  document.documentElement.dataset.theme = 'light';
  render(<ThemeToggle />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem('image-to-gcode.theme')).toBe('dark');
  fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(localStorage.getItem('image-to-gcode.theme')).toBe('light');
});
