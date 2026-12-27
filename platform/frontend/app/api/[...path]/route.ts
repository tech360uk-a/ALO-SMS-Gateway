import { NextRequest, NextResponse } from 'next/server';

const ACCESS_COOKIE = 'alo_access_token';
const REFRESH_COOKIE = 'alo_refresh_token';
const ORG_COOKIE = 'alo_organization_id';
const BACKEND_URL = (
  process.env.API_INTERNAL_URL ??
  process.env.BACKEND_URL ??
  'http://127.0.0.1:3000'
).replace(/\/$/, '');

type Tokens = { accessToken?: string; refreshToken?: string };
type RouteContext = { params: { path: string[] } };

function isSecureRequest(request: NextRequest): boolean {
  return request.nextUrl.protocol === 'https:' ||
    request.headers.get('x-forwarded-proto') === 'https' ||
    process.env.NODE_ENV === 'production';
}

function cookie(name: string, value: string, request: NextRequest, maxAge: number): string {
  const secure = isSecureRequest(request) ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function clearCookie(name: string, request: NextRequest): string {
  const secure = isSecureRequest(request) ? '; Secure' : '';
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function setSessionCookies(headers: Headers, request: NextRequest, tokens: Tokens): void {
  if (tokens.accessToken) {
    headers.append('set-cookie', cookie(ACCESS_COOKIE, tokens.accessToken, request, 15 * 60));
  }
  if (tokens.refreshToken) {
    headers.append('set-cookie', cookie(REFRESH_COOKIE, tokens.refreshToken, request, 30 * 24 * 60 * 60));
  }
}

function clearSessionCookies(headers: Headers, request: NextRequest): void {
  headers.append('set-cookie', clearCookie(ACCESS_COOKIE, request));
  headers.append('set-cookie', clearCookie(REFRESH_COOKIE, request));
}

function withoutBrowserTokens(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { accessToken: _accessToken, refreshToken: _refreshToken, ...safe } = body as Record<string, unknown>;
  return safe;
}

function backendPath(path: string[]): string {
  // The browser uses /api/v1/*; the Nest API exposes the same routes at /v1/*.
  const segments = path[0] === 'api' ? path.slice(1) : path;
  if (segments[0] !== 'v1' || segments.length < 2) {
    throw new Error('Unsupported frontend API path');
  }
  return `/${segments.map(encodeURIComponent).join('/')}`;
}

function requestHeaders(request: NextRequest, accessToken?: string): Headers {
  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  const accept = request.headers.get('accept');
  if (contentType) headers.set('content-type', contentType);
  if (accept) headers.set('accept', accept);
  const organization = request.headers.get('x-organization-id') ??
    request.cookies.get(ORG_COOKIE)?.value;
  if (organization) headers.set('x-organization-id', organization);
  const bearer = request.headers.get('authorization') ??
    (accessToken ? `Bearer ${accessToken}` : null);
  if (bearer) headers.set('authorization', bearer);
  return headers;
}

async function forward(
  request: NextRequest,
  path: string[],
  body?: string,
  accessToken?: string,
): Promise<NextResponse> {
  const target = `${BACKEND_URL}${backendPath(path)}${request.nextUrl.search}`;
  const method = request.method;
  const response = await fetch(target, {
    method,
    headers: requestHeaders(request, accessToken),
    body: method === 'GET' || method === 'HEAD' ? undefined : body ?? await request.text(),
    cache: 'no-store',
    redirect: 'manual',
  });
  const responseBody = await response.arrayBuffer();
  const headers = new Headers();
  const contentType = response.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  return new NextResponse(responseBody, { status: response.status, headers });
}

async function handle(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  const path = context.params.path;
  let destination: string;
  try {
    destination = backendPath(path);
  } catch {
    return NextResponse.json({ message: 'Not found' }, { status: 404 });
  }
  const route = destination.replace(/^\/v1\//, '');
  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;

  if (request.method === 'POST' && route === 'auth/login') {
    const response = await forward(request, path);
    const body = await response.clone().json().catch(() => null) as (Tokens & Record<string, unknown>) | null;
    if (response.ok && body?.accessToken && body.refreshToken) {
      setSessionCookies(response.headers, request, body);
      return new NextResponse(JSON.stringify(withoutBrowserTokens(body)), {
        status: response.status,
        headers: response.headers,
      });
    }
    return response;
  }

  if (request.method === 'POST' && route === 'auth/register') {
    const response = await forward(request, path);
    const body = await response.clone().json().catch(() => null) as (Tokens & Record<string, unknown>) | null;
    if (response.ok && body?.accessToken && body.refreshToken) {
      setSessionCookies(response.headers, request, body);
      return new NextResponse(JSON.stringify(withoutBrowserTokens(body)), {
        status: response.status,
        headers: response.headers,
      });
    }
    return response;
  }

  if (request.method === 'POST' && route === 'auth/refresh') {
    if (!refreshToken) {
      return NextResponse.json({ message: 'No refresh session' }, { status: 401 });
    }
    const response = await forward(request, path, JSON.stringify({ refreshToken }), accessToken);
    const body = await response.clone().json().catch(() => null) as (Tokens & Record<string, unknown>) | null;
    if (response.ok && body?.accessToken && body.refreshToken) {
      setSessionCookies(response.headers, request, body);
      return new NextResponse(JSON.stringify(withoutBrowserTokens(body)), {
        status: response.status,
        headers: response.headers,
      });
    }
    if (response.status === 401) clearSessionCookies(response.headers, request);
    return response;
  }

  if (request.method === 'POST' && route === 'auth/logout') {
    const response = refreshToken
      ? await forward(request, path, JSON.stringify({ refreshToken }), accessToken)
      : NextResponse.json({ ok: true });
    clearSessionCookies(response.headers, request);
    return response;
  }

  return forward(request, path, undefined, accessToken);
}

export async function GET(request: NextRequest, context: RouteContext) {
  return handle(request, context);
}
export async function POST(request: NextRequest, context: RouteContext) {
  return handle(request, context);
}
export async function PATCH(request: NextRequest, context: RouteContext) {
  return handle(request, context);
}
export async function PUT(request: NextRequest, context: RouteContext) {
  return handle(request, context);
}
export async function DELETE(request: NextRequest, context: RouteContext) {
  return handle(request, context);
}
