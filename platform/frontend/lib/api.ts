const ORG_COOKIE_KEY = 'alo_organization_id';
const LEGACY_TOKEN_KEYS = ['alo_access_token', 'alo_refresh_token'];

// Only the non-sensitive organization selection is readable by client code.
// Authentication cookies are HttpOnly and are attached by the same-origin proxy.
export function getOrgId(): string | null {
  if (typeof document === 'undefined') return null;
  const item = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${ORG_COOKIE_KEY}=`));
  return item ? decodeURIComponent(item.slice(ORG_COOKIE_KEY.length + 1)) : null;
}

export async function setOrgId(organizationId: string): Promise<void> {
  if (typeof document === 'undefined') return;
  // Validate selection against the caller's current memberships before storing it.
  const me = await apiGet<MeResponse>('/v1/auth/me');
  if (!me.organizations.some((org) => org.id === organizationId)) {
    throw new Error('Organization is not available for this account.');
  }
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${ORG_COOKIE_KEY}=${encodeURIComponent(organizationId)}; Path=/; Max-Age=86400; SameSite=Lax${secure}`;
}

export function removeLegacyStoredTokens(): void {
  if (typeof window === 'undefined') return;
  LEGACY_TOKEN_KEYS.forEach((key) => window.localStorage.removeItem(key));
  window.localStorage.removeItem('alo_organization_id');
}

export async function clearSession(): Promise<void> {
  removeLegacyStoredTokens();
  if (typeof document !== 'undefined') {
    document.cookie = `${ORG_COOKIE_KEY}=; Path=/; Max-Age=0; SameSite=Lax`;
  }
  try {
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      credentials: 'same-origin',
    });
  } catch {
    // Local session state is cleared even if the network is unavailable.
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function parseError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.message === 'string') return body.message;
    if (Array.isArray(body?.message)) return body.message.join(', ');
    return `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

async function refreshSession(): Promise<boolean> {
  try {
    const response = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      credentials: 'same-origin',
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function api<T = any>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  const org = path.startsWith('/v1/admin/') ? null : getOrgId();
  if (org) headers['x-organization-id'] = org;

  // Relative URLs keep browser code on the configured Next.js origin. The
  // route handler forwards only to the server-configured backend.
  const apiPath = path.startsWith('/api/') ? path : `/api${path}`;
  const res = await fetch(apiPath, {
    ...init,
    headers,
    credentials: 'same-origin',
  });
  if (res.status === 401 && !apiPath.startsWith('/api/v1/auth/')) {
    if (retry && await refreshSession()) return api<T>(path, init, false);
    await clearSession();
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
      window.location.assign('/login');
    }
    throw new ApiError(401, 'Session expired. Please log in again.');
  }
  if (!res.ok) throw new ApiError(res.status, await parseError(res));
  return res.json() as Promise<T>;
}

export const apiGet = <T = any>(path: string) => api<T>(path);
export const apiPost = <T = any>(path: string, body: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const apiPatch = <T = any>(path: string, body: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
export const apiDelete = <T = any>(path: string) => api<T>(path, { method: 'DELETE' });

export interface MeResponse {
  id: string;
  email: string;
  name?: string | null;
  role: 'CUSTOMER' | 'SUPER_ADMIN';
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
}

export function estimateSegments(body: string): number {
  if (!body) return 1;
  const unicode = [...body].some((ch) => (ch.codePointAt(0) ?? 0) > 127);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return body.length <= single ? 1 : Math.ceil(body.length / multi);
}
