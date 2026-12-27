'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, apiGet, clearSession, getToken, type MeResponse } from './api';

export function useMe(): { me: MeResponse | null; error: string | null; loading: boolean } {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    apiGet<MeResponse>('/v1/auth/me')
      .then(setMe)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          clearSession();
          router.replace('/login');
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load profile');
        }
      })
      .finally(() => setLoading(false));
  }, [router]);

  return { me, error, loading };
}

export function statusBadge(status: string) {
  const s = status.toUpperCase();
  const cls = ['DELIVERED', 'SENT', 'ACTIVE', 'VERIFIED', 'COMPLETED', 'OPTED_IN'].includes(s)
    ? 'ok'
    : ['FAILED', 'REVOKED', 'OPTED_OUT'].includes(s)
      ? 'bad'
      : ['QUEUED', 'ACCEPTED', 'ASSIGNED', 'SENDING', 'PENDING_VERIFICATION', 'UNKNOWN', 'PAUSED', 'SCHEDULED'].includes(s)
        ? 'warn'
        : '';
  return <span className={`badge ${cls}`}>{status}</span>;
}

export function formatTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const d = typeof value === 'number' ? new Date(value) : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

export function ErrorBox({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="error">{error}</div>;
}

export function SuccessBox({ message }: { message: string | null }) {
  if (!message) return null;
  return <div className="success">{message}</div>;
}

export function AnimatedNumber({
  value,
  durationMs = 650,
}: {
  value: number;
  durationMs?: number;
}) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [displayValue, setDisplayValue] = useState(0);
  const currentRef = useRef(0);

  useEffect(() => {
    const startValue = currentRef.current;
    if (startValue === safeTarget) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion || durationMs <= 0) {
      currentRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();
    const delta = safeTarget - startValue;

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / durationMs, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = startValue + delta * eased;
      currentRef.current = progress < 1 ? next : safeTarget;
      setDisplayValue(progress < 1 ? Math.round(next) : safeTarget);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [safeTarget, durationMs]);

  return <span className="tabular-nums">{Math.round(displayValue).toLocaleString()}</span>;
}
