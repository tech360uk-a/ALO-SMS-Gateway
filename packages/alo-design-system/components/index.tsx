import React from 'react';
import { ALO_STATUS_SYMBOLS } from '../icons';

export type AloVariant = 'primary' | 'accent' | 'secondary' | 'danger';
export type AloTone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

/**
 * Temporary typographic/monogram lockup preserving proportions and brand colors
 * until the official ALO Labs vector SVG logo asset is provided.
 */
export function AloBrandLockup({
  productName,
  tagline = 'Intelligence. Engineered.',
  monogram = 'AL',
  href,
}: {
  productName?: string;
  tagline?: string;
  monogram?: string;
  href?: string;
}) {
  const inner = (
    <>
      <span className="alo-brand-monogram" aria-hidden="true">
        {monogram}
      </span>
      <span className="alo-brand-text">
        <span className="alo-brand-name">{productName ? `ALO Labs · ${productName}` : 'ALO Labs'}</span>
        <span className="alo-brand-tagline">{tagline}</span>
      </span>
    </>
  );
  if (href) {
    return <a href={href} className="alo-brand-lockup">{inner}</a>;
  }
  return <div className="alo-brand-lockup">{inner}</div>;
}

export function AloButton({
  variant = 'primary',
  type = 'button',
  className = '',
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: AloVariant }) {
  return (
    <button
      type={type}
      className={`alo-btn alo-btn-${variant} ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}

export function AloCard({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={`alo-card ${className}`.trim()}>{children}</div>;
}

export function AloStatusBadge({
  tone = 'neutral',
  label,
}: {
  tone?: AloTone;
  label: string;
}) {
  const sym = tone === 'neutral' ? ALO_STATUS_SYMBOLS.pending.symbol : ALO_STATUS_SYMBOLS[tone].symbol;
  const cls = tone === 'neutral' ? '' : `alo-badge-${tone}`;
  return (
    <span className={`alo-badge ${cls}`.trim()}>
      <span aria-hidden="true">{sym}</span>
      <span>{label}</span>
    </span>
  );
}

export function AloAlert({
  tone = 'info',
  title,
  children,
}: {
  tone?: Exclude<AloTone, 'neutral'>;
  title?: string;
  children: React.ReactNode;
}) {
  const sym = ALO_STATUS_SYMBOLS[tone].symbol;
  const role = tone === 'error' ? 'alert' : 'status';
  return (
    <div className={`alo-alert alo-alert-${tone}`} role={role}>
      <strong aria-hidden="true">{sym}</strong>
      <div>
        {title && <div style={{ fontWeight: 600, marginBottom: 2 }}>{title}</div>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function AloEmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="alo-empty-state">
      <h4>{title}</h4>
      <p style={{ margin: '0 auto 12px', maxWidth: 420, fontSize: 14 }}>{description}</p>
      {action}
    </div>
  );
}

export function AloSkeleton({
  height = 16,
  width = '100%',
}: {
  height?: number | string;
  width?: number | string;
}) {
  return <div className="alo-skeleton" style={{ height, width }} aria-hidden="true" />;
}
