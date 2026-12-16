import { useEffect, useRef, useState } from 'react';
import { Palette } from 'lucide-react';

const themes = [
  { id: 'dark', label: 'Bates Dark', colors: ['#111318', '#2bb3a3', '#6fa8dc'] },
  { id: 'light', label: 'Bates Light', colors: ['#ffffff', '#0f766e', '#1d4ed8'] },
  { id: 'nord', label: 'Nord', colors: ['#2e3440', '#8fbcbb', '#88c0d0'] },
  { id: 'gruvbox', label: 'Gruvbox', colors: ['#282828', '#b8bb26', '#83c3b4'] },
  { id: 'tokyo-night', label: 'Tokyo Night', colors: ['#1a1b26', '#9ece6a', '#7aa2f7'] },
  { id: 'solarized', label: 'Solarized', colors: ['#002b36', '#a4c644', '#67baf4'] },
  { id: 'contrast', label: 'High Contrast', colors: ['#000000', '#77ffb7', '#75d7ff'] },
] as const;

export type ThemeName = (typeof themes)[number]['id'];

export function resolveTheme(raw: string | null | undefined): ThemeName {
  return themes.find(item => item.id === raw)?.id ?? 'dark';
}

export function Appearance({ theme, onChange }: {
  theme: ThemeName;
  onChange: (theme: ThemeName) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem('bates.density') === 'compact'; }
    catch { return false; }
  });

  useEffect(() => {
    const density = compact ? 'compact' : 'comfortable';
    document.documentElement.dataset.density = density;
    try { localStorage.setItem('bates.density', density); }
    catch { /* Keep the current session usable without persistent storage. */ }
  }, [compact]);

  return (
    <>
      <button
        type="button"
        aria-label="Appearance"
        title="Appearance"
        aria-haspopup="dialog"
        className="bh-touch-target inline-flex h-8 shrink-0 items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
        onClick={() => dialog.current?.showModal()}
      >
        <Palette aria-hidden="true" className="h-4 w-4 shrink-0" />
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="appearance-heading"
        className="m-auto w-96 max-w-[94vw] rounded-xl border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-5 text-sm text-[var(--bh-text-primary)] shadow-2xl backdrop:bg-[var(--bh-scrim)]"
        style={{ fontFamily: 'var(--bh-font-sans)' }}
        onKeyDown={event => event.stopPropagation()}
      >
        <h2 id="appearance-heading" className="mb-4 text-lg font-semibold">Appearance</h2>
        <fieldset>
          <legend className="mb-2 font-medium text-[var(--bh-text-secondary)]">Theme</legend>
          {themes.map(item => (
            <label key={item.id} className="flex cursor-pointer items-center gap-3 rounded-md p-2 transition-colors hover:bg-[var(--bh-surface-hover)]">
              <input type="radio" name="appearance-theme" checked={theme === item.id}
                onChange={() => onChange(item.id)} />
              {item.label}
              <span aria-hidden="true" className="ml-auto flex overflow-hidden rounded border border-[var(--bh-border-hairline)]">
                {item.colors.map(color => <span key={color} className="h-4 w-5" style={{ backgroundColor: color }} />)}
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="mt-4 flex gap-4">
          <legend className="mb-2 font-medium text-[var(--bh-text-secondary)]">Density</legend>
          {(['Comfortable', 'Compact'] as const).map(label => (
            <label key={label} className="flex cursor-pointer items-center gap-2">
              <input type="radio" name="appearance-density" checked={compact === (label === 'Compact')}
                onChange={() => setCompact(label === 'Compact')} />
              {label}
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          onClick={() => dialog.current?.close()}
          className="bh-touch-target mt-5 block w-full rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-2 font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)]"
        >
          Done
        </button>
      </dialog>
    </>
  );
}

