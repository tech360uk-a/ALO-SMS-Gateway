'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    // The dashboard/profile check performs cookie-based session validation and
    // refreshes an expired access token when necessary.
    router.replace('/dashboard');
  }, [router]);
  return <div className="center-wrap">Loading…</div>;
}
