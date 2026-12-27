import React from 'react';
import { AloBrandLockup } from '../components';

export interface AloNavItem {
  href: string;
  label: string;
  active?: boolean;
}

export interface AloBreadcrumb {
  label: string;
  href?: string;
}

export function AloAppShell({
  productName,
  navItems,
  breadcrumbs,
  title,
  description,
  headerActions,
  footer,
  children,
}: {
  productName: string;
  navItems: AloNavItem[];
  breadcrumbs?: AloBreadcrumb[];
  title: string;
  description?: string;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="alo-shell">
      <a href="#alo-main-content" className="alo-skip-link">
        Skip to main content
      </a>
      <aside className="alo-sidebar" aria-label={`${productName} navigation`}>
        <AloBrandLockup productName={productName} />
        <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 16 }}>
          {navItems.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={item.active ? 'page' : undefined}
              className={item.active ? 'active' : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>
        {footer && <div style={{ marginTop: 'auto', paddingTop: 16 }}>{footer}</div>}
      </aside>
      <main id="alo-main-content" className="alo-main">
        {breadcrumbs && breadcrumbs.length > 0 && (
          <nav aria-label="Breadcrumb" style={{ fontSize: 12, marginBottom: 8, color: 'var(--alo-text-muted)' }}>
            {breadcrumbs.map((b, i) => (
              <span key={`${b.label}-${i}`}>
                {i > 0 && ' / '}
                {b.href ? <a href={b.href}>{b.label}</a> : <span>{b.label}</span>}
              </span>
            ))}
          </nav>
        )}
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 20 }}>
          <div>
            <h1 style={{ margin: 0, fontFamily: 'var(--alo-font-display)', fontSize: 24 }}>{title}</h1>
            {description && <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--alo-text-muted)' }}>{description}</p>}
          </div>
          {headerActions}
        </header>
        {children}
      </main>
    </div>
  );
}
