import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { CardColumn } from '@bureauhaus/core';
import { BUREAUHAUS_WEB_VERSION } from './index.js';
import './styles/tokens.css';

const DEFAULT_SHELL_STATE: CardColumn = 'ready';

function AppShell() {
  return (
    <main className="min-h-screen bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)] p-6">
      <div className="mx-auto max-w-5xl rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-5">
        <h1 className="text-lg font-semibold tracking-tight" style={{ fontFamily: 'var(--bh-font-display)' }}>
          Bureauhaus
        </h1>
        <p className="mt-1 text-xs text-[var(--bh-text-secondary)] tabular-nums" style={{ fontFamily: 'var(--bh-font-mono)' }}>
          web {BUREAUHAUS_WEB_VERSION} · shell {DEFAULT_SHELL_STATE}
        </p>
      </div>
    </main>
  );
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AppShell />
    </StrictMode>,
  );
}
