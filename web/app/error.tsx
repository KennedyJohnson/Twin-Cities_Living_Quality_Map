'use client';

import Link from 'next/link';
import { useEffect } from 'react';

/**
 * Route-level fallback: a render error in a page shows a reload message instead of a blank screen.
 * The rest of the app (links back to the map) stays reachable.
 */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('Page failed to render:', error);
  }, [error]);

  return (
    <main style={{ maxWidth: 520, margin: '80px auto', padding: '0 20px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Something went wrong — reload</h1>
      <p style={{ fontSize: 14, color: '#555', lineHeight: 1.5, marginBottom: 16 }}>
        This page couldn&apos;t be shown. The data behind it is unchanged; trying again or reloading usually
        fixes it.
      </p>
      <div style={{ display: 'flex', gap: 12 }}>
        <button
          type="button"
          onClick={() => reset()}
          style={{ background: '#1f5f7a', color: '#fff', border: 'none', borderRadius: 6, padding: '8px 14px', fontSize: 14, cursor: 'pointer' }}
        >
          Try again
        </button>
        <Link href="/" style={{ alignSelf: 'center', fontSize: 14, color: '#1f5f7a' }}>
          Back to the map
        </Link>
      </div>
    </main>
  );
}
