'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { clearSession, getOrgId, setOrgId } from '@/lib/api';
import { useMe } from '@/lib/ui';
import { AloBrandMark } from '@/components/AloBrandMark';
import { AloThemeToggle } from '@/components/AloThemeToggle';

const NAV = [
  { href: '/dashboard', label: 'Overview' },
  { href: '/dashboard/devices', label: 'Devices' },
  { href: '/dashboard/pair', label: 'Pair device (QR)' },
  { href: '/dashboard/messages/new', label: 'Send SMS' },
  { href: '/dashboard/smart-delivery', label: 'Smart delivery' },
  { href: '/dashboard/messages', label: 'Message history' },
  { href: '/dashboard/inbox', label: 'Incoming SMS' },
  { href: '/dashboard/sandbox', label: 'SMS sandbox' },
  { href: '/dashboard/campaigns', label: 'Campaigns' },
  { href: '/dashboard/contacts', label: 'Contacts' },
  { href: '/dashboard/groups', label: 'Groups' },
  { href: '/dashboard/templates', label: 'Templates' },
  { href: '/dashboard/suppressions', label: 'Suppressions' },
  { href: '/dashboard/api-keys', label: 'API keys' },
  { href: '/dashboard/webhooks', label: 'Webhooks' },
  { href: '/dashboard/usage', label: 'Usage & plan' },
  { href: '/dashboard/delivery', label: 'Smart delivery' },
  { href: '/dashboard/notifications', label: 'Notifications' },
  { href: '/dashboard/settings', label: 'Settings & members' },
];

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { me, loading } = useMe();

  if (loading) return <div className="center-wrap">Loading workspace…</div>;

  const orgs = me?.organizations ?? [];
  const activeOrg = getOrgId() ?? orgs[0]?.id;

  function logout() {
    void clearSession().finally(() => router.push('/login'));
  }

  return (
    <div className="layout">
      <a href="#main-content" className="alo-skip-link">Skip to main content</a>
      <aside className="sidebar" aria-label="Workspace navigation">
        <div className="sidebar-brand">
          <AloBrandMark productName="Gateway" />
        </div>
        {orgs.length > 1 && (
          <>
            <label htmlFor="org-switch">Organization</label>
            <select
              id="org-switch"
              value={activeOrg ?? ''}
              onChange={(e) => {
                void setOrgId(e.target.value).then(() => window.location.reload());
              }}
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </>
        )}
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
        {me?.role === 'SUPER_ADMIN' && (
          <Link
            href="/admin"
            className={pathname?.startsWith('/admin') ? 'active' : undefined}
            aria-current={pathname?.startsWith('/admin') ? 'page' : undefined}
          >
            Super Admin
          </Link>
        )}
        <div className="spacer" />
        <div className="sidebar-footer">
          <AloThemeToggle />
          <span className="muted" style={{ wordBreak: 'break-all' }}>{me?.email}</span>
          <button type="button" className="secondary" onClick={logout}>Log out</button>
        </div>
      </aside>
      <main id="main-content" className="main">{children}</main>
    </div>
  );
}
