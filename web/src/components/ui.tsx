import type { ReactNode } from 'react';
import { ApiError } from '../lib/api';

export function Badge({ meta }: { meta: { label: string; bg: string; fg: string } | undefined }) {
  if (!meta) return null;
  return (
    <span className="badge" style={{ background: meta.bg, color: meta.fg }}>
      {meta.label}
    </span>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : 'Something went wrong. Try again.';
  const id = error instanceof ApiError && error.requestId ? ` (ref ${error.requestId.slice(0, 8)})` : '';
  return (
    <div role="alert" className="alert error">
      {msg}
      {id}
    </div>
  );
}

export function Notice({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div role="status" className="alert ok row">
      <span className="grow">{children}</span>
      {onClose && (
        <button type="button" aria-label="Dismiss" onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, color: 'inherit' }}>
          ×
        </button>
      )}
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="row">
      <h1 className="grow">{title}</h1>
      {children}
    </div>
  );
}
