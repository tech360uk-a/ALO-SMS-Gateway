'use client';

import { useEffect, useState } from 'react';

type AloTheme = 'light' | 'dark';

const STORAGE_KEY = 'alo-theme';

export function AloThemeToggle() {
  const [theme, setTheme] = useState<AloTheme>('dark');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const current = document.documentElement.getAttribute('data-theme');
    setTheme(current === 'light' ? 'light' : 'dark');
    setMounted(true);
  }, []);

  function toggle() {
    const next: AloTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors (private browsing / restricted storage).
    }
  }

  const label = !mounted
    ? 'Toggle theme'
    : theme === 'dark'
      ? 'Switch to light theme'
      : 'Switch to dark theme';

  return (
    <button
      type="button"
      className="alo-theme-toggle secondary"
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
      <span>{mounted ? (theme === 'dark' ? 'Light mode' : 'Dark mode') : 'Theme'}</span>
    </button>
  );
}
