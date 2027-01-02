import { useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';
const readTheme = (): Theme => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
const subscribe = (update: () => void) => {
  window.addEventListener('app-theme-change', update);
  return () => window.removeEventListener('app-theme-change', update);
};
export const useTheme = () => useSyncExternalStore(subscribe, readTheme);
