'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/lib/ui';
import { AloBrandMark } from '@/components/AloBrandMark';
import { AloThemeToggle } from '@/components/AloThemeToggle';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/organizations', label: 'Organizations' },
  { href: '/admin/users', label: 'Users' },
  { href: '/admin/plans', label: 'Plans' },
  { href: '/admin/smtp', label: 'SMTP & integrations' },
  { href: '/admin/delivery', label: 'Smart delivery' },
  { href: '/admin/agent', label: 'Agent control' },
  { href: '/admin/owner-contacts', label: 'Owner contacts' },
  { href: '/admin/audit-logs', label: 'Audit logs' },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { me, loading } = useMe();

  useEffect(() => {
    if (!loading && me && me.role !== 'SUPER_ADMIN') {
      router.replace('/dashboard');
    }
  }, [loading, me, router]);

  if (loading) return <div className="center-wrap">Checking Super Admin access…</div>;
  if (!me || me.role !== 'SUPER_ADMIN') {
    return <div className="center-wrap">Super Admin access required.</div>;
  }

  return (
    <div className="layout">
      <a href="#main-content" className="alo-skip-link">Skip to main content</a>
      <aside className="sidebar" aria-label="Super Admin navigation">
        <div className="sidebar-brand">
          <AloBrandMark productName="Admin" />
        </div>
        {NAV.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={isActive ? 'active' : undefined}
              aria-current={isActive ? 'page' : undefined}
            >
              {item.label}
            </Link>
          );
        })}
        <Link href="/dashboard">← Customer portal</Link>
        <div className="spacer" />
        <div className="sidebar-footer">
          <AloThemeToggle />
          <span className="muted" style={{ wordBreak: 'break-all' }}>{me.email}</span>
        </div>
      </aside>
      <main id="main-content" className="main">{children}</main>
    </div>
  );
}
